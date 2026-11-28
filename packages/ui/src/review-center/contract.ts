/**
 * review-center 对外契约：审查中心（docs/git/code-review-menu-design.md §4）。
 * 页面只消费这里的类型与服务面；服务实现与 shared 数据形状都经本层收口。
 */
import type {
  CommentAnchor,
  PullRequestRef,
  PullRequestSummary,
  ReviewCommentDraft,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingState,
  ReviewRecord,
} from "@zcode/shared";

export type {
  CommentAnchor,
  PullRequestRef,
  PullRequestSummary,
  ReviewCommentDraft,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingState,
  ReviewRecord,
};
export type ReviewTarget = import("@zcode/shared").ReviewTarget;

export { IPullRequestService, IReviewHistoryService } from "@zcode/services";
