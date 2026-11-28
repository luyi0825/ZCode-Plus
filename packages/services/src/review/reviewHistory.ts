import type {
  ReviewDraftDeleteRequest,
  ReviewDraftSaveRequest,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingRepoUpdateRequest,
  ReviewFindingState,
  ReviewFindingStateUpdateRequest,
  ReviewFindingsRegisterRequest,
  ReviewListRequest,
  ReviewRegisterRequest,
  ReviewRecord,
  ReviewCommentDraft,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { existsSync } from "node:fs";
import { createServiceDescriptor } from "../descriptors.js";
import {
  deleteDraft,
  newDraftId,
  newFindingId,
  readDrafts,
  readReviewRecords,
  withReviewHistory,
  writeDraft,
  type StoredReviewDraft,
} from "./reviewHistoryStore.js";

/**
 * 评审历史与评论草稿服务（docs/git/code-review-menu-design.md §6.5、§6.7）。
 * Host 本机存储；findingId 在登记发现项时生成（§6.7），状态机在此层强制。
 */

export interface IReviewHistoryService {
  /** 侧栏「当前 / 历史」切换的数据源（§4）。 */
  listReviews(params: ReviewListRequest): Promise<ReviewRecord[]>;
  /** 评审发起时登记一条空记录（findings 由会话完成后 registerFindings 回填）。 */
  registerReview(params: ReviewRegisterRequest): Promise<ReviewRecord>;
  /** 会话完成后登记发现项：Host 生成 findingId、做归属校验与路径归一（§6.4）。 */
  registerFindings(params: ReviewFindingsRegisterRequest): Promise<ReviewFinding[]>;
  /** 发现项标注状态（§6.7 状态机）；非法转换抛错 fail-fast。 */
  updateFindingState(params: ReviewFindingStateUpdateRequest): Promise<void>;
  /** 人指定「归属不明」发现的仓库（ATTR-01）。 */
  updateFindingRepoRoot(params: ReviewFindingRepoUpdateRequest): Promise<void>;
  listDrafts(params: ReviewListRequest): Promise<ReviewCommentDraft[]>;
  saveDraft(params: ReviewDraftSaveRequest): Promise<ReviewCommentDraft>;
  /** 发布成功后由 UI 调用删除草稿（§6.5 生命周期）。 */
  deleteDraft(params: ReviewDraftDeleteRequest): Promise<void>;
}

export const IReviewHistoryService = createServiceDescriptor<IReviewHistoryService>(
  ServiceChannels.ReviewHistory,
);

/**
 * 状态机（§6.7）：非终态按图转换；终态（fixed / ignored / dismissed）只有人能拉回，
 * updateFindingState 是人操作入口，允许从终态转任意态（纠正误标）。
 */
const FINDING_STATE_TRANSITIONS: Record<ReviewFindingState, readonly ReviewFindingState[]> = {
  open: ["fixing", "ignored", "dismissed"],
  fixing: ["recheck", "open"],
  recheck: ["fixed", "open", "ignored", "dismissed"],
  fixed: ["open", "fixing", "recheck", "ignored", "dismissed"],
  ignored: ["open", "fixing", "recheck", "fixed", "dismissed"],
  dismissed: ["open", "fixing", "recheck", "fixed", "ignored"],
};

function assertStateTransition(from: ReviewFindingState, to: ReviewFindingState): void {
  if (!FINDING_STATE_TRANSITIONS[from].includes(to)) {
    throw new Error(`Invalid review finding state transition: ${from} -> ${to}`);
  }
}

/** 路径归一（§6.4）：cwd 相对路径先按 cwd 解析，文件不存在再按 repoRoot 解析；都失败不猜。 */
function normalizeFindingFile(input: {
  file: string;
  workspacePath: string;
  workspaceInRepoPath: string;
}): string | null {
  const { file, workspacePath, workspaceInRepoPath } = input;
  const normalized = file.split("\\").join("/");
  // 文件已按 repoRoot 相对给出（cwd == repoRoot 的单仓库评审最常见）。
  if (workspaceInRepoPath.length === 0) {
    return normalized;
  }
  if (existsSync(`${workspacePath}/${normalized}`)) {
    return normalized;
  }
  // cwd 是仓库子目录时模型可能直接给 cwd 相对路径：剥掉 workspaceInRepoPath 前缀再试。
  const prefix = `${workspaceInRepoPath}/`;
  if (normalized.startsWith(prefix)) {
    return normalized.slice(prefix.length);
  }
  if (existsSync(`${workspacePath}/${workspaceInRepoPath}/${normalized}`)) {
    return `${workspaceInRepoPath}/${normalized}`;
  }
  return null;
}

/**
 * 归属校验（§6.4）：单仓库计划直接归属唯一仓库；多仓库按 repo 参数命中计划判定，
 * 不命中或缺失标「归属不明」（repoRoot 空串），不按文件名猜。
 */
function resolveFindingRepo(
  input: ReviewFindingInput,
  repos: Array<{ repoRoot: string }>,
): string {
  if (repos.length === 1) {
    return repos[0]!.repoRoot;
  }
  return repos.some((repo) => repo.repoRoot === input.repoRoot) ? input.repoRoot : "";
}

function toCommentDraft(stored: StoredReviewDraft): ReviewCommentDraft {
  return {
    draftId: stored.draftId,
    anchor: stored.anchor,
    body: stored.body,
    ref: stored.ref,
    createdAt: stored.createdAt,
  };
}

export function createReviewHistoryService(): IReviewHistoryService {
  return {
    async listReviews(params) {
      return await readReviewRecords(params.workspacePath, params.workspaceIdentity);
    },

    async registerReview(params) {
      const record: ReviewRecord = {
        reviewId: params.sessionId,
        sessionId: params.sessionId,
        createdAt: Date.now(),
        target: params.target,
        repos: params.repos,
        reviewedCommitSha: params.reviewedCommitSha,
        findings: [],
      };
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => ({
        ...file,
        reviews: [
          record,
          // 同一会话重试登记不重复落行（幂等：reviewId = sessionId）。
          ...file.reviews.filter((existing) => existing.reviewId !== record.reviewId),
        ],
      }));
      return record;
    },

    async registerFindings(params) {
      let registered: ReviewFinding[] = [];
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        const record = file.reviews.find((candidate) => candidate.reviewId === params.sessionId);
        if (!record) {
          // 复查（review 会话）可以引用前次评审的记录；找不到计划的登记是调用顺序错误。
          throw new Error(
            `Review record ${params.sessionId} is not registered; register it before findings.`,
          );
        }
        let ordinal = 0;
        const findings: ReviewFinding[] = [];
        for (const finding of params.findings) {
          ordinal += 1;
          const repo = record.repos.find((candidate) => candidate.repoRoot === finding.repoRoot);
          // 归属不明时用计划里首个仓库的工作区试归一。
          const fallbackRepo = record.repos[0];
          const normalizedFile = normalizeFindingFile({
            file: finding.file,
            workspacePath: repo?.workspacePath ?? fallbackRepo?.workspacePath ?? "",
            workspaceInRepoPath: repo?.workspaceInRepoPath ?? fallbackRepo?.workspaceInRepoPath ?? "",
          });
          findings.push({
            findingId: newFindingId(params.sessionId, ordinal),
            repoRoot: resolveFindingRepo(finding, record.repos),
            // 路径归一失败不猜（§6.4）：保留模型原文，由人定位。
            file: normalizedFile ?? finding.file,
            startLine: finding.startLine,
            endLine: finding.endLine,
            priority: finding.priority,
            title: finding.title,
            detail: finding.detail,
            suggestion: finding.suggestion,
            state: "open",
          });
        }
        record.findings = findings;
        registered = findings;
        return file;
      });
      return registered;
    },

    async updateFindingState(params) {
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        for (const record of file.reviews) {
          const finding = record.findings.find(
            (candidate) => candidate.findingId === params.findingId,
          );
          if (finding) {
            assertStateTransition(finding.state, params.state);
            finding.state = params.state;
            return file;
          }
        }
        throw new Error(`Review finding ${params.findingId} does not exist.`);
      });
    },

    async updateFindingRepoRoot(params) {
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        for (const record of file.reviews) {
          const finding = record.findings.find(
            (candidate) => candidate.findingId === params.findingId,
          );
          if (finding) {
            // 指定的仓库必须命中评审计划（D7 修复按仓库拆分的边界）。
            if (!record.repos.some((repo) => repo.repoRoot === params.repoRoot)) {
              throw new Error(
                `Repo ${params.repoRoot} is not part of review ${record.reviewId}.`,
              );
            }
            finding.repoRoot = params.repoRoot;
            return file;
          }
        }
        throw new Error(`Review finding ${params.findingId} does not exist.`);
      });
    },

    async listDrafts(params) {
      const drafts = await readDrafts(params.workspacePath, params.workspaceIdentity);
      return drafts.map(toCommentDraft);
    },

    async saveDraft(params) {
      const draft: StoredReviewDraft = {
        draftId: newDraftId(),
        anchor: params.anchor,
        body: params.body,
        ref: params.ref,
        createdAt: Date.now(),
      };
      await writeDraft(params.workspacePath, params.workspaceIdentity, draft);
      return toCommentDraft(draft);
    },

    async deleteDraft(params) {
      await deleteDraft(params.workspacePath, params.workspaceIdentity, params.draftId);
    },
  };
}
