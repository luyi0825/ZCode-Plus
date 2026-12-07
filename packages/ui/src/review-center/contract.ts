/**
 * review-center 对外契约：审查中心（docs/git/code-review-menu-design.md §3、§8）。
 * 页面只消费这里的类型与服务面；服务实现与 shared 数据形状都经本层收口。
 */
import type {
  CommentAnchor,
  CommentAutoFixSwitch,
  CommentAutoFixSwitchSetRequest,
  CrConfig,
  CrConfigEntry,
  CrConfigScope,
  GitCommentFix,
  GitRepositorySummary,
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestFileSnapshot,
  PullRequestRef,
  PullRequestRepoIdentity,
  PullRequestResolveUrlResult,
  PullRequestSummary,
  RegisteredRepo,
  RepoGroupsStore,
  ReviewAutoFixState,
  ReviewCommentDraft,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingPatchRequest,
  ReviewFindingState,
  ReviewRecord,
} from "@zcode/shared";

export type {
  CommentAnchor,
  CommentAutoFixSwitch,
  CommentAutoFixSwitchSetRequest,
  CrConfig,
  CrConfigEntry,
  CrConfigScope,
  GitCommentFix,
  GitRepositorySummary,
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestFileSnapshot,
  PullRequestRef,
  PullRequestRepoIdentity,
  PullRequestResolveUrlResult,
  PullRequestSummary,
  RegisteredRepo,
  RepoGroupsStore,
  ReviewAutoFixState,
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
  // diff 行级评论落位校验（§6.1 / §6.6）：发布前判断选中行能否锚定。
  isLineAnchorable,
  parseAnchorableLines,
} from "@zcode/services";
export type { ReviewScope, ReviewSource, ReviewTarget } from "@zcode/shared";
