// 对象详情动作编排（docs/git/code-review-menu-design.md §8.4 修复闭环、§8.5 发布、§10.4 闸门）。
// 页面层只持有弹层状态，这里编排：批量修复建会话 → fixing → 懒推进 recheck → 人确认/退回；
// Git 评论确认时回复原线程 + 平台 resolve；发布走确认后发表（失败保留可重试）。
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import { toast } from "@/components/ui/toast.js";
import type { GitCommentFix, PullRequestComment, ReviewFinding, ReviewRecord } from "./contract.js";
import { defaultFixPlan, findingCommentText } from "./reviewCenterModel.js";
import { locationOfObject } from "./reviewCenterModel.js";
import {
  markFindingsFixing,
  useReviewFixLauncher,
  type FixTaskInput,
} from "./useReviewFixLauncher.js";
import type { FixDraftItem } from "./ReviewFixDialog.js";
import type { ReviewPlanTarget } from "./ReviewPlanDialog.js";
import type { UseReviewCenterResult } from "./useReviewCenter.js";
import type { ReviewObject } from "./reviewCenterModel.js";
import type { ReviewMrDiffPublishHandler } from "./ReviewMrDiffPane.js";

export function detailObjKeyLabel(obj: ReviewObject): string {
  if (obj.kind === "pull-request") {
    return `${obj.ref.owner}/${obj.ref.repo} #${obj.ref.number}`;
  }
  return obj.name;
}

interface DetailActionsDeps {
  center: UseReviewCenterResult;
  fixLauncher: ReturnType<typeof useReviewFixLauncher>;
  detailObj: ReviewObject | null;
  detailFindings: ReviewFinding[];
  recordByFindingId: Map<string, ReviewRecord>;
  comments: PullRequestComment[];
  commentFixes: Record<string, GitCommentFix>;
  refreshDetail: () => Promise<void>;
  setNotice: (message: string) => void;
  toastFixLaunched: string;
  /** MR 评论草稿状态由页面持有（详情打开时重置）。 */
  commentDrafts: Record<string, string>;
  setCommentDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  /** §7.4 守卫用：命中克隆的远程 MR 修复发起前取实时 git 状态；缺失时跳过守卫（旧 Host）。 */
  gitService?: {
    getRepositorySummary(params: {
      workspacePath: string;
    }): Promise<import("@zcode/shared").GitRepositorySummary>;
  };
}

