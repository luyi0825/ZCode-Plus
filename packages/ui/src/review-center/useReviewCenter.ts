import { useCallback, useEffect, useMemo, useState } from "react";
import { textFromZCodeMessageParts } from "@zcode/shared";
import { extractAssistantCodeComments } from "@/lib/assistantCodeComment.js";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import type {
  CommentAnchor,
  PullRequestRef,
  PullRequestSummary,
  ReviewCommentDraft,
  ReviewFindingInput,
  ReviewFindingState,
  ReviewRecord,
} from "./contract.js";

export interface ReviewCenterRepoGroup {
  /** 用于列 PR 的 cwd（本地工作区路径）。 */
  workspacePath: string;
  /** git 仓库根：仓库身份键，同一仓库的多个 root 只保留一条。 */
  repoRoot: string;
  name: string;
  prs: PullRequestSummary[];
  error?: string;
}

/**
 * 未关联工作区时的评审记录作用域（外部 PR / 仓库评审，设计 §9）。
 * 记录按 workspaceKey 隔离存储；外部目标没有本地工作区，用固定键保证仍可列出与发布。
 */
export const EXTERNAL_REVIEW_SCOPE = "external";

export interface UseReviewCenterResult {
  /** 旧 Host / web 未提供评审发布链路时，页面显示不可用说明而不是空列表。 */
  available: boolean;
  loading: boolean;
  error: string | null;
  records: ReviewRecord[];
  drafts: ReviewCommentDraft[];
  repoGroups: ReviewCenterRepoGroup[];
  refresh: () => Promise<void>;
  loadRepoGroups: () => Promise<void>;
  /** 评审记录 findings 为空时，从评审会话消息回填（§6.4 指令通道复用）。 */
  backfillFindings: (record: ReviewRecord) => Promise<void>;
  updateFindingState: (findingId: string, state: ReviewFindingState) => Promise<void>;
  resolvePrRef: (record: ReviewRecord) => Promise<PullRequestRef | null>;
  saveDraft: (input: {
    record: ReviewRecord;
    body: string;
    anchor?: CommentAnchor;
  }) => Promise<boolean>;
  deleteDraft: (draftId: string) => Promise<void>;
  publishDraft: (draft: ReviewCommentDraft) => Promise<{ ok: boolean; message?: string }>;
}

function repoName(workspacePath: string): string {
  const parts = workspacePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? workspacePath;
}

/**
 * 审查中心数据面：评审记录 / 评论草稿 / 按仓库的 PR 列表，以及评论发布。
 * 状态所有权（设计 §7）：记录、草稿、findingId 都在 Host 服务端，这里只做投影与动作编排。
 */
