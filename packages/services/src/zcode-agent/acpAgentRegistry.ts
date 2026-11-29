// ACP agent 受控注册表（docs/acp-agent-backend.md §13.1/§14）：id → 启动命令的唯一 Host 侧映射。
// command 只存在于 Host；renderer 只选 id（shared ACP_AGENT_CATALOG + 用户注册条目），防命令注入。
// 未命中 id 一律拒绝，不接受任意可执行路径。用户注册条目持久化在 ~/.zcode/v2/acp-agents.json，
// 读写归本模块（BotsRepo 同模式：原子写 + 文件锁）；CLI 与 renderer 不直接读写该文件。
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ACP_AGENT_CATALOG,
  acpAgentsFileSchema,
  acpCustomAgentSchema,
  acpCustomAgentSaveInputSchema,
  type AcpCommitMessageConfig,
  type AcpCustomAgent,
  type AcpCustomAgentSaveInput,
  type AcpDefaultAgentSelection,
} from "@zcode/shared";
import { atomicWritePrivateTextFile, withFileLock } from "@zcode/shared/node";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getAppConfigDir } from "../paths.js";
import {
  getAcpRegistry,
  localCommandExists,
  registryAgentForPreset,
  registryNpxLaunch,
} from "./acpRegistry.js";

const logger = createServiceLogger("acp-agent-registry");

export interface AcpAgentBackendConfig {
  kind: "acp";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  displayName: string;
  /** 注册表 id（docs/acp-agent-backend.md §16.2）：CLI 持久化并投影供会话态模型探测。 */
  id?: string;
}

const ACP_AGENT_LAUNCH: Record<
  string,
  { command: string; args?: string[]; requiredCommands?: readonly string[] }
> = {
  "claude-code": { command: "claude-code-acp" },
  gemini: { command: "gemini", args: ["--experimental-acp"] },
  opencode: { command: "opencode", args: ["acp"] },
  // Windows npm 全局 shim 为 .cmd，adapter 对其经 shell 启动；其余平台裸命令。
  kimi: { command: process.platform === "win32" ? "kimi.cmd" : "kimi", args: ["acp"] },
  codex: { command: process.platform === "win32" ? "codex-acp.cmd" : "codex-acp" },
  pi: {
    command: process.platform === "win32" ? "pi-acp.cmd" : "pi-acp",
    requiredCommands: [process.platform === "win32" ? "pi.cmd" : "pi"],
  },
};

const ACP_AGENTS_FILE = "acp-agents.json";

function agentsFilePath(): string {
  return join(getAppConfigDir(), ACP_AGENTS_FILE);
}

function isBuiltinAcpAgentId(id: string): boolean {
  return id in ACP_AGENT_LAUNCH || ACP_AGENT_CATALOG.some((entry) => entry.id === id);
}

async function readAgentsUnlocked(path: string): Promise<AcpCustomAgent[]> {
  const parsed = await readFileUnlocked(path);
  return parsed.agents;
}

async function readFileUnlocked(path: string): Promise<{
  agents: AcpCustomAgent[];
  disabledAgentIds: string[];
  defaultAgent?: AcpDefaultAgentSelection;
  commitMessageConfig?: AcpCommitMessageConfig;
}> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { agents: [], disabledAgentIds: [] };
    throw error;
  }
  const parsed = acpAgentsFileSchema.safeParse(raw);
  if (!parsed.success) {
    // 损坏按空列表处理（§14.2）：不阻断内置项；后续保存会以合法内容整体替换。
    logger.warn(undefined, "ACP agent 注册文件损坏，按空列表处理", {
      errorMessage: parsed.error.message,
    });
    return { agents: [], disabledAgentIds: [] };
  }
  return {
    agents: parsed.data.agents,
    disabledAgentIds: parsed.data.disabledAgentIds ?? [],
    defaultAgent: parsed.data.defaultAgent,
    commitMessageConfig: parsed.data.commitMessageConfig,
  };
}

interface AgentsFilePatch {
  agents: AcpCustomAgent[];
  disabledAgentIds: string[];
  defaultAgent?: AcpDefaultAgentSelection;
  commitMessageConfig?: AcpCommitMessageConfig;
}

async function writeAgentsUnlocked(path: string, patch: AgentsFilePatch): Promise<void> {
  const file = acpAgentsFileSchema.parse({
    version: 1,
    agents: patch.agents,
    ...(patch.disabledAgentIds.length > 0 ? { disabledAgentIds: patch.disabledAgentIds } : {}),
    ...(patch.defaultAgent ? { defaultAgent: patch.defaultAgent } : {}),
    ...(patch.commitMessageConfig ? { commitMessageConfig: patch.commitMessageConfig } : {}),
  });
  await atomicWritePrivateTextFile(path, `${JSON.stringify(file, null, 2)}\n`);
}

