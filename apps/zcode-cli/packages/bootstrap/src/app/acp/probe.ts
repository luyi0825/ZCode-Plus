// ACP agent 模型探测（docs/acp-agent-backend.md §15.2）：workspace 级、不建 ZCode 会话。
// ACP 无独立 list-models 方法，模型清单只能经 newSession 响应获得：
// spawn → initialize → newSession → 读 models → close（终止子进程）。整体 30s 超时。
// command/args/env 由 Host 从受控注册表解析后经协议注入，renderer 不传可执行路径。
import { createAcpClient, normalizeAcpConfigOptions, type AcpConnection } from "@zcode/adapters/acp";
import { ACP_REASONING_EFFORT_FLAGS } from "@zcode/shared";

export interface AcpProbeModelsParams {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd: string;
}

export interface AcpProbeModelsResult {
  models: Array<{ modelId: string; name: string; description?: string }>;
  currentModelId: string | null;
  modes?: { id: string; name: string }[];
  configOptions?: import("@zcode/adapters/acp").AcpConfigOption[];
  effortLevels?: readonly string[];
  agentName?: string | null;
  agentVersion?: string | null;
}

// npx 分发首启需下载包（§20），30s 不够；探测为用户触发操作，放宽到 90s。
const PROBE_TIMEOUT_MS = 90_000;

async function readModels(connection: AcpConnection, cwd: string): Promise<AcpProbeModelsResult> {
  await connection.initialize();
  const session = await connection.newSession({ cwd, mcpServers: [] });
  const configOptions = normalizeAcpConfigOptions(session.configOptions);
  const modeOption = configOptions.find(
    (option) => option.category === "mode" && option.type === "select",
  );
  const extra = {
    modes:
      session.modes?.availableModes?.map((mode) => ({ id: mode.id, name: mode.name ?? mode.id })) ??
      modeOption?.options?.map((option) => ({ id: option.value, name: option.name })) ??
      [],
    configOptions,
    agentName: connection.agentInfo?.name ?? null,
    agentVersion: connection.agentInfo?.version ?? null,
    ...(ACP_REASONING_EFFORT_FLAGS[connection.agentInfo?.name ?? ""]
      ? { effortLevels: ACP_REASONING_EFFORT_FLAGS[connection.agentInfo!.name]!.levels }
      : {}),
  };
  const state = session.models;
  if (state && state.availableModels.length > 0) {
    return {
      models: state.availableModels.map((model) => ({
        modelId: model.modelId,
        name: model.name,
        ...(model.description ? { description: model.description } : {}),
      })),
      currentModelId: state.currentModelId ?? null,
      ...extra,
    };
  }
  // Kimi 等 agent 的模型清单只在 configOptions(model)（§18.1）：同规则回退。
  const modelOption = configOptions.find(
    (option) => option.category === "model" && option.type === "select",
  );
  return {
    models: (modelOption?.options ?? []).map((option) => ({
      modelId: option.value,
      name: option.name,
      ...(option.description ? { description: option.description } : {}),
    })),
    currentModelId: typeof modelOption?.currentValue === "string" ? modelOption.currentValue : null,
    ...extra,
  };
}

export interface AcpProbeAgentInfoResult {
  agentName: string | null;
  agentVersion: string | null;
}

/** 轻量探针（§20）：只 initialize 读 agentInfo，不建会话；设置页版本显示用。 */
export async function probeAcpAgentInfo(
  params: AcpProbeModelsParams,
): Promise<AcpProbeAgentInfoResult> {
  const connection = createAcpClient(
    {
      command: params.command,
      ...(params.args ? { args: params.args } : {}),
      ...(params.env ? { env: params.env } : {}),
      cwd: params.cwd,
    },
    {
      onEvent: () => {},
      onRequestPermission: async () => ({ outcome: "cancelled" }),
    },
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      (async () => {
        await connection.initialize();
        return {
          agentName: connection.agentInfo?.name ?? null,
          agentVersion: connection.agentInfo?.version ?? null,
        };
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`ACP agent 信息探测超时（${PROBE_TIMEOUT_MS / 1000}s）。`)),
          PROBE_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    throw new Error(
      `ACP agent 信息探测失败（${params.command}）：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (timer) clearTimeout(timer);
    await connection.close();
  }
}

export async function probeAcpAgentModels(
  params: AcpProbeModelsParams,
): Promise<AcpProbeModelsResult> {
  const connection = createAcpClient(
    {
      command: params.command,
      ...(params.args ? { args: params.args } : {}),
      ...(params.env ? { env: params.env } : {}),
      cwd: params.cwd,
    },
    {
      // 探测不驱动 turn：事件丢弃，权限一律 cancelled（newSession 阶段正常不会触发）。
      onEvent: () => {},
      onRequestPermission: async () => ({ outcome: "cancelled" }),
    },
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      readModels(connection, params.cwd),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`ACP 模型探测超时（${PROBE_TIMEOUT_MS / 1000}s），请确认 agent 命令可用。`),
            ),
          PROBE_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    throw new Error(
      `ACP 模型探测失败（${params.command}）：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (timer) clearTimeout(timer);
    await connection.close();
  }
}
