// 对象详情面板（docs/git/code-review-menu-design.md §3.1 详情面板，S5 问题工作台）。
// 从 ReviewCenterPage 拆出（v7.2：页面超行数上限）：返回行 + worktree 合并条 + 对象详情。
// 纯渲染与动作转发：数据与动作由页面注入，这里不持业务状态。
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { WorktreeMergeBar } from "./WorktreePanel.js";
import type { WorktreeReviewObject } from "./WorktreePanel.js";
import { ReviewObjectDetail } from "./ReviewObjectDetail.js";
import type { ReviewMrDiffPublishHandler } from "./ReviewMrDiffPane.js";
import type { PullRequestComment, GitCommentFix, ReviewFinding, ReviewRecord } from "./contract.js";
import type { ReviewObject } from "./reviewCenterModel.js";
import type { PullRequestFileSnapshot } from "./contract.js";

/** 详情面板合并动作入参：worktree 对象（页面内完成项目反查与冲突二选一编排）。 */
export interface ReviewCenterDetailPaneProps {
  obj: ReviewObject;
  records: ReviewRecord[];
  findings: ReviewFinding[];
  comments: PullRequestComment[];
  commentFixes: Record<string, GitCommentFix>;
  mrFiles: PullRequestFileSnapshot[] | null;
  loadingRemote: boolean;
  canFix: boolean;
  commentDrafts: Record<string, string>;
  selectedFindings: Record<string, boolean>;
  selectedComments: Record<string, boolean>;
  /** worktree 详情：合并条 pending（合并编排 / 冲突处理进行中）。 */
  worktreeMergePending: boolean;
  /** worktree 详情：合并动作（页面统一编排：项目反查 + 冲突二选一）。 */
  onMergeWorktree?: (obj: WorktreeReviewObject) => void;
  onPublishDiffComment: ReviewMrDiffPublishHandler;
  onToggleFinding: (findingId: string) => void;
  onToggleComment: (commentId: string) => void;
  onOpenIssue: (finding: ReviewFinding | null) => void;
  onFixFindings: (findingIds: string[]) => void;
  onPublishFindings: (ids: string[]) => void;
  onIgnoreFinding: (findingId: string) => void;
  onToggleDisposition: (finding: ReviewFinding) => void;
  onOpenPlanFinding: (finding: ReviewFinding) => void;
  onOpenPlanComment: (comment: PullRequestComment) => void;
  onFixComment: (comment: PullRequestComment) => void;
  onFixComments: (comments: PullRequestComment[]) => void;
  onReplyComment: (comment: PullRequestComment, body: string) => void;
  onResolveComment: (comment: PullRequestComment) => void;
  onCommentDraftChange: (findingId: string, text: string) => void;
  /** v7.3 自动修复进度（§8.7）：记录带 autoFix 时的进度文案与可跳转的修复会话。 */
  autoFixNotice?: { text: string; sessionId?: string } | null;
  onJumpSession?: (sessionId: string) => void;
  /** v7.3：MR 的 PR 评论自动修复面板（开关与批次状态），由页面渲染后传入。 */
  commentAutoFixBar?: ReactNode;
  /** 远端内容拉取失败原因（null = 未失败）：Git 评论 / MR diff 各自区分加载中、无内容、失败。 */
  commentsError: string | null;
  mrFilesError: string | null;
  /** 拉取失败后重试（重新拉评论与 diff）。 */
  onRetryDetail: () => void;
  /** 该对象有评审会话在跑（发现项空态分流 + 发起门禁）。 */
  reviewRunning: boolean;
  runningSessionId: string | null;
  /** 详情内发起 CR（沿用列表同一弹窗）；非 git 目录不传。 */
  onStartReview?: () => void;
  /** 发起入口禁用原因；有值即禁用。 */
  startDisabledReason: string | null;
  onBack: () => void;
}

export function ReviewCenterDetailPane({
  obj,
  records,
  findings,
  comments,
  commentFixes,
  mrFiles,
  loadingRemote,
  canFix,
  commentDrafts,
  selectedFindings,
  selectedComments,
  worktreeMergePending,
  onMergeWorktree,
  onPublishDiffComment,
  onToggleFinding,
  onToggleComment,
  onOpenIssue,
  onFixFindings,
  onPublishFindings,
  onIgnoreFinding,
  onToggleDisposition,
  onOpenPlanFinding,
  onOpenPlanComment,
  onFixComment,
  onFixComments,
  onReplyComment,
  onResolveComment,
  onCommentDraftChange,
  autoFixNotice,
  onJumpSession,
  commentAutoFixBar,
  commentsError,
  mrFilesError,
  onRetryDetail,
  reviewRunning,
  runningSessionId,
  onStartReview,
  startDisabledReason,
  onBack,
}: ReviewCenterDetailPaneProps) {
  const autoFixSessionId = autoFixNotice?.sessionId;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-none px-2 pt-2">
        <Button type="button" variant="ghost" size="sm" aria-label="返回" onClick={onBack}>
          ← 返回
        </Button>
      </div>
      {autoFixNotice ? (
        <div className="flex flex-none items-center gap-2 px-4 pb-1 text-ui-xs text-foreground-subtle">
          <span>{autoFixNotice.text}</span>
          {autoFixSessionId && onJumpSession ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onJumpSession(autoFixSessionId)}
            >
              跳转修复会话 ↗
            </Button>
          ) : null}
        </div>
      ) : null}
      {obj.kind === "worktree" && onMergeWorktree ? (
        <WorktreeMergeBar
          obj={obj}
          findings={findings}
          pending={worktreeMergePending}
          onMerge={() => onMergeWorktree(obj)}
        />
      ) : null}
      <ReviewObjectDetail
        obj={obj}
        records={records}
        findings={findings}
        comments={comments}
        commentFixes={commentFixes}
        mrFiles={mrFiles}
        onPublishDiffComment={onPublishDiffComment}
        loadingRemote={loadingRemote}
        canFix={canFix}
        commentDrafts={commentDrafts}
        selectedFindings={selectedFindings}
        selectedComments={selectedComments}
        onToggleFinding={onToggleFinding}
        onToggleComment={onToggleComment}
        onOpenIssue={onOpenIssue}
        onFixFindings={onFixFindings}
        onPublishFindings={onPublishFindings}
        onIgnoreFinding={onIgnoreFinding}
        onToggleDisposition={onToggleDisposition}
        onOpenPlanFinding={onOpenPlanFinding}
        onOpenPlanComment={onOpenPlanComment}
        onFixComment={onFixComment}
        onFixComments={onFixComments}
        onReplyComment={onReplyComment}
        onResolveComment={onResolveComment}
        onCommentDraftChange={onCommentDraftChange}
        commentAutoFixBar={commentAutoFixBar}
        commentsError={commentsError}
        mrFilesError={mrFilesError}
        onRetryDetail={onRetryDetail}
        reviewRunning={reviewRunning}
        runningSessionId={runningSessionId}
        {...(obj.kind !== "not-repo" ? { onStartReview } : {})}
        {...(onJumpSession ? { onJumpSession } : {})}
        startDisabledReason={startDisabledReason}
      />
    </div>
  );
}
