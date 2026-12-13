import { useEffect, useState } from "react";
import type { AgentBotBackendOption } from "@zcode/shared";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

/** 后端选项（受控注册表里的 ACP 与内置后端）及其模型、思考程度候选；读取失败时按无选项处理。 */
export function useAgentBotBackendOptions(): AgentBotBackendOption[] {
  const { agentBotRegistryService } = useServices();
  const [options, setOptions] = useState<AgentBotBackendOption[]>([]);
  useEffect(() => {
    let cancelled = false;
    agentBotRegistryService
      .listBackendOptions()
      .then((result) => {
        if (!cancelled) setOptions(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[agent-bot] 读取后端选项失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [agentBotRegistryService]);
  return options;
}
