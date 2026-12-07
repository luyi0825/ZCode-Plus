// ACP agent 注册表的 CLI 侧只读解析器（docs/acp-agent-backend.md §13.2/§14.2）。
//
// 背景：`agentBackendId` 的解析原点在 Desktop Host 门禁（zcodeAgentService，
// legacy session/create 路径）。v4 `createSession` 命令存在不经 Host 的直连路径
// （web / 独立 Server 直连 CLI、评审会话直发），此前 `agentBackendId` 在 CLI 侧
// 被静默丢弃，会话落成原生——用户显式选择了 ACP 却看不到后端（§13.2 禁止静默回落）。
// 本读取器让 CLI v4 handler 在同一路径上完成同语义解析，只读、与 Host 共享
// 同一份 `~/.zcode/v2/acp-agents.json`（schema 单源 acpAgentsFileSchema；
// 写与删除仍归 Host services acpAgentRegistry，本模块不提供任何写面）。
//
// 与 Host 解析的已知差异（v1 已知边界）：内置预置只按本机直启，不做 registry
// npx 回退（§20 的网络分发仅在 Host 门禁路径生效）；缺失时返回 undefined，
// 由调用方给出可读拒绝。数据根优先级与 services getDataBaseDir 的 env 层对齐：
// 显式 override > ZCODE_DATA_BASE_DIR > homedir（不含 setDataBaseDir 模块态，
// CLI/server 进程不调用它）。
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ACP_AGENT_CATALOG,
  acpAgentLaunchFor,
  acpAgentsFileSchema,
  acpResolvedBackendSchema,
  type AcpResolvedBackend,
} from "../acp-agent-catalog.js";

/** 注册表解析选项；dataRootDir 仅测试与显式装配覆盖，缺省按 env/homedir 解析。 */
export interface AcpAgentRegistryReaderOptions {
  /** 数据根目录（`.zcode/v2` 的父目录）；缺省 `ZCODE_DATA_BASE_DIR` env 或 homedir。 */
  dataRootDir?: string;
  /** 启动映射的平台；缺省 process.platform。 */
  platform?: string;
}

interface AgentsFileSnapshot {
  agents: Array<{
    id: string;
    displayName: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
  }>;
  disabledAgentIds: string[];
}

function dataRootOf(options: AcpAgentRegistryReaderOptions | undefined): string {
  return (
    options?.dataRootDir?.trim() ||
    process.env.ZCODE_DATA_BASE_DIR?.trim() ||
    homedir()
  );
}

function agentsFilePath(options: AcpAgentRegistryReaderOptions | undefined): string {
  return join(dataRootOf(options), ".zcode", "v2", "acp-agents.json");
}

/** 只读快照：文件缺失 / JSON 损坏 / schema 不合都按空注册表处理（写面不在这里）。 */
async function readAgentsSnapshot(
  options: AcpAgentRegistryReaderOptions | undefined,
): Promise<AgentsFileSnapshot> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(agentsFilePath(options), "utf8"));
  } catch (error) {
    // ENOENT = 尚无注册文件；JSON 语法损坏 = 注册内容不可用——两者都不阻断内置预置。
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { agents: [], disabledAgentIds: [] };
    }
    if (error instanceof SyntaxError) {
      return { agents: [], disabledAgentIds: [] };
    }
    throw error;
  }
  const parsed = acpAgentsFileSchema.safeParse(raw);
  if (!parsed.success) {
    // schema 不合（手改坏字段等）同口径：下一次 Host 侧保存会整体替换为合法内容。
    return { agents: [], disabledAgentIds: [] };
  }
  return {
    agents: parsed.data.agents.map((agent) => ({
      id: agent.id,
      displayName: agent.displayName,
      command: agent.command,
      ...(agent.args ? { args: agent.args } : {}),
      ...(agent.env ? { env: agent.env } : {}),
    })),
    disabledAgentIds: parsed.data.disabledAgentIds ?? [],
  };
}

/** 停用名单（§21）：新建会话候选据此拒绝；缺席文件 = 全启用。 */
export async function listDisabledAcpAgentIdsLocal(
  options?: AcpAgentRegistryReaderOptions,
): Promise<string[]> {
  return (await readAgentsSnapshot(options)).disabledAgentIds;
}

/**
 * 注册表 id → 受控启动配置（只读）。内置预置按 `acpAgentLaunchFor` 直启
 * （不做 PATH 探测与 registry npx 回退——spawn 失败由 ACP 会话以可读连接错误呈现）；
 * 自定义条目来自注册表文件。未知 id 返回 undefined，由调用方 fail-closed 拒绝。
 */
export async function resolveAcpAgentBackendLocal(
  id: string,
  options?: AcpAgentRegistryReaderOptions,
): Promise<AcpResolvedBackend | undefined> {
  const platform = options?.platform ?? process.platform;
  const launch = acpAgentLaunchFor(platform)[id];
  if (launch) {
    // 内置 displayName 取目录专名（ACP_AGENT_CATALOG），与 Host 解析同口径。
    const displayName = ACP_AGENT_CATALOG.find((entry) => entry.id === id)?.displayName ?? id;
    return acpResolvedBackendSchema.parse({
      kind: "acp",
      command: launch.command,
      ...(launch.args ? { args: launch.args } : {}),
      displayName,
      id,
    });
  }
  const snapshot = await readAgentsSnapshot(options);
  const custom = snapshot.agents.find((agent) => agent.id === id);
  if (!custom) return undefined;
  return acpResolvedBackendSchema.parse({
    kind: "acp",
    command: custom.command,
    ...(custom.args ? { args: custom.args } : {}),
    ...(custom.env ? { env: custom.env } : {}),
    displayName: custom.displayName,
    id: custom.id,
  });
}
