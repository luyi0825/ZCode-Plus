// 审查中心 MR 协作动作组（docs/git/code-review-menu-design.md §8.2/§8.5/§9）。
// 从 useReviewCenter 拆出（v7：原文件超行数上限）：草稿 / 发布 / 评论 / resolve /
// comment-fixes / MR files 的编排在此；数据快照与列表仍在 useReviewCenter。
import { useCallback } from "react";
import { logger } from "@/logger.js";
import { useFindingPublisher } from "./useFindingPublisher.js";
import { repoIdentityFromRepoRoot } from "./reviewCenterModel.js";
import type {
  CommentAnchor,
  GitCommentFix,
  IPullRequestService,
  IReviewHistoryService,
  PullRequestComment,
  PullRequestFileSnapshot,
  PullRequestRef,
  ReviewCommentDraft,
  ReviewRecord,
} from "./contract.js";

/** MR 动作定位参数（与 useReviewCenter 的 PullRequestLocation 结构一致，避免环依赖）。 */
interface PullRequestLocation {
  ref: PullRequestRef;
  workspacePath?: string;
  repo?: import("./contract.js").PullRequestRepoIdentity;
  replyTargetId?: string;
}

/** 记录 → MR 动作定位参数：external 作用解析远程身份，本地取仓库工作区。 */
export function locationForRecord(record: ReviewRecord): PullRequestLocation | null {
  const ref = recordPullRequestRef(record);
  if (!ref) {
    return null;
  }
  const identity = recordRepoIdentity(record);
  if (identity) {
    return { ref, repo: identity };
  }
  const workspacePath = record.repos[0]?.workspacePath;
  return workspacePath ? { ref, workspacePath } : { ref };
}

function recordPullRequestRef(record: ReviewRecord): PullRequestRef | null {
  return record.target.source.kind === "pull-request" ? record.target.source.ref : null;
}

function recordRepoIdentity(record: ReviewRecord): ReturnType<
  typeof repoIdentityFromRepoRoot
> | null {
  if (record.target.scope.kind !== "external-repo") {
    return null;
  }
  return repoIdentityFromRepoRoot(record.target.scope.repoRoot);
}

interface UseReviewMrActionsParams {
  historyService?: IReviewHistoryService;
  pullRequestService?: IPullRequestService;
  workspacePath: string;
  target: { workspacePath: string; workspaceIdentity?: string };
  refresh: () => Promise<void>;
  setError: (message: string) => void;
}

