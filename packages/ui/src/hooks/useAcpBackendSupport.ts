// ACP 会话后端选择入口的可见性（docs/acp-agent-backend.md §13.3）：
// 仅当目标 CLI 在 runtime/capabilities 声明 agentBackendAcp 时开放；
// 查询失败按不支持处理，不阻断对话（同 useWorktreeSupport 模式）。
import { useEffect, useState } from "react";
import { useZCodeAgentService } from "@/hooks/useZCodeAgentService.js";
import { logger } from "@/logger.js";

export function useAcpBackendSupport(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  enabled: boolean,
): boolean {
  const agentService = useZCodeAgentService(workspacePath, null, workspaceIdentity);
  const [state, setState] = useState<{ path: string; supported: boolean } | null>(null);
  useEffect(() => {
    if (!enabled || !agentService?.supportsAgentBackendAcp) return;
    let disposed = false;
    void agentService
      .supportsAgentBackendAcp({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      })
      .then(
        (supported) => {
          if (!disposed) setState({ path: workspacePath, supported });
        },
        (error: unknown) => {
          logger.warn("[acp] 读取 ACP 后端能力失败", { error });
          if (!disposed) setState({ path: workspacePath, supported: false });
        },
      );
    return () => {
      disposed = true;
    };
  }, [agentService, enabled, workspacePath, workspaceIdentity]);
  return enabled && state?.path === workspacePath ? state.supported : false;
}
