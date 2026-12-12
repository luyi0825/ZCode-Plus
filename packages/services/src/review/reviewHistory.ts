import type {
  CommentFixListRequest,
  CommentAutoFixClaimRequest,
  CommentAutoFixSwitch,
  CommentAutoFixSwitchSetRequest,
  CommentFixUpsertRequest,
  CrConfigEntry,
  CrConfigSetRequest,
  MrStarredSetRequest,
  RegisteredRepo,
  RepoGroupSetRequest,
  RepoGroupsStore,
  RepoRegistryAddRequest,
  RepoRegistryRemoveRequest,
  RepoStarredSetRequest,
  ReviewsDeleteByOriginSessionRequest,
  ReviewsDeleteByWorktreeRequest,
  ReviewDraftDeleteRequest,
  ReviewDraftSaveRequest,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingPatchRequest,
  ReviewFindingRepoUpdateRequest,
  ReviewFindingState,
  ReviewFindingStateUpdateRequest,
  ReviewFindingsRegisterRequest,
  ReviewAutoFixClaimRequest,
  ReviewListRequest,
  ReviewRecord,
  ReviewRecordDeleteRequest,
  ReviewRecordMetaUpdateRequest,
  ReviewRegisterRequest,
  ReviewCommentDraft,
} from "@zcode/shared";
import { existsSync } from "node:fs";
import type { IReviewHistoryService } from "./reviewHistoryDescriptor.js";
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
import {
  crConfigScopeFromKey,
  listCrConfigs as listCrConfigsGlobal,
  setCrConfig as setCrConfigStore,
} from "./crConfigStore.js";
import {
  addRegisteredRepo as addRegisteredRepoStore,
  listRegisteredRepos as listRegisteredReposStore,
  removeRegisteredRepo as removeRegisteredRepoStore,
} from "./repoRegistryStore.js";
import {
  listRepoGroups as listRepoGroupsStore,
  removeRepoGroup as removeRepoGroupStore,
  setRepoGroup as setRepoGroupStore,
  setRepoStarred as setRepoStarredStore,
  setMrStarred as setMrStarredStore,
  addRepoGroup as addRepoGroupStore,
} from "./repoGroupsStore.js";
import {
  claimCommentAutoFixThreads as claimCommentAutoFixThreadsStore,
  listCommentAutoFixSwitches as listCommentAutoFixSwitchesStore,
  listCommentFixes as listCommentFixesStore,
  setCommentAutoFixSwitch as setCommentAutoFixSwitchStore,
  upsertCommentFix as upsertCommentFixStore,
} from "./commentFixStore.js";

/**
 * 评审历史与评论草稿服务（docs/git/code-review-menu-design.md §6.5、§6.7）。
 * Host 本机存储；findingId 在登记发现项时生成（§6.7），状态机在此层强制。
 * 契约（接口 + descriptor）在 reviewHistoryDescriptor.ts，保持浏览器入口可用。
 */

export { IReviewHistoryService } from "./reviewHistoryDescriptor.js";

/**
 * 状态机（§6.7、§10.4）：非终态按图转换；终态（fixed / ignored / dismissed / published）
 * 只有人能拉回，updateFindingState 是人操作入口，允许从终态转任意态（纠正误标）。
 * published 的唯一出口是 open（误发纠正）；解决态发布后归平台 resolve 跟踪（§10.5）。
 */
