/**
 * review-center 对外契约：审查中心（docs/git/code-review-menu-design.md §3、§8）。
 * 页面只消费这里的类型与服务面；服务实现与 shared 数据形状都经本层收口。
 */
import type {
  CommentAnchor,
  CrConfig,
  CrConfigEntry,
  CrConfigScope,
  GitCommentFix,
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestFileSnapshot,
  PullRequestRef,
  PullRequestRepoIdentity,
  PullRequestResolveUrlResult,
  PullRequestSummary,
  RegisteredRepo,
  ReviewCommentDraft,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingPatchRequest,
  ReviewFindingState,
  ReviewRecord,
} from "@zcode/shared";

export type {
  CommentAnchor,
  CrConfig,
  CrConfigEntry,
  CrConfigScope,
  GitCommentFix,
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestFileSnapshot,
  PullRequestRef,
  PullRequestRepoIdentity,
  PullRequestResolveUrlResult,
  PullRequestSummary,
  RegisteredRepo,
  ReviewCommentDraft,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingPatchRequest,
  ReviewFindingState,
  ReviewRecord,
};

export {
  parseReviewUrl,
  parseRemoteReviewRepoKey,
  pullRequestRepoKey,
  pullRequestRefKey,
} from "@zcode/shared";
export type { ReviewLinkTarget, ReviewPlatform } from "@zcode/shared";
export { IPullRequestService, IReviewHistoryService, IReviewScopeService } from "@zcode/services";
export {
  REVIEW_SYSTEM_PROMPT,
  buildExternalReviewSessionInput,
  buildReviewSessionInput,
  externalReviewRepoKey,
} from "@zcode/services";
export type { ReviewScope, ReviewSource, ReviewTarget } from "@zcode/shared";
