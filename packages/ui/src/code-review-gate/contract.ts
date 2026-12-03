/**
 * code-review-gate 对外契约：CR 插件门控（docs/plugins/code-review-plugin.md §2）。
 * 调用方要想正确调用就必须知道的一切都写在这里；其余对外不可见。
 */
/** 门控入参：workspace 投影键与 pluginManagementStore 同源（identity trim，空串归一 null）。 */
export interface UseCodeReviewPluginGateParams {
  workspacePath: string;
  workspaceIdentity?: string;
}
