/**
 * CR 插件门控（docs/plugins/code-review-plugin.md §2）。
 *
 * code-review@zcode-plugins-official 的 enabled 状态决定 CR 独占入口
 * （侧栏「审查」按钮、review 主视图、GitActionMenu 评审组）是否渲染。
 * 与 Computer Use 输入框入口（useCuaComposerEntry）同一模式：订阅全局
 * pluginManagementStore，initialize 内部按 workspaceKey 做在途去重 + 缓存复用；
 * 启停的乐观更新 + notifyPluginManagementChange 广播刷新让门控实时生效。
 *
 * 判定口径（fail-open，插件缺席时不因门控引入回归）：
 * - 插件在 plugins/list 中 → enabled 即门控值（停用 / 卸载后停用均隐藏）。
 * - 插件不在列表且出现在 restorableBuiltins（已卸载待恢复）→ 隐藏。
 * - 其余（投影未初始化 / workspace 不匹配 / 读取失败 / 运行时未 seed 本插件）→ 显示：
 *   服务缺失与旧运行时按现状降级（与「旧 Host 不隐藏既有功能」口径一致）。
 */
import { useEffect, useRef } from "react";
import { ZCODE_CODE_REVIEW_OFFICIAL_PLUGIN_ID } from "@zcode/shared";
import type { UseCodeReviewPluginGateParams } from "./contract.js";
import { useServices } from "@/hooks/useServices.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

/** 返回 CR 独占入口是否可见（插件启用 / 未知时为 true）。 */
export function useCodeReviewPluginGate({
  workspacePath,
  workspaceIdentity,
}: UseCodeReviewPluginGateParams): boolean {
  const services = useServices();
  const pluginService = services.pluginManagementService;
  const plugins = usePluginManagementStore((state) => state.plugins);
  const restorableBuiltins = usePluginManagementStore((state) => state.restorableBuiltins);
  const storeWorkspacePath = usePluginManagementStore((state) => state.workspacePath);
  const storeWorkspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const storeError = usePluginManagementStore((state) => state.error);
  const initialize = usePluginManagementStore((state) => state.initialize);

  const stableIdentity = workspaceIdentity?.trim() || null;
  // store 是全局单例且 initialize 已按 workspaceKey 去重；这里仍只触发一次，
  // 避免 App / Shell / GitActionMenu 三个消费方挂载时反复入队同一查询。
  const initializedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pluginService || !workspacePath) {
      return;
    }
    const key = `${workspacePath}\0${stableIdentity ?? ""}`;
    if (initializedKeyRef.current === key) {
      return;
    }
    initializedKeyRef.current = key;
    void initialize({
      workspacePath,
      ...(stableIdentity ? { workspaceIdentity: stableIdentity } : {}),
      pluginService,
    });
  }, [initialize, pluginService, stableIdentity, workspacePath]);

  const plugin = plugins.find((item) => item.id === ZCODE_CODE_REVIEW_OFFICIAL_PLUGIN_ID);
  if (plugin) {
    return plugin.enabled;
  }
  // 插件缺席时只在「当前 workspace 投影已知且读取成功」时下结论，
  // 否则保持显示（未初始化 / 读取失败 / 旧运行时未 seed）。
  const projectionCurrent =
    storeWorkspacePath === workspacePath && storeWorkspaceIdentity === stableIdentity;
  if (!projectionCurrent || storeError) {
    return true;
  }
  return !restorableBuiltins.some(
    (item) => item.id === ZCODE_CODE_REVIEW_OFFICIAL_PLUGIN_ID,
  );
}
