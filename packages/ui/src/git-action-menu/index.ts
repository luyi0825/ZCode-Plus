/**
 * git-action-menu 公开入口（docs/git/code-review-menu-design.md §4）。
 * Git 顶部操作胶囊的展示决策、会话文件过滤、评审对象选择与发起编排。
 * 模块外一律从这里引用；模块内文件不直接对外。
 */
export {
  canPushGitBranch,
  canRenderGitActionMenu,
  canUseGitActionMenu,
  resolveGitActionMenuPrimaryAction,
  resolveLocalProjectForWorkspace,
} from "./display.js";
export {
  filterCommitPreviewFilesByCurrentSession,
  getCurrentSessionFilePaths,
} from "./currentSessionFileScope.js";
export { ReviewTargetDialog } from "./ReviewTargetDialog.js";
export {
  CreateMergeRequestDialog,
  type CreateMergeRequestParams,
} from "./CreateMergeRequestDialog.js";
// CR 发起配置的候选事实源与配置行展示件（review-center 发起 / 批量弹窗复用同一份，§3.2）。
export {
  ConfigRow,
  selectClass,
  useReviewRunOptions,
  type ReviewRunOption,
} from "./crRunOptions.js";
export {
  useReviewSessionLauncher,
  type ReviewLaunchRequest,
  type ReviewLaunchResult,
  type ExternalReviewLaunchRequest,
} from "./useReviewSessionLauncher.js";
export type { ReviewTargetSelection, ReviewTargetScopeKind } from "./contract.js";
