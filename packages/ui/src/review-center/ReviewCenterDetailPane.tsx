// 对象详情面板（docs/git/code-review-menu-design.md §3.1 详情面板，S5 问题工作台）。
// 从 ReviewCenterPage 拆出（v7.2：页面超行数上限）：返回行 + worktree 合并条 + 对象详情。
// 纯渲染与动作转发：数据与动作由页面注入，这里不持业务状态。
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
  onBack,
}: ReviewCenterDetailPaneProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-none px-2 pt-2">
        <Button type="button" variant="ghost" size="sm" aria-label="返回" onClick={onBack}>
          ← 返回
        </Button>
      </div>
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
      />
    </div>
  );
}