/** 修复 / 方案闸门 / 发布 / 回复 / resolve 的编排；弹层状态也在此持有。 */
export function useReviewDetailActions(deps: DetailActionsDeps) {
  const {
    fixLauncher,
    detailObj,
    detailFindings,
    recordByFindingId,
    comments,
    commentFixes,
    refreshDetail,
    setNotice,
    toastFixLaunched,
    commentDrafts,
    setCommentDrafts,
    gitService,
  } = deps;
  // 服务面按成员解构（hooks 依赖数组使用稳定成员引用，不依赖整包 center 对象）。
  const {
    updateFindingState,
    updateFindingPatch,
    saveCommentFix,
    replyToComment,
    setDiscussionResolved,
    publishFindingComment,
    publishDiffComment: publishMrComment,
  } = deps.center;
  const [fixDialog, setFixDialog] = useState<{
    source: "finding" | "comment";
    targets: FixDraftItem[];
  } | null>(null);
  const [planTarget, setPlanTarget] = useState<ReviewPlanTarget | null>(null);
  const [publishConfirmIds, setPublishConfirmIds] = useState<string[] | null>(null);

  /**
   * §7.4 守卫（仅命中克隆的远程 MR 修复）：workspacePath 与 repoIdentity 并存 = 本地命中。
   * 修复是对该检出本地的写动作，发起前取实时 git 状态（列表时的快照会过期）：
   * 脏检出拒绝（避免用户未提交改动混进修复 diff）；分支 ≠ MR 源分支提示先手动切换——
   * P0 不代切分支（切分支是侵入动作，等克隆编排落地后由显式确认编排执行）。
   * 返回拦截文案（null = 放行）。
   */
  const guardMatchedClone = useCallback(
    async (workspacePath: string, headBranch: string): Promise<string | null> => {
      if (!gitService) {
        return null;
      }
      const summary = await gitService.getRepositorySummary({ workspacePath }).catch(() => null);
      if (!summary) {
        return null;
      }
      if (!summary.isGitAvailable || !summary.isRepository) {
        return "本地克隆目录已不可用（不是有效的 git 仓库），请检查目录或重新克隆后再修复";
      }
      if (summary.isDirty) {
        return "本地检出有未提交改动：为避免混入修复 diff，请先提交或暂存本地改动后再修复";
      }
      const currentBranch = summary.headRefType === "branch" ? (summary.branchName ?? null) : null;
      if (currentBranch && currentBranch !== headBranch) {
        return `当前检出分支 ${currentBranch} ≠ MR 源分支 ${headBranch}，请先切换到 ${headBranch} 再修复`;
      }
      return null;
    },
    [gitService],
  );

  /** §8.7：同一工作区同时只允许一个修复会话改文件——发现项或 Git 评论有修复在跑时不再发起。 */
  const hasRunningFix = useCallback(
    () =>
      detailFindings.some((candidate) => candidate.state === "fixing") ||
      Object.values(commentFixes).some((fix) => fix.fixState === "fixing"),
    [commentFixes, detailFindings],
  );

  const openFixFindings = useCallback(
    async (findingIds: string[]) => {
      const targets: FixDraftItem[] = [];
      for (const id of findingIds) {
        const finding = detailFindings.find((candidate) => candidate.findingId === id);
        if (!finding) continue;
        targets.push({
          id: finding.findingId,
          label: `${finding.title} · ${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`,
          plan: defaultFixPlan(finding),
          note: finding.userNote ?? "",
        });
      }
      if (targets.length === 0) return;
      if (hasRunningFix()) {
        setNotice("已有修复正在进行，完成后再发起");
        return;
      }
      // §7.4：命中克隆的远程 MR，修复弹层打开前先守卫（不开了弹窗才告诉用户不能修）。
      if (
        detailObj?.kind === "pull-request" &&
        detailObj.workspacePath &&
        detailObj.repoIdentity
      ) {
        const block = await guardMatchedClone(detailObj.workspacePath, detailObj.ref.headBranch);
        if (block) {
          setNotice(block);
          return;
        }
      }
      setFixDialog({ source: "finding", targets });
    },
    [detailFindings, detailObj, guardMatchedClone, hasRunningFix, setNotice],
  );

  const openFixComments = useCallback(
    async (threadComments: PullRequestComment[]) => {
      const targets: FixDraftItem[] = threadComments.map((comment) => ({
        id: comment.discussionId ?? comment.commentId,
        label: `${comment.author} · ${
          comment.anchor && "path" in comment.anchor
            ? `${comment.anchor.path}${comment.anchor.kind === "line" ? `:${comment.anchor.line}` : ""}`
            : "PR 级"
        }`,
        plan: `按 ${comment.author} 的意见修改${
          comment.anchor && "path" in comment.anchor ? ` ${comment.anchor.path}` : "相关代码"
        }：${comment.body}`,
        note: commentFixes[comment.discussionId ?? comment.commentId]?.userNote ?? "",
      }));
      if (targets.length === 0) return;
      if (hasRunningFix()) {
        setNotice("已有修复正在进行，完成后再发起");
        return;
      }
      // §7.4：同 openFixFindings，命中克隆的远程 MR 修复前守卫。
      if (
        detailObj?.kind === "pull-request" &&
        detailObj.workspacePath &&
        detailObj.repoIdentity
      ) {
        const block = await guardMatchedClone(detailObj.workspacePath, detailObj.ref.headBranch);
        if (block) {
          setNotice(block);
          return;
        }
      }
      setFixDialog({ source: "comment", targets });
    },
    [commentFixes, detailObj, guardMatchedClone, hasRunningFix, setNotice],
  );

  const handleFixConfirm = useCallback(
    async (drafts: FixDraftItem[]) => {
      const dialog = fixDialog;
      setFixDialog(null);
      if (!dialog || !detailObj) return;
      // 修复会话 cwd：本地仓库工作区；免 clone 外部对象明确拒绝（§8.3）。
      const fixWorkspace =
        detailObj.kind === "local"
          ? detailObj.workspacePath
          : detailObj.kind === "pull-request"
            ? detailObj.workspacePath
            : null;
      if (!fixWorkspace) {
        // 克隆并评审入口（切片 7）未落地：如实指向手动克隆路径，不引导用户找不存在的克隆按钮。
        setNotice(
          "免 clone 外部对象暂不支持本地修复：克隆入口开发中，可自行克隆仓库并添加为本地工作区后发起 CR",
        );
        return;
      }
      const tasks: FixTaskInput[] = drafts.map((draft) => {
        const finding = detailFindings.find((candidate) => candidate.findingId === draft.id);
        return {
          targetId: draft.id,
          location: finding
            ? `${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`
            : (draft.label.split(" · ")[1] ?? "PR 级"),
          title: finding?.title ?? draft.label.split(" · ")[0] ?? draft.id,
          detail: finding?.detail ?? "",
          fixPlan: draft.plan.trim(),
          ...(draft.note.trim() ? { userNote: draft.note.trim() } : {}),
        };
      });
      const headline = `${dialog.source === "comment" ? "修复 Git 评论问题" : "修复 CR 发现项"}（${detailObjKeyLabel(detailObj)}）`;
      const launched = await fixLauncher.launchFix({
        workspacePath: fixWorkspace,
        headline,
        tasks,
      });
      if (!launched.ok) {
        setNotice(`修复会话创建失败：${launched.message}`);
        return;
      }
      if (dialog.source === "finding") {
        await markFindingsFixing(
          { updateFindingPatch, updateFindingState },
          drafts.map((draft) => ({
            findingId: draft.id,
            state: detailFindings.find((candidate) => candidate.findingId === draft.id)?.state,
            fixPlan: draft.plan.trim(),
            ...(draft.note.trim() ? { userNote: draft.note.trim() } : {}),
          })),
          launched.sessionId,
        );
      } else {
        const location = detailObj ? locationOfObject(detailObj) : null;
        for (const draft of drafts) {
          const fix: GitCommentFix = {
            discussionId: draft.id,
            fixState: "fixing",
            fixPlan: draft.plan.trim(),
            ...(draft.note.trim() ? { userNote: draft.note.trim() } : {}),
            fixSessionId: launched.sessionId,
          };
          if (location) {
            await saveCommentFix(location, fix);
          }
        }
      }
      toast(toastFixLaunched);
    },
    [
      saveCommentFix,
      updateFindingPatch,
      updateFindingState,
      detailFindings,
      detailObj,
      fixDialog,
      fixLauncher,
      toastFixLaunched,
      setNotice,
    ],
  );

  /** 方案确认（FIX-03 人工闸门）：发现项 → fixed；Git 评论 → 回复原线程 + resolve + fixed。 */
  const handlePlanConfirm = useCallback(
    async (target: ReviewPlanTarget) => {
      setPlanTarget(null);
      if (target.source === "finding") {
        await updateFindingState(target.id, "fixed");
        setNotice("已确认修复");
        return;
      }
      const location = detailObj ? locationOfObject(detailObj) : null;
      if (!location) return;
      const replyResult = await replyToComment(
        { ...location, replyTargetId: target.id },
        `已修复：${target.fixPlan}`,
      );
      if (replyResult.ok) {
        await setDiscussionResolved(location, target.id, true);
      }
      await saveCommentFix(location, {
        discussionId: target.id,
        fixState: "fixed",
        fixPlan: target.fixPlan,
        ...(target.fixDiff ? { fixDiff: target.fixDiff } : {}),
        ...(target.userNote ? { userNote: target.userNote } : {}),
      });
      setNotice(
        replyResult.ok
          ? "已回复原线程并 Resolve"
          : `回复失败：${replyResult.message ?? ""}（本地修复态已标记已修复）`,
      );
      await refreshDetail();
    },
    [
      replyToComment,
      saveCommentFix,
      setDiscussionResolved,
      updateFindingState,
      detailObj,
      refreshDetail,
      setNotice,
    ],
  );

  /** 退回重修：状态回 open 并立刻打开可编辑方案（新说明进下一轮修复）。 */
  const handlePlanReopen = useCallback(
    (target: ReviewPlanTarget) => {
      setPlanTarget(null);
      if (target.source === "finding") {
        void updateFindingState(target.id, "open").then(() => openFixFindings([target.id]));
        return;
      }
      const location = detailObj ? locationOfObject(detailObj) : null;
      if (location) {
        void saveCommentFix(location, {
          discussionId: target.id,
          fixState: "open",
          ...(target.fixPlan ? { fixPlan: target.fixPlan } : {}),
          ...(target.userNote ? { userNote: target.userNote } : {}),
        });
      }
      const comment = comments.find(
        (candidate) => (candidate.discussionId ?? candidate.commentId) === target.id,
      );
      if (comment) openFixComments([comment]);
    },
    [saveCommentFix, updateFindingState, comments, detailObj, openFixComments, openFixFindings],
  );

  /** 发布 MR 评论（确认后发表）：逐条发布，失败保留 commentText 可重试（PUB-01）。 */
  const handlePublishConfirm = useCallback(async () => {
    const ids = publishConfirmIds;
    setPublishConfirmIds(null);
    if (!ids) return;
    let failed = 0;
    for (const id of ids) {
      const record = recordByFindingId.get(id);
      const finding = detailFindings.find((candidate) => candidate.findingId === id);
      if (!record || !finding) continue;
      const result = await publishFindingComment({
        record,
        finding,
        body: commentDrafts[id] ?? findingCommentText(finding),
      });
      if (!result.ok) failed += 1;
    }
    setNotice(failed > 0 ? `发布完成，${failed} 条失败（内容保留可重试）` : "评论已发布");
    await refreshDetail();
  }, [
    publishFindingComment,
    commentDrafts,
    detailFindings,
    publishConfirmIds,
    recordByFindingId,
    refreshDetail,
    setNotice,
  ]);

  /** MR diff 行级评论直达发布（§8.1）：成功后刷新 Git 评论（发布结果在「Git评论」页签可见）。 */
  const publishDiffComment = useCallback<ReviewMrDiffPublishHandler>(
    (input) => {
      const location = detailObj ? locationOfObject(detailObj) : null;
      if (!location) {
        return Promise.resolve({ ok: false, message: "该评审对象没有关联 MR" });
      }
      return publishMrComment(location, input.body, input.anchor).then(async (result) => {
        setNotice(result.ok ? "评论已发布" : `发布失败：${result.message ?? ""}`);
        if (result.ok) await refreshDetail();
        return result;
      });
    },
    [publishMrComment, detailObj, refreshDetail, setNotice],
  );

  return {
    fixDialog,
    setFixDialog,
    openFixFindings,
    openFixComments,
    handleFixConfirm,
    planTarget,
    setPlanTarget,
    handlePlanConfirm,
    handlePlanReopen,
    publishConfirmIds,
    setPublishConfirmIds,
    handlePublishConfirm,
    publishDiffComment,
    commentDrafts,
    setCommentDrafts,
  };
}
