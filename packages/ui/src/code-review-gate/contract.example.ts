/**
 * 消费示例（contract.example.ts）：三处 CR 独占入口共用同一门控判定。
 * 实际接线见 App.tsx（handleOpenReview 条件传递）、app-shell/WorkspaceShellLayout.tsx
 * （review 主视图分支 + 重置 effect）、GitActionMenu.tsx（controller → 评审组渲染）。
 */
import { useCodeReviewPluginGate } from "./index.js";

/**
 * 前置：workspacePath 非空；pluginManagementService 缺席（旧 Host）按可见处理。
 * 后置：返回值随插件启停广播实时变化；不改 store、不发命令。
 * 幂等：多入口重复挂载由 store 的 workspaceKey 去重兜底。
 */
export function useExampleGateUsage(params: {
  workspacePath: string;
  workspaceIdentity?: string;
}): boolean {
  return useCodeReviewPluginGate(params);
}
