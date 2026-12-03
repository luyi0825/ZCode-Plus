import { useCallback, useEffect, useMemo, useState } from "react";
import { ACP_AGENT_CATALOG, type AcpCustomAgent } from "@zcode/shared";
import type { IZCodeAgentService } from "@zcode/services";

export interface WorkflowAcpChoice {
  id: string;
  label: string;
}

/** 工作流步骤的 ACP 候选与设置页、新建会话共用同一份 Host 注册表事实。 */
export function useWorkflowAcpChoices(agentService: IZCodeAgentService) {
  const [customAgents, setCustomAgents] = useState<AcpCustomAgent[]>([]);
  const [disabledIds, setDisabledIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (typeof agentService.listCustomAcpAgents !== "function") return;
    let disposed = false;
    setLoading(true);
    void agentService.listCustomAcpAgents().then(
      (agents) => {
        if (disposed) return;
        setCustomAgents(agents);
        setLoading(false);
      },
      () => {
        if (disposed) return;
        setCustomAgents([]);
        setLoading(false);
      },
    );
    if (typeof agentService.listAcpAgentDisabledIds === "function") {
      void agentService.listAcpAgentDisabledIds().then(
        (ids) => {
          if (!disposed) setDisabledIds(ids);
        },
        () => {
          if (!disposed) setDisabledIds([]);
        },
      );
    }
    return () => {
      disposed = true;
    };
  }, [agentService, retryToken]);

  const retry = useCallback(() => setRetryToken((token) => token + 1), []);
  const all = useMemo<WorkflowAcpChoice[]>(
    () => [
      ...ACP_AGENT_CATALOG.map((agent) => ({ id: agent.id, label: agent.displayName })),
      ...customAgents.map((agent) => ({ id: agent.id, label: agent.displayName })),
    ],
    [customAgents],
  );
  const entries = useMemo(
    () => all.filter((entry) => !disabledIds.includes(entry.id)),
    [all, disabledIds],
  );
  return {
    all,
    entries,
    loading,
    available: typeof agentService.listCustomAcpAgents === "function",
    retry,
  };
}