const FINDING_STATE_TRANSITIONS: Record<ReviewFindingState, readonly ReviewFindingState[]> = {
  open: ["fixing", "published", "ignored", "dismissed"],
  fixing: ["recheck", "open"],
  recheck: ["fixed", "open", "published", "ignored", "dismissed"],
  fixed: ["open", "fixing", "recheck", "published", "ignored", "dismissed"],
  published: ["open", "fixing", "recheck", "fixed", "ignored", "dismissed"],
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
function resolveFindingRepo(input: ReviewFindingInput, repos: Array<{ repoRoot: string }>): string {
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
        // v7 §3.1c 分账：发起来源登记时写死，读取不推断；菜单发起可省（读兼容按对象归属）。
        ...(params.origin !== undefined ? { origin: params.origin } : {}),
        ...(params.originSessionId !== undefined ? { originSessionId: params.originSessionId } : {}),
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
            workspaceInRepoPath:
              repo?.workspaceInRepoPath ?? fallbackRepo?.workspaceInRepoPath ?? "",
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
            // 发现项继承本次评审的处理路径（§8.3）；后续允许逐条调整例外。
            disposition: record.handlingMode === "pub" ? "pub" : "fix",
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
              throw new Error(`Repo ${params.repoRoot} is not part of review ${record.reviewId}.`);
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

    async updateFindingPatch(params) {
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        for (const record of file.reviews) {
          const finding = record.findings.find(
            (candidate) => candidate.findingId === params.findingId,
          );
          if (!finding) {
            continue;
          }
          // 只补可编辑留痕字段，状态机走 updateFindingState（两道入口职责分离）。
          if (params.fixPlan !== undefined) finding.fixPlan = params.fixPlan;
          if (params.userNote !== undefined) finding.userNote = params.userNote;
          if (params.commentText !== undefined) finding.commentText = params.commentText;
          if (params.disposition !== undefined) finding.disposition = params.disposition;
          if (params.fixSessionId !== undefined) finding.fixSessionId = params.fixSessionId;
          if (params.publishedCommentId !== undefined) {
            finding.publishedCommentId = params.publishedCommentId;
          }
          if (params.publishedCommentUrl !== undefined) {
            finding.publishedCommentUrl = params.publishedCommentUrl;
          }
          return file;
        }
        throw new Error(`Review finding ${params.findingId} does not exist.`);
      });
    },

    async updateReviewRecordMeta(params) {
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        const record = file.reviews.find((candidate) => candidate.sessionId === params.sessionId);
        if (!record) {
          throw new Error(`Review record ${params.sessionId} does not exist.`);
        }
        if (params.title !== undefined) record.title = params.title;
        if (params.subtitle !== undefined) record.subtitle = params.subtitle;
        if (params.handlingMode !== undefined) record.handlingMode = params.handlingMode;
        if (params.publishMode !== undefined) record.publishMode = params.publishMode;
        if (params.runConfig !== undefined) record.runConfig = params.runConfig;
        // v7.2：会话项目落盘（发起时选择的新会话归属；会话 tab 分组键）。
        if (params.sessionProject !== undefined) record.sessionProject = params.sessionProject;
        // v7.3：自动修复授权与编排状态（§8.7）。
        if (params.autoFix !== undefined) record.autoFix = params.autoFix;
        if (params.autoFixPriority !== undefined) record.autoFixPriority = params.autoFixPriority;
        return file;
      });
    },

    async claimReviewAutoFix(params: ReviewAutoFixClaimRequest): Promise<boolean> {
      // §8.7：文件锁内比较并设置——多个窗口同时触发同一记录时，只有一个能把 pending 改成 dispatched。
      let claimed = false;
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        const record = file.reviews.find((candidate) => candidate.sessionId === params.sessionId);
        if (!record) {
          throw new Error(`Review record ${params.sessionId} does not exist.`);
        }
        if (record.autoFix?.status !== "pending") {
          return file;
        }
        record.autoFix = { status: "dispatched", updatedAt: Date.now() };
        claimed = true;
        return file;
      });
      return claimed;
    },

    async listCrConfigs(): Promise<CrConfigEntry[]> {
      const configs = await listCrConfigsGlobal();
      return Object.entries(configs).flatMap(([key, config]) => {
        // v7：存量 project: 键已废止，解析为 null 跳过（自然失效，不迁移）。
        const scope = crConfigScopeFromKey(key);
        return scope ? [{ scope, config }] : [];
      });
    },

    async setCrConfig(params: CrConfigSetRequest): Promise<void> {
      await setCrConfigStore(params.scope, params.config);
    },

    async listRegisteredRepos(): Promise<RegisteredRepo[]> {
      return await listRegisteredReposStore();
    },

    async addRegisteredRepo(params: RepoRegistryAddRequest): Promise<void> {
      await addRegisteredRepoStore(params.repo, params.label);
    },

    async removeRegisteredRepo(params: RepoRegistryRemoveRequest): Promise<void> {
      await removeRegisteredRepoStore(params.repo);
    },

    async listCommentFixes(params: CommentFixListRequest) {
      return await listCommentFixesStore(params);
    },

    async upsertCommentFix(params: CommentFixUpsertRequest): Promise<void> {
      await upsertCommentFixStore(params);
    },

    async listCommentAutoFixSwitches(): Promise<CommentAutoFixSwitch[]> {
      return await listCommentAutoFixSwitchesStore();
    },

    async setCommentAutoFixSwitch(params: CommentAutoFixSwitchSetRequest): Promise<void> {
      await setCommentAutoFixSwitchStore(params);
    },

    async claimCommentAutoFixThreads(params: CommentAutoFixClaimRequest): Promise<string[]> {
      return await claimCommentAutoFixThreadsStore(params);
    },

    async listRepoGroups(): Promise<RepoGroupsStore> {
      return await listRepoGroupsStore();
    },

    async setRepoGroup(params: RepoGroupSetRequest): Promise<void> {
      await setRepoGroupStore(params.repoKey, params.group);
    },

    async removeRepoGroup(params: { group: string }): Promise<void> {
      await removeRepoGroupStore(params.group);
    },

    async addRepoGroup(params: { group: string }): Promise<void> {
      // v7.2：空分组落盘（发现性需求：建组后组头立即出现，不受组内是否有仓库影响）。
      await addRepoGroupStore(params.group);
    },

    async setRepoStarred(params: RepoStarredSetRequest): Promise<void> {
      await setRepoStarredStore(params.repoKey, params.starred);
    },

    async setMrStarred(params: MrStarredSetRequest): Promise<void> {
      await setMrStarredStore(params.mrKey, params.starred);
    },

    async deleteReviewsByWorktree(params: ReviewsDeleteByWorktreeRequest): Promise<number> {
      // v7 §3.1d：worktree 删除联动清理；target 落盘为 opaque 对象，按 scope.kind+worktreePath 匹配。
      let removed = 0;
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        const kept = file.reviews.filter((record) => {
          // target = { scope, source }：归属键在内层 scope（与 recordsForObject 同构，不猜）。
          const scope = (record.target as { scope?: { kind?: string; worktreePath?: string } })
            .scope;
          const hit = scope?.kind === "worktree" && scope.worktreePath === params.worktreePath;
          if (hit) removed += 1;
          return !hit;
        });
        return { ...file, reviews: kept };
      });
      return removed;
    },

    async deleteReviewsByOriginSession(params: ReviewsDeleteByOriginSessionRequest): Promise<number> {
      // v7 §3.1d：宿主会话归档 / 删除联动清理（origin=session 的记录跟随会话生命周期）。
      let removed = 0;
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        const kept = file.reviews.filter((record) => {
          const hit = record.origin === "session" && record.originSessionId === params.originSessionId;
          if (hit) removed += 1;
          return !hit;
        });
        return { ...file, reviews: kept };
      });
      return removed;
    },

    async deleteReview(params: ReviewRecordDeleteRequest): Promise<number> {
      // 2026-12-07 用户实测「按会话的 CR 记录无法删除」：按 reviewId 精确删一条（手动删除，
      // 与上面的生命周期联动清理区分）。记录已不存在时返回 0（幂等），不抛错。
      let removed = 0;
      await withReviewHistory(params.workspacePath, params.workspaceIdentity, (file) => {
        const kept = file.reviews.filter((record) => {
          const hit = record.reviewId === params.reviewId;
          if (hit) removed += 1;
          return !hit;
        });
        return { ...file, reviews: kept };
      });
      return removed;
    },
  };
}