export async function listCustomAcpAgents(): Promise<AcpCustomAgent[]> {
  const path = agentsFilePath();
  return withFileLock(path, () => readAgentsUnlocked(path));
}

/** 停用名单（§21）：内置与自定义共用；缺席 = 全启用。 */
export async function listDisabledAcpAgentIds(): Promise<string[]> {
  const path = agentsFilePath();
  return withFileLock(path, async () => (await readFileUnlocked(path)).disabledAgentIds);
}

/**
 * 是否存在可用 ACP 会话后端（§15.6 门禁）：内置目录未全部停用，或有未停用的自定义注册。
 * provider/model 未就绪时 runtime 启动豁免的事实来源；停用名单是唯一开关。
 */
export async function hasEnabledAcpBackend(): Promise<boolean> {
  const disabled = new Set(await listDisabledAcpAgentIds());
  if (ACP_AGENT_CATALOG.some((entry) => !disabled.has(entry.id))) return true;
  const agents = await listCustomAcpAgents();
  return agents.some((entry) => !disabled.has(entry.id));
}

/** 启停开关（§21）：只改停用名单，不动注册条目；已创建会话不受影响。 */
export async function setAcpAgentEnabled(id: string, enabled: boolean): Promise<void> {
  const path = agentsFilePath();
  await withFileLock(path, async () => {
    const { agents, disabledAgentIds, defaultAgent, commitMessageConfig } =
      await readFileUnlocked(path);
    const next = enabled
      ? disabledAgentIds.filter((candidate) => candidate !== id)
      : [...new Set([...disabledAgentIds, id])];
    await writeAgentsUnlocked(path, {
      agents,
      disabledAgentIds: next,
      defaultAgent,
      commitMessageConfig,
    });
  });
}

/** 默认智能体（§24）：null = 清除默认，新会话回到 ZCode 原生。 */
export async function getDefaultAcpAgent(): Promise<AcpDefaultAgentSelection | null> {
  const path = agentsFilePath();
  return withFileLock(path, async () => (await readFileUnlocked(path)).defaultAgent ?? null);
}

export async function setDefaultAcpAgent(agent: AcpDefaultAgentSelection | null): Promise<void> {
  const path = agentsFilePath();
  await withFileLock(path, async () => {
    const { agents, disabledAgentIds, commitMessageConfig } = await readFileUnlocked(path);
    // ACP 分支设置前校验后端候选存在（fail-fast）：内置目录或已注册条目；停用项允许设置，
    // 预选时校验可用性回落原生，重新启用即恢复默认。modelId/thoughtLevel 由创建期校验；
    // native 分支的 modelSelection 可用性同样由创建期校验，读取端不设词表。
    if (
      agent?.kind === "acp" &&
      !isBuiltinAcpAgentId(agent.agentBackendId) &&
      !agents.some((entry) => entry.id === agent.agentBackendId)
    ) {
      throw new Error(`未知的 ACP agent「${agent.agentBackendId}」，无法设为默认。`);
    }
    await writeAgentsUnlocked(path, {
      agents,
      disabledAgentIds,
      defaultAgent: agent ?? undefined,
      commitMessageConfig,
    });
  });
}

/** 提交消息生成配置（docs/git/commit-message-generation-config.md）：null = 清除，回到现状行为。 */
export async function getCommitMessageConfig(): Promise<AcpCommitMessageConfig | null> {
  const path = agentsFilePath();
  return withFileLock(path, async () => (await readFileUnlocked(path)).commitMessageConfig ?? null);
}

export async function setCommitMessageConfig(config: AcpCommitMessageConfig | null): Promise<void> {
  const path = agentsFilePath();
  await withFileLock(path, async () => {
    const { agents, disabledAgentIds, defaultAgent } = await readFileUnlocked(path);
    // ACP 分支设置前校验后端候选存在（与 §24 同一 fail-fast 口径）；停用项允许设置，
    // 生成时报可读错误。modelId/thoughtLevel 由生成期校验，读取端不设词表。
    const acpSelection = config?.selection?.kind === "acp" ? config.selection : null;
    if (
      acpSelection &&
      !isBuiltinAcpAgentId(acpSelection.agentBackendId) &&
      !agents.some((entry) => entry.id === acpSelection.agentBackendId)
    ) {
      throw new Error(`未知的 ACP agent「${acpSelection.agentBackendId}」。`);
    }
    await writeAgentsUnlocked(path, {
      agents,
      disabledAgentIds,
      defaultAgent,
      commitMessageConfig: config ?? undefined,
    });
  });
}