/** MR 协作动作编排；服务缺失时逐项如实失败（与 useReviewCenter 同口径）。 */
export function useReviewMrActions(params: UseReviewMrActionsParams) {
  const { historyService, pullRequestService, workspacePath, target, refresh, setError } = params;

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

  const saveDraft = useCallback(
    async (input: {
      record: ReviewRecord;
      body: string;
      anchor?: Parameters<IReviewHistoryService["saveDraft"]>[0]["anchor"];
    }): Promise<boolean> => {
      if (!historyService) return false;
      const ref = await resolvePrRef(input.record);
      if (!ref) {
        setError("当前工作区没有关联 PR，无法保存评论草稿");
        return false;
      }
      await historyService.saveDraft({
        ...target,
        body: input.body,
        ref,
        ...(input.anchor ? { anchor: input.anchor } : {}),
      });
      await refresh();
      return true;
    },
    [historyService, refresh, resolvePrRef, setError, target],
  );

  const deleteDraft = useCallback(
    async (draftId: string) => {
      if (!historyService) return;
      await historyService.deleteDraft({ ...target, draftId });
      await refresh();
    },
    [historyService, refresh, target],
  );

  const publishDraft = useCallback(
    async (draft: ReviewCommentDraft): Promise<{ ok: boolean; message?: string }> => {
      if (!pullRequestService || !historyService) {
        return { ok: false, message: "当前 Host 未提供评审发布服务" };
      }
      // 外部 PR 的评论要在某个本地仓库目录里跑 gh/glab；没有工作区时明确拒绝，
      // 不用一个不存在的 cwd 去猜（发布失败也不该留下半条状态）。
      if (!workspacePath.trim()) {
        return {
          ok: false,
          message: "发布评论需要先打开一个工作区（gh/glab 需要本地目录作为 cwd）",
        };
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

  const publishFindingComment = useFindingPublisher({
    pullRequestService,
    historyService,
    target,
    refresh,
    locationForRecord,
  });

  const loadMrComments = useCallback(
    async (location: PullRequestLocation): Promise<PullRequestComment[]> => {
      if (!pullRequestService) {
        throw new Error("当前 Host 未提供 PR 服务");
      }
      return await pullRequestService.getPullRequestComments({
        ref: location.ref,
        ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
        ...(location.repo ? { repo: location.repo } : {}),
      });
    },
    [pullRequestService],
  );

  const replyToComment = useCallback(
    async (
      location: PullRequestLocation,
      body: string,
    ): Promise<{ ok: boolean; message?: string }> => {
      if (!pullRequestService) {
        return { ok: false, message: "当前 Host 未提供 PR 服务" };
      }
      if (!location.replyTargetId) {
        return { ok: false, message: "缺少回复目标线程" };
      }
      try {
        // 回复挂到线程（GitLab discussionId / GitHub 顶层评论 id，§10.2）。
        await pullRequestService.publishComment({
          ref: location.ref,
          body,
          inReplyTo: location.replyTargetId,
          ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
          ...(location.repo ? { repo: location.repo } : {}),
        });
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 回复评论失败", { error: message });
        return { ok: false, message };
      }
    },
    [pullRequestService],
  );

  // diff 行级评论直达发布（§8.1）：UI 侧已按 isLineAnchorable 预检构造锚点（不可锚已降文件级）；
  // 这里兜底平台拒锚（force-push 后行失效等）→ PR 级重发，与 §9.2 发现项发布同一降级链。
  const publishDiffComment = useCallback(
    async (
      location: PullRequestLocation,
      body: string,
      anchor?: CommentAnchor,
    ): Promise<{ ok: boolean; message?: string }> => {
      if (!pullRequestService) {
        return { ok: false, message: "当前 Host 未提供 PR 服务" };
      }
      // 与 publishDraft 同一守卫：外部 PR 的评论要在某个本地仓库目录里跑 gh/glab。
      if (!workspacePath.trim()) {
        return {
          ok: false,
          message: "发布评论需要先打开一个工作区（gh/glab 需要本地目录作为 cwd）",
        };
      }
      const publish = (withAnchor: boolean) =>
        pullRequestService.publishComment({
          ref: location.ref,
          body,
          ...(withAnchor && anchor ? { anchor } : {}),
          ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
          ...(location.repo ? { repo: location.repo } : {}),
        });
      try {
        try {
          await publish(Boolean(anchor));
        } catch (anchorThrown) {
          if (!anchor) throw anchorThrown;
          logger.warn("[review-center] 行级锚定被平台拒绝，降级为 PR 级重发", {
            anchorKind: anchor.kind,
            error: anchorThrown instanceof Error ? anchorThrown.message : String(anchorThrown),
          });
          await publish(false);
        }
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 发布 diff 评论失败", { error: message });
        return { ok: false, message };
      }
    },
    [pullRequestService, workspacePath],
  );

  const setDiscussionResolved = useCallback(
    async (
      location: PullRequestLocation,
      discussionId: string,
      resolved: boolean,
    ): Promise<{ ok: boolean; message?: string }> => {
      if (!pullRequestService) {
        return { ok: false, message: "当前 Host 未提供 PR 服务" };
      }
      try {
        await pullRequestService.resolveDiscussion({
          ref: location.ref,
          discussionId,
          resolved,
          ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
          ...(location.repo ? { repo: location.repo } : {}),
        });
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 切换线程解决态失败", { discussionId, error: message });
        return { ok: false, message };
      }
    },
    [pullRequestService],
  );

  const listCommentFixes = useCallback(
    async (location: PullRequestLocation): Promise<Record<string, GitCommentFix>> => {
      if (!historyService) return {};
      return await historyService.listCommentFixes({
        ref: location.ref,
        ...(location.repo?.hostname ? { hostname: location.repo.hostname } : {}),
      });
    },
    [historyService],
  );

  const saveCommentFix = useCallback(
    async (location: PullRequestLocation, fix: GitCommentFix): Promise<void> => {
      if (!historyService) return;
      await historyService.upsertCommentFix({
        ref: location.ref,
        ...(location.repo?.hostname ? { hostname: location.repo.hostname } : {}),
        fix,
      });
    },
    [historyService],
  );

  const loadMrFiles = useCallback(
    async (location: PullRequestLocation): Promise<PullRequestFileSnapshot[]> => {
      if (!pullRequestService) {
        throw new Error("当前 Host 未提供 PR 服务");
      }
      return await pullRequestService.getPullRequestFiles({
        ref: location.ref,
        ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
        ...(location.repo ? { repo: location.repo } : {}),
      });
    },
    [pullRequestService],
  );

  return {
    resolvePrRef,
    saveDraft,
    deleteDraft,
    publishDraft,
    publishFindingComment,
    loadMrComments,
    replyToComment,
    publishDiffComment,
    setDiscussionResolved,
    listCommentFixes,
    saveCommentFix,
    loadMrFiles,
  };
}

export type ReviewMrActions = ReturnType<typeof useReviewMrActions>;
