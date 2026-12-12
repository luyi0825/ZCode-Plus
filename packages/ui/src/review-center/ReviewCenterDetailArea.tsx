// 对象详情区容器（docs/git/code-review-menu-design.md §3.1 详情面板，S5 问题工作台）。
// 从 ReviewCenterPage 拆出（v7.2：页面超行数上限）：详情 JSX 与四组大回调（方案 / 回复 /
// resolve / 处置）集中在此，页面只传中心与动作句柄。纯装配：数据状态与打开动作
// （openObject）仍属页面——发起弹窗与列表行内都要它们。
import { useState, type ReactNode } from "react";
import { ReviewCenterDetailPane } from "./ReviewCenterDetailPane.js";
import type { WorktreeReviewObject } from "./WorktreePanel.js";
import type { useReviewCenter } from "./useReviewCenter.js";
import type { useReviewDetailActions } from "./useReviewDetailActions.js";
import type {
  GitCommentFix,
  PullRequestComment,
  PullRequestFileSnapshot,
  ReviewFinding,
  ReviewRecord,
} from "./contract.js";
import {
  COMMENT_FIX_STATE_LABEL,
  FINDING_STATE_LABEL,
  type ReviewObject,
} from "./reviewCenterModel.js";

type CenterShape = ReturnType<typeof useReviewCenter>;
type DetailActionsShape = ReturnType<typeof useReviewDetailActions>;

interface ReviewCenterDetailAreaProps {
  obj: ReviewObject;
  center: CenterShape;
  detailActions: DetailActionsShape;
  /** 详情派生（页面 useMemo：记录 / 发现 / findingId → 记录映射）。 */
  detailRecords: ReviewRecord[];
  detailFindings: ReviewFinding[];
  /** Git 评论与本地修复层（页面状态，回复 / resolve 后由 refreshDetail 刷新）。 */
  comments: PullRequestComment[];
  commentFixes: Record<string, GitCommentFix>;
  mrFiles: PullRequestFileSnapshot[] | null;
  loadingRemote: boolean;
  refreshDetail: () => Promise<void>;
  canFix: boolean;
  selectedFindings: Record<string, boolean>;
  onToggleFinding: (findingId: string) => void;
  onOpenIssue: (finding: ReviewFinding | null) => void;
  /** v7.3 自动修复进度（§8.7）：进度文案与跳转修复会话的入口。 */
  autoFixNotice?: { text: string; sessionId?: string } | null;
  onJumpSession?: (sessionId: string) => void;
  /** v7.3：MR 的 PR 评论自动修复面板（按 MR 的开关、批次状态与确认弹层）。 */
  commentAutoFixBar?: ReactNode;
  /** 远端内容拉取失败原因（null = 未失败）：Git 评论 / MR diff 各自区分加载中、无内容、失败。 */
  commentsError: string | null;
  mrFilesError: string | null;
  onRetryDetail: () => void;
  /** 运行中的评审会话 id 集合（页面事实源）；本区据此算空态分流与发起门禁。 */
  runningSessionIds: ReadonlySet<string>;
  /** 评审会话创建进行中（任一路径）：发起入口禁用，防重复发起。 */
  launchPending: boolean;
  /** 详情内发起 CR（沿用列表同一弹窗）。 */
  onStartReview: () => void;
  /** worktree 详情：合并动作与 pending（页面统一编排：项目反查 + 冲突二选一）。 */
  onMergeWorktree?: (obj: WorktreeReviewObject) => void;
  worktreeMergePending?: boolean;
  onBack: () => void;
}