export async function saveCustomAcpAgent(input: AcpCustomAgentSaveInput): Promise<AcpCustomAgent> {
  const parsedInput = acpCustomAgentSaveInputSchema.parse(input);
  const path = agentsFilePath();
  // 锁覆盖完整读改写，避免并发保存互相覆盖条目。
  return withFileLock(path, async () => {
    const { agents, disabledAgentIds, defaultAgent, commitMessageConfig } =
      await readFileUnlocked(path);
    const id = parsedInput.id ?? `custom:${randomUUID()}`;
    if (isBuiltinAcpAgentId(id)) {
      throw new Error(`「${id}」是内置 ACP agent id，不可占用。`);
    }
    const entry = acpCustomAgentSchema.parse({ ...parsedInput, id });
    const index = agents.findIndex((agent) => agent.id === id);
    if (parsedInput.id !== undefined && index === -1) {
      throw new Error(`未知的 ACP agent「${id}」。`);
    }
    if (index === -1) agents.push(entry);
    else agents[index] = entry;
    await writeAgentsUnlocked(path, {
      agents,
      disabledAgentIds,
      defaultAgent,
      commitMessageConfig,
    });
    return entry;
  });
}

export async function deleteCustomAcpAgent(id: string): Promise<void> {
  if (isBuiltinAcpAgentId(id)) {
    throw new Error(`「${id}」是内置 ACP agent，不可删除。`);
  }
  const path = agentsFilePath();
  await withFileLock(path, async () => {
    const { agents, disabledAgentIds, defaultAgent, commitMessageConfig } =
      await readFileUnlocked(path);
    const next = agents.filter((agent) => agent.id !== id);
    const nextDisabled = disabledAgentIds.filter((candidate) => candidate !== id);
    // 删除默认智能体时联动清除，避免悬挂引用。
    const nextDefault =
      defaultAgent?.kind === "acp" && defaultAgent.agentBackendId === id ? undefined : defaultAgent;
    // 删除的 agent 被提交消息生成配置引用时同样联动清除，避免悬挂引用。
    const nextCommitConfig =
      commitMessageConfig?.selection?.kind === "acp" &&
      commitMessageConfig.selection.agentBackendId === id
        ? undefined
        : commitMessageConfig;
    // 未知 id 幂等成功，不产生写盘。
    if (
      next.length !== agents.length ||
      nextDisabled.length !== disabledAgentIds.length ||
      nextDefault !== defaultAgent ||
      nextCommitConfig !== commitMessageConfig
    ) {
      await writeAgentsUnlocked(path, {
        agents: next,
        disabledAgentIds: nextDisabled,
        defaultAgent: nextDefault,
        commitMessageConfig: nextCommitConfig,
      });
    }
  });
}

export async function resolveAcpAgentBackend(
  id: string,
): Promise<AcpAgentBackendConfig | undefined> {
  const launch = ACP_AGENT_LAUNCH[id];
  if (launch) {
    const entry = ACP_AGENT_CATALOG.find((candidate) => candidate.id === id);
    if (!entry) return undefined;
    // 本地命令缺失时按官方 registry 的 npx 分发启动（§20，OpenIdea/Zed 同源）；
    // Claude 适配器本机未安装即走此路径，不再静默 ENOENT。
    const missingCommand =
      !localCommandExists(launch.command) ||
      launch.requiredCommands?.some((command) => !localCommandExists(command));
    if (missingCommand) {
      const registry = await getAcpRegistry();
      const registryAgent = registryAgentForPreset(registry, id);
      // Pi 适配器依赖独立发布的 pi 本体；registry 分发必须同时提供两者，避免只下载适配器后 ENOENT。
      const npx = registryAgent
        ? registryNpxLaunch(
            registryAgent,
            id === "pi"
              ? {
                  executable: "pi-acp",
                  additionalPackages: ["@earendil-works/pi-coding-agent@latest"],
                }
              : undefined,
          )
        : undefined;
      if (npx) {
        return {
          kind: "acp",
          command: npx.command,
          args: npx.args,
          displayName: entry.displayName,
          id,
        };
      }
      return undefined;
    }
    return {
      kind: "acp",
      command: launch.command,
      ...(launch.args ? { args: launch.args } : {}),
      displayName: entry.displayName,
      // 注册表 id 随配置下发（docs/acp-agent-backend.md §16.2）：CLI 持久化并投影，
      // 会话态模型探测据此定位后端。
      id,
    };
  }
  const custom = (await listCustomAcpAgents()).find((agent) => agent.id === id);
  if (!custom) return undefined;
  return {
    kind: "acp",
    command: custom.command,
    ...(custom.args ? { args: custom.args } : {}),
    ...(custom.env ? { env: custom.env } : {}),
    displayName: custom.displayName,
    id: custom.id,
  };
}
