/**
 * git-action-menu 对外契约：Git 顶部操作胶囊的展示决策与评审发起面
 * （docs/git/code-review-menu-design.md §4）。调用方要想正确调用就必须知道的一切
 * 都写在这里；其余对外不可见。
 *
 * 类型源定义在本文件（contract 层）；模块外服务依赖也经本文件收口，
 * 模块内 ui 层不直接 import @zcode/services。
 *
 * TODO(git-action-menu): 一个意图一个方法，不超过 8 个。
 */
import type { CrConfig, ReviewScope } from "@zcode/shared";

/** 主按钮动作：有可提交变更走 commit，否则可推送走 push，两者皆无时主按钮禁用。 */
export type GitActionMenuPrimaryActionId = "commit" | "push";

/** 选择器的作用域入口；v7 起 project 作用域废止（「按项目」视图移除），会话内发起收敛为 repo。 */
export type ReviewTargetScopeKind = "repo";

/** 评审对象选择器的输出：作用域 × 变更来源 × 本次 CR 配置（§3.2）；发起请求形状见 useReviewSessionLauncher。 */
export interface ReviewTargetSelection {
  /** repo 作用域带发起 workspace 的路径（repoRoot 由服务端探测，§6.3 要点 1）。 */
  scope: ReviewScope;
  /** 与 GitDiffTextSourceId 同域；PR 来源等评审计划层支持后再扩展。 */
  sourceId: "unstaged" | "staged" | "branch-comparison";
  /**
   * sourceId = branch-comparison 时用户显式选定的基准分支；缺省由服务端按当前分支 upstream 比
   * （docs/git/code-review-menu-design.md §4「基准可选」）。
   */
  baseRef?: string;
  /**
   * 本次评审生效的 CR 配置（§3.2 配置区：工作流 / 技能 / ACP / 自定义提示词）。
   * 初值 = 仓库「编辑 CR」默认（无则内置默认），弹窗改动只随本次发起生效、不写回配置（§8.3）。
   */
  config: CrConfig;
}

/** 项目 root 形状；项目归属匹配的输入（经 contract 收口，ui 层不直接依赖 services 类型）。 */
export type { ProjectRoot, VirtualProject } from "@zcode/services";

// 评审服务面：类型与纯函数经 contract 层从 @zcode/services 转出。
// 提示词文案单源在插件 SKILL.md；这里只转出事实块组装器，无提示词常量。
export {
  IReviewScopeService,
  IReviewHistoryService,
  IPullRequestService,
  IProjectService,
  REVIEW_SKILL_NAME,
  REVIEW_TOOL_DENYLIST,
  buildReviewSessionInput,
  buildExternalReviewSessionInput,
  externalReviewRepoKey,
} from "@zcode/services";
export type { ReviewTarget, ReviewSource, ReviewScope, ReviewPlan } from "@zcode/shared";
