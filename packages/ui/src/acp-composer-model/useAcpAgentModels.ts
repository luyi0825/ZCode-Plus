// ACP 后端模型清单探测缓存（docs/acp-agent-backend.md §15.2）：
// 模型清单只能经 newSession 探测获得，按 (workspaceKey, backendId) 缓存成功结果并去重 in-flight，
// 失败不缓存（重挂载/重试再探），错误态可读回传，不阻断会话创建。
import { useCallback, useEffect, useState } from "react";
import type { ZCodeAcpProbeModelsResult } from "@zcode/shared";
import { useZCodeAgentService } from "@/hooks/useZCodeAgentService.js";
import type { AcpModelService } from "./contract.js";

export type AcpModelInfo = ZCodeAcpProbeModelsResult["models"][number];

interface AcpModelsCacheEntry {
  models: AcpModelInfo[];
  currentModelId: string | null;
  modes: NonNullable<ZCodeAcpProbeModelsResult["modes"]>;
  configOptions: NonNullable<ZCodeAcpProbeModelsResult["configOptions"]>;
  effortLevels: NonNullable<ZCodeAcpProbeModelsResult["effortLevels"]>;
}

const successCache = new Map<string, AcpModelsCacheEntry>();
const inFlight = new Map<string, Promise<AcpModelsCacheEntry>>();

function acpModelsCacheKey(workspaceKey: string, agentBackendId: string): string {
  return JSON.stringify([workspaceKey, agentBackendId]);
}

export interface UseAcpAgentModelsResult {
  models: AcpModelInfo[];
  currentModelId: string | null;
  modes: NonNullable<ZCodeAcpProbeModelsResult["modes"]>;
  configOptions: NonNullable<ZCodeAcpProbeModelsResult["configOptions"]>;
  effortLevels: NonNullable<ZCodeAcpProbeModelsResult["effortLevels"]>;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export function useAcpAgentModels(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  agentBackendId: string | undefined,
  agentServiceOverride?: AcpModelService,
): UseAcpAgentModelsResult {
  const routedAgentService = useZCodeAgentService(workspacePath, null, workspaceIdentity);
  const agentService = agentServiceOverride ?? routedAgentService;
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const key = agentBackendId ? acpModelsCacheKey(workspaceKey, agentBackendId) : null;
  const [retryToken, setRetryToken] = useState(0);
  const [state, setState] = useState<{
    key: string;
    result: AcpModelsCacheEntry | null;
    error: string | null;
    loading: boolean;
  }>({ key: "", result: null, error: null, loading: false });

  useEffect(() => {
    if (!key || !agentBackendId || !agentService.listAcpAgentModels) {
      setState({ key: key ?? "", result: null, error: null, loading: false });
      return;
    }
    const cached = successCache.get(key);
    if (cached) {
      setState({ key, result: cached, error: null, loading: false });
      return;
    }
    let disposed = false;
    setState({ key, result: null, error: null, loading: true });
    let promise = inFlight.get(key);
    if (!promise) {
      promise = agentService
        .listAcpAgentModels({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          agentBackendId,
        })
        .then((result) => {
          const entry: AcpModelsCacheEntry = {
            models: result.models,
            currentModelId: result.currentModelId,
            modes: result.modes ?? [],
            configOptions: result.configOptions ?? [],
            effortLevels: result.effortLevels ?? [],
          };
          successCache.set(key, entry);
          return entry;
        })
        .finally(() => {
          inFlight.delete(key);
        });
      inFlight.set(key, promise);
    }
    promise.then(
      (entry) => {
        if (!disposed) setState({ key, result: entry, error: null, loading: false });
      },
      (error: unknown) => {
        if (!disposed) {
          setState({
            key,
            result: null,
            error: error instanceof Error ? error.message : String(error),
            loading: false,
          });
        }
      },
    );
    return () => {
      disposed = true;
    };
  }, [agentService, agentBackendId, key, workspacePath, workspaceIdentity, retryToken]);

  const retry = useCallback(() => {
    if (key) successCache.delete(key);
    setRetryToken((token) => token + 1);
  }, [key]);

  const active = state.key === key;
  return {
    models: active ? (state.result?.models ?? []) : [],
    currentModelId: active ? (state.result?.currentModelId ?? null) : null,
    modes: active ? (state.result?.modes ?? []) : [],
    configOptions: active ? (state.result?.configOptions ?? []) : [],
    effortLevels: active ? (state.result?.effortLevels ?? []) : [],
    loading: active ? state.loading : Boolean(key),
    error: active ? state.error : null,
    retry,
  };
}