export function ReviewCenterDetailArea({
  obj,
  center,
  detailActions,
  detailRecords,
  detailFindings,
  comments,
  commentFixes,
  mrFiles,
  loadingRemote,
  refreshDetail,
  canFix,
  selectedFindings,
  onToggleFinding,
  onOpenIssue,
  autoFixNotice,
  onJumpSession,
  commentAutoFixBar,
  commentsError,
  mrFilesError,
  onRetryDetail,
  runningSessionIds,
  launchPending,
  onStartReview,
  onMergeWorktree,
  worktreeMergePending = false,
  onBack,
}: ReviewCenterDetailAreaProps) {
  // Git 评论勾选（跨页选择保留）只被对象详情分支使用，状态收在容器内。
  const [selectedComments, setSelectedComments] = useState<Record<string, boolean>>({});
  // 该对象上运行中的评审记录（空态分流与发起门禁；跨记录判断、不取首条，同 RUN-01）。
  const runningRecord = detailRecords.find((record) => runningSessionIds.has(record.sessionId));
  const startDisabledReason = runningRecord
    ? "评审进行中，不能重复发起"
    : launchPending
      ? "正在创建评审会话，请稍候"
      : null;
  return (
    <ReviewCenterDetailPane
      obj={obj}
      records={detailRecords}
      findings={detailFindings}
      comments={comments}
      commentFixes={commentFixes}
      mrFiles={mrFiles}
      onPublishDiffComment={detailActions.publishDiffComment}
      loadingRemote={loadingRemote}
      canFix={canFix}
      commentDrafts={detailActions.commentDrafts}
      selectedFindings={selectedFindings}
      selectedComments={selectedComments}
      worktreeMergePending={worktreeMergePending}
      {...(obj.kind === "worktree" && onMergeWorktree ? { onMergeWorktree } : {})}
      onToggleFinding={onToggleFinding}
      onToggleComment={(commentId) =>
        setSelectedComments((current) => ({ ...current, [commentId]: !current[commentId] }))
      }
      onOpenIssue={onOpenIssue}
      onFixFindings={detailActions.openFixFindings}
      onPublishFindings={(ids) => detailActions.setPublishConfirmIds(ids)}
      onIgnoreFinding={(findingId) => void center.updateFindingState(findingId, "ignored")}
      onToggleDisposition={(finding) =>
        void center.updateFindingPatch({
          findingId: finding.findingId,
          disposition: finding.disposition === "pub" ? "fix" : "pub",
        })
      }
      onOpenPlanFinding={(finding) =>
        detailActions.setPlanTarget({
          id: finding.findingId,
          source: "finding",
          title: finding.title,
          location: `${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`,
          stateLabel: FINDING_STATE_LABEL[finding.state],
          fixPlan: finding.fixPlan ?? "",
          ...(finding.fixDiff ? { fixDiff: finding.fixDiff } : {}),
          ...(finding.userNote ? { userNote: finding.userNote } : {}),
          canConfirm: finding.state === "recheck",
        })
      }
      onOpenPlanComment={(comment) => {
        const fix = comment.discussionId ? commentFixes[comment.discussionId] : undefined;
        detailActions.setPlanTarget({
          id: comment.discussionId ?? comment.commentId,
          source: "comment",
          title: comment.author,
          location:
            comment.anchor && "path" in comment.anchor
              ? `${comment.anchor.path}${comment.anchor.kind === "line" ? `:${comment.anchor.line}` : ""}`
              : "PR 级",
          stateLabel: fix
            ? COMMENT_FIX_STATE_LABEL[fix.fixState]
            : comment.resolved
              ? "已解决"
              : "待解决",
          fixPlan: fix?.fixPlan ?? "",
          ...(fix?.fixDiff ? { fixDiff: fix.fixDiff } : {}),
          ...(fix?.userNote ? { userNote: fix.userNote } : {}),
          // 自动批次的条目按批确认（提交、推送后回复），不走这里的单条确认。
          canConfirm: fix?.fixState === "recheck" && !fix?.autoBatch,
        });
      }}
      onFixComment={(comment) => detailActions.openFixComments([comment])}
      onFixComments={detailActions.openFixComments}
      onReplyComment={(comment, body) => {
        const location = locationOf(obj);
        if (!location) return;
        void center
          .replyToComment(
            { ...location, replyTargetId: comment.discussionId ?? comment.commentId },
            body,
          )
          .then(async (result) => {
            if (result.ok) await refreshDetail();
          });
      }}
      onResolveComment={(comment) => {
        const location = locationOf(obj);
        const discussionId = comment.discussionId;
        if (!location || !discussionId) return;
        void center
          .setDiscussionResolved(location, discussionId, !comment.resolved)
          .then(async (result) => {
            if (result.ok) await refreshDetail();
          });
      }}
      onCommentDraftChange={(findingId, text) =>
        detailActions.setCommentDrafts((current) => ({ ...current, [findingId]: text }))
      }
      autoFixNotice={autoFixNotice}
      onJumpSession={onJumpSession}
      commentAutoFixBar={commentAutoFixBar}
      commentsError={commentsError}
      mrFilesError={mrFilesError}
      onRetryDetail={onRetryDetail}
      reviewRunning={Boolean(runningRecord)}
      runningSessionId={runningRecord?.sessionId ?? null}
      {...(obj.kind !== "not-repo" ? { onStartReview } : {})}
      startDisabledReason={startDisabledReason}
      onBack={onBack}
    />
  );
}

/** 对象 → MR 动作定位（回复 / resolve 的定位依据；无 MR 对象返回 null）。 */
function locationOf(obj: ReviewObject) {
  if (obj.kind !== "pull-request") return null;
  return obj.workspacePath
    ? { ref: obj.ref, workspacePath: obj.workspacePath }
    : obj.repoIdentity
      ? { ref: obj.ref, repo: obj.repoIdentity }
      : { ref: obj.ref };
}
