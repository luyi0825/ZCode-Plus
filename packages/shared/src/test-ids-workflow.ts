// 动态工作流（dynamic workflow）相关的测试 id。
// test-ids.ts 已顶到 oxlint max-lines 上限（400 行），工作流这一族整段拆出；
// 仍从 @zcode/shared 桶文件导出，消费方 import 路径不变。

// 已保存工作流的 GUI 中枢。
export const TID_AUTOMATIONS_PAGE_TAB = "automations-page-tab";
export const TID_WORKFLOWS_LIST = "workflows-list";
export const TID_WORKFLOWS_EMPTY = "workflows-empty";
export const TID_WORKFLOWS_REFRESH = "workflows-refresh";
export const TID_WORKFLOWS_CREATE_VIA_CHAT = "workflows-create-via-chat";
export const TID_WORKFLOW_PROJECT_GROUP = "workflow-project-group";
export const TID_WORKFLOW_GLOBAL_GROUP = "workflow-global-group";
export const TID_WORKFLOW_CARD = "workflow-card";
export const TID_WORKFLOW_CARD_RUN = "workflow-card-run";
export const TID_WORKFLOW_CARD_MENU = "workflow-card-menu";
export const TID_WORKFLOW_ACTION_DELETE = "workflow-action-delete";
export const TID_WORKFLOW_LAUNCH_DIALOG = "workflow-launch-dialog";
// 实参窗里唯一会滚动的那一段（「运行于」+ 实参字段）；头部与底部（说明、错误区、按钮）在它之外。
export const TID_WORKFLOW_LAUNCH_FIELDS = "workflow-launch-fields";
export const TID_WORKFLOW_LAUNCH_ARG = "workflow-launch-arg";
export const TID_WORKFLOW_LAUNCH_TARGET = "workflow-launch-target";
export const TID_WORKFLOW_LAUNCH_SUBMIT = "workflow-launch-submit";
// 直接启动：实参窗行内错误区。会话顶部长出的是普通的轮尾 run 卡。
export const TID_WORKFLOW_LAUNCH_ERROR = "workflow-launch-error";
// 轮尾 run 卡；后缀 = `${turnKey}-${toolCallId}`。
export const TID_CHAT_WORKFLOW_RUN_DIGEST = "workflow-run-digest";
export const TID_WORKFLOW_ACTION_MOVE = "workflow-action-move";
export const TID_WORKFLOW_MOVE_DIALOG = "workflow-move-dialog";
export const TID_WORKFLOW_MOVE_DIALOG_TARGET = "workflow-move-dialog-target";
export const TID_WORKFLOW_MOVE_DIALOG_SUBMIT = "workflow-move-dialog-submit";
export const TID_WORKFLOW_DETAIL = "workflow-detail";
export const TID_WORKFLOW_DETAIL_RUN = "workflow-detail-run";
export const TID_WORKFLOW_DETAIL_MENU = "workflow-detail-menu";
// 详情页标题旁的归属小标：项目名或「全局」。面包屑不带项目一级，归属只在这里说。
export const TID_WORKFLOW_DETAIL_PROJECT = "workflow-detail-project";
export const TID_WORKFLOW_DETAIL_TAB = "workflow-detail-tab";
export const TID_WORKFLOW_DETAIL_DESCRIPTION = "workflow-detail-description";
export const TID_WORKFLOW_DETAIL_WHEN_TO_USE = "workflow-detail-when-to-use";
export const TID_WORKFLOW_DETAIL_SCRIPT = "workflow-detail-script";
export const TID_WORKFLOW_META_SAVE = "workflow-meta-save";
export const TID_WORKFLOW_META_DISCARD = "workflow-meta-discard";
export const TID_WORKFLOW_RUN_ROW = "workflow-run-row";

// 用户面产物的四个表面。
//
// ⚠ 术语：这里的 artifact 是脚本经 `artifact.*` **发布给用户看**的产出（文件 / markdown /
// 看板），不是引擎内部 `RunSettlement.artifact` 那个「脚本顶层返回值」的同名词。
//
// 只有**入口级**的四样进这里（区、卡、tab 根、chip）：它们是桌面 e2e 的落脚点，两处各写一遍
// 字面量迟早漂移。区内部的版本步进器、正文各 kind、头部动作仍是组件内的字面量，与 run 详情页
// 其余分区（`workflow-run-questions` 等）保持同一习惯。
export const TID_WORKFLOW_ARTIFACTS_SECTION = "workflow-run-artifacts";
export const TID_WORKFLOW_ARTIFACTS_TOGGLE = "workflow-run-artifacts-toggle";
export const TID_WORKFLOW_ARTIFACT_CARD = "workflow-run-artifact-card";
/** `workflow-artifact` 侧板 tab 的根节点。 */
export const TID_WORKFLOW_ARTIFACT_PANE = "workflow-artifact-pane";
/** 中枢（运行历史行 / 详情页「最近产物」）上的 chip。 */
export const TID_WORKFLOW_ARTIFACT_CHIP = "workflow-run-artifact-chip";
/** 会话里终态通知行折叠头部上的 chip——与中枢那枚**刻意不同 id**：两处的载荷来源不同，
 *  e2e 要能分别指到「通知行上出现了 chips」和「中枢历史行上出现了 chips」。 */
