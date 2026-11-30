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
  REVIEW_SKILL_NAME,
  buildExternalReviewSessionInput,
  buildReviewSessionInput,
  // MR 行数统计（列表/详情展示与评审计划同一口径；GitLab 列表无行数时由 patch 补全）。
  countPatchLines,
  externalReviewRepoKey,
} from "@zcode/services";
export type { ReviewScope, ReviewSource, ReviewTarget } from "@zcode/shared";