export function useReviewCenter(params: {
  workspacePath: string;
  workspaceIdentity?: string;
}): UseReviewCenterResult {
  const { workspacePath, workspaceIdentity } = params;
  const services = useServices();
  const historyService = services.reviewHistoryService;
  const pullRequestService = services.pullRequestService;
  const sessionService = services.zcodeSessionService;
  const projectService = services.projectService;
  const gitService = services.gitService;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [records, setRecords] = useState<ReviewRecord[]>([]);
  const [drafts, setDrafts] = useState<ReviewCommentDraft[]>([]);
  const [repoGroups, setRepoGroups] = useState<ReviewCenterRepoGroup[]>([]);

  // 无工作区时落到外部评审作用域：记录照常列出，外部 PR 的发布走记录里的 ref；
  // 只有需要本地 git 的能力（PR 列表、当前 PR 解析）在无工作区时自然返回空。
  const scopePath = workspacePath.trim() || EXTERNAL_REVIEW_SCOPE;
  const target = useMemo(
    () => ({
      workspacePath: scopePath,
      ...(workspaceIdentity?.trim() ? { workspaceIdentity: workspaceIdentity.trim() } : {}),
    }),
    [scopePath, workspaceIdentity],
  );

  const refresh = useCallback(async () => {
    if (!historyService) return;
    setLoading(true);
    setError(null);
    try {
      const [nextRecords, nextDrafts] = await Promise.all([
        historyService.listReviews(target),
        historyService.listDrafts(target),
      ]);
      setRecords(nextRecords);
      setDrafts(nextDrafts);
    } catch (thrown) {
      logger.warn("[review-center] 读取评审记录失败", {
        workspacePath: target.workspacePath,
        error: String(thrown),
      });
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setLoading(false);
    }
  }, [historyService, target]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadRepoGroups = useCallback(async () => {
    if (!pullRequestService) return;
    setLoading(true);
    setError(null);
    try {
      const candidates = new Set<string>();
      // PR 列表必须走本地 git / gh，cwd 只能是有工作区的目录；外部作用域不参与。
      if (workspacePath.trim()) candidates.add(workspacePath);
      if (projectService) {
        const projects = await projectService.readProjects();
        for (const project of projects) {
          // v1 只做本地仓库（评审 §2.2 非目标排除远程）。
          if (project.deleted || project.hostId !== "local") continue;
          for (const root of project.roots) candidates.add(root.rootPath);
        }
      }
      // 仓库 ≠ 项目目录：逐个探测 .git，按 repoRoot 去重；非仓库 root 直接跳过，
      // 同一仓库被多个项目/root 引用时只展示一条（仓库是独立实体，项目只是组织容器）。
      const groups: ReviewCenterRepoGroup[] = [];
      const seenRepoRoots = new Set<string>();
      for (const path of candidates) {
        try {
          const summary = await gitService.getRepositorySummary({ workspacePath: path });
          if (!summary.isRepository || seenRepoRoots.has(summary.repoRoot)) continue;
          seenRepoRoots.add(summary.repoRoot);
          let prs: PullRequestSummary[] = [];
          let error: string | undefined;
          try {
            prs = await pullRequestService.listPullRequests({ workspacePath: path, state: "open" });
          } catch (thrown) {
            error = thrown instanceof Error ? thrown.message : String(thrown);
          }
          groups.push({
            workspacePath: path,
            repoRoot: summary.repoRoot,
            name: repoName(summary.repoRoot),
            prs,
            ...(error ? { error } : {}),
          });
        } catch {
          // 探测失败（目录不可读、非 git）不作为仓库展示。
        }
      }
      setRepoGroups(groups);
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setLoading(false);
    }
  }, [gitService, projectService, pullRequestService, workspacePath]);

  const backfillFindings = useCallback(
    async (record: ReviewRecord) => {
      if (!historyService || record.findings.length > 0) return;
      try {
        const messages = await sessionService.readSessionMessages({
          ...target,
          sessionId: record.sessionId,
        });
        const findings: ReviewFindingInput[] = [];
        for (const message of messages) {
          if (message.info.role !== "assistant") continue;
          for (const comment of extractAssistantCodeComments(
            textFromZCodeMessageParts(message.parts),
          )) {
            findings.push({
              repoRoot: record.repos.length === 1 ? (record.repos[0]?.repoRoot ?? "") : "",
              file: comment.file,
              ...(comment.startLine ? { startLine: comment.startLine } : {}),
              ...(comment.endLine ? { endLine: comment.endLine } : {}),
              priority: comment.priority ?? 2,
              title: comment.title,
              detail: comment.body,
            });
          }
        }
        if (findings.length === 0) return;
        await historyService.registerFindings({ ...target, sessionId: record.sessionId, findings });
        await refresh();
      } catch (thrown) {
        logger.warn("[review-center] 回填发现项失败", {
          sessionId: record.sessionId,
          error: String(thrown),
        });
      }
    },
    [historyService, refresh, sessionService, target],
  );

  const updateFindingState = useCallback(
    async (findingId: string, state: ReviewFindingState) => {
      if (!historyService) return;
      await historyService.updateFindingState({ ...target, findingId, state });
      await refresh();
    },
    [historyService, refresh, target],
  );

  const resolvePrRef = useCallback(
    async (record: ReviewRecord): Promise<PullRequestRef | null> => {
      if (record.target.source.kind === "pull-request") return record.target.source.ref;
      // 外部作用域没有本地仓库，无法解析"当前 PR"；只认记录自带的 ref。
      if (!pullRequestService || !workspacePath.trim()) return null;
      try {
        const summary = await pullRequestService.getCurrentPullRequest({ workspacePath });
        return summary?.ref ?? null;
      } catch (thrown) {
        logger.warn("[review-center] 读取当前 PR 失败", { workspacePath, error: String(thrown) });
        return null;
      }
    },
    [pullRequestService, workspacePath],
  );

  const saveDraft = useCallback<UseReviewCenterResult["saveDraft"]>(
    async ({ record, body, anchor }) => {
      if (!historyService) return false;
      const ref = await resolvePrRef(record);
      if (!ref) {
        setError("当前工作区没有关联 PR，无法保存评论草稿");
        return false;
      }
      await historyService.saveDraft({
        ...target,
        body,
        ref,
        ...(anchor ? { anchor } : {}),
      });
      await refresh();
      return true;
    },
    [historyService, refresh, resolvePrRef, target],
  );

  const deleteDraft = useCallback(
    async (draftId: string) => {
      if (!historyService) return;
      await historyService.deleteDraft({ ...target, draftId });
      await refresh();
    },
    [historyService, refresh, target],
  );

  const publishDraft = useCallback<UseReviewCenterResult["publishDraft"]>(
    async (draft) => {
      if (!pullRequestService || !historyService) {
        return { ok: false, message: "当前 Host 未提供评审发布服务" };
      }
      // 外部 PR 的评论要在某个本地仓库目录里跑 gh/glab；没有工作区时明确拒绝，
      // 不用一个不存在的 cwd 去猜（发布失败也不该留下半条状态）。
      if (!workspacePath.trim()) {
        return { ok: false, message: "发布评论需要先打开一个工作区（gh/glab 需要本地目录作为 cwd）" };
      }
      try {
        await pullRequestService.publishComment({
          workspacePath,
          ref: draft.ref,
          body: draft.body,
          ...(draft.anchor ? { anchor: draft.anchor } : {}),
        });
        // 发布成功才删草稿（§6.5）；失败保留可重试。
        await historyService.deleteDraft({ ...target, draftId: draft.draftId });
        await refresh();
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 发布评论失败", { draftId: draft.draftId, error: message });
        return { ok: false, message };
      }
    },
    [historyService, pullRequestService, refresh, target, workspacePath],
  );

  return {
    available: Boolean(historyService),
    loading,
    error,
    records,
    drafts,
    repoGroups,
    refresh,
    loadRepoGroups,
    backfillFindings,
    updateFindingState,
    resolvePrRef,
    saveDraft,
    deleteDraft,
    publishDraft,
  };
}
