/**
 * review 对外契约：评审作用域解析（docs/git/code-review-menu-design.md §6.3、§5.2）。
 * 纯编排：仓库归属/种类探测复用既有 IGitService 方法，diff 复用 getDiffText；
 * 项目 roots 经 ProjectRootsPort 窄端口注入，不直接依赖 project-storage 实现。
 * ReviewPlan / ReviewScope 等数据形状见 @zcode/shared。
 */
export { IReviewScopeService } from "./reviewScope.js";
export type {
  ReviewScopeServiceDeps,
  ProjectRootsPort,
  ReviewScopeResolveParams,
  ReviewScopePreview,
  ReviewScopePreviewParams,
} from "./reviewScope.js";
export { createReviewScopeService } from "./reviewScope.js";
export { IReviewHistoryService } from "./reviewHistoryDescriptor.js";
export { createReviewHistoryService } from "./reviewHistory.js";