export const TID_CHAT_WORKFLOW_ARTIFACT_CHIP =
  "workflow-notification-artifact-chip";

// 声明式工作流编辑器（docs/declarative-workflows.md「GUI」）。步骤级 id 的动态后缀 = 步骤 key。
export const TID_WORKFLOWS_CREATE = "workflows-create";
export const TID_WORKFLOW_EDITOR = "workflow-editor";
export const TID_WORKFLOW_EDITOR_NAME = "workflow-editor-name";
export const TID_WORKFLOW_EDITOR_DESCRIPTION = "workflow-editor-description";
export const TID_WORKFLOW_EDITOR_SCOPE = "workflow-editor-scope";
export const TID_WORKFLOW_EDITOR_PROJECT = "workflow-editor-project";
export const TID_WORKFLOW_EDITOR_STEP = "workflow-editor-step";
/** 折叠态的步骤摘要行（点击展开/收起该步表单）。 */
export const TID_WORKFLOW_EDITOR_STEP_SUMMARY = "workflow-editor-step-summary";
export const TID_WORKFLOW_EDITOR_STEP_NAME = "workflow-editor-step-name";
export const TID_WORKFLOW_EDITOR_STEP_THOUGHT = "workflow-editor-step-thought";
export const TID_WORKFLOW_EDITOR_STEP_EXECUTION =
  "workflow-editor-step-execution";
export const TID_WORKFLOW_EDITOR_STEP_ACP = "workflow-editor-step-acp";
export const TID_WORKFLOW_EDITOR_STEP_ACP_MODEL =
  "workflow-editor-step-acp-model";
export const TID_WORKFLOW_EDITOR_STEP_PARALLEL =
  "workflow-editor-step-parallel";
export const TID_WORKFLOW_EDITOR_STEP_PROMPT = "workflow-editor-step-prompt";
export const TID_WORKFLOW_EDITOR_STEP_SKILLS = "workflow-editor-step-skills";
export const TID_WORKFLOW_EDITOR_STEP_MODEL = "workflow-editor-step-model";
export const TID_WORKFLOW_EDITOR_STEP_UP = "workflow-editor-step-up";
export const TID_WORKFLOW_EDITOR_STEP_DOWN = "workflow-editor-step-down";
export const TID_WORKFLOW_EDITOR_STEP_REMOVE = "workflow-editor-step-remove";
export const TID_WORKFLOW_EDITOR_ADD_STEP = "workflow-editor-add-step";
export const TID_WORKFLOW_EDITOR_SAVE = "workflow-editor-save";
export const TID_WORKFLOW_EDITOR_ERROR = "workflow-editor-error";
/** 右侧 YAML 实时预览面板（只读，随表单同步）。 */
export const TID_WORKFLOW_EDITOR_YAML = "workflow-editor-yaml";

// 「工作流plus」独立菜单（docs/declarative-workflows.md「独立菜单」）：只列声明式档，
// 与原「工作流」中枢隔离。卡片级 id 的动态后缀 = 工作流名。
export const TID_WORKFLOW_PLUS = "workflow-plus";
export const TID_WORKFLOW_PLUS_GROUP = "workflow-plus-group";
export const TID_WORKFLOW_PLUS_CARD = "workflow-plus-card";
export const TID_WORKFLOW_PLUS_CARD_EDIT = "workflow-plus-card-edit";
export const TID_WORKFLOW_PLUS_CARD_RUN = "workflow-plus-card-run";
export const TID_WORKFLOW_PLUS_CARD_DELETE = "workflow-plus-card-delete";
export const TID_WORKFLOW_PLUS_CARD_PROGRESS = "workflow-plus-card-progress";
/** 卡片的「预览」按钮与它打开的步骤预览弹窗。 */
export const TID_WORKFLOW_PLUS_CARD_PREVIEW = "workflow-plus-card-preview";
export const TID_WORKFLOW_PLUS_CARD_PREVIEW_DIALOG =
  "workflow-plus-card-preview-dialog";
/** 预览弹窗里的纵向步骤流程（并行组内上下堆叠）；摘要缺席（老 CLI）不渲染。 */
export const TID_WORKFLOW_PLUS_CARD_STEPS = "workflow-plus-card-steps";
export const TID_WORKFLOW_PLUS_EMPTY = "workflow-plus-empty";

// 动态工作流模式设置行与中枢跳转（docs/dynamic-workflow/launch.md「The user's choice」）。
export const TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_TRIGGER =
  "settings-dynamic-workflow-mode-trigger";
/** 动态后缀为模式（disabled / onDemand / alwaysOn）。 */
export const TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM =
  "settings-dynamic-workflow-mode-item";
export const TID_WORKFLOWS_OPEN_SETTINGS = "workflows-open-settings";
