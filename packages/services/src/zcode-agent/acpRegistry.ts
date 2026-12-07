// ACP 官方 registry（docs/acp-agent-backend.md §20）：OpenIdea/Zed 同源
// （agentclientprotocol.com/registry）。提供各 agent 最新版本与 npx 分发；
// 本地命令缺失时预置按 registry npx 启动（Claude 适配器即此路径），设置页据此显示版本与升级。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getAppConfigDir } from "../paths.js";

const logger = createServiceLogger("acp-registry");

const REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const REGISTRY_CACHE_FILE = "acp-registry.json";
const REGISTRY_TTL_MS = 60 * 60 * 1000;
const REGISTRY_FETCH_TIMEOUT_MS = 15_000;

export interface AcpRegistryAgent {
  id: string;
  name: string;
  version: string;
  npx?: { package: string; args?: string[] };
}

/** 预置 id → registry id（registry 中 claude 适配器已更名 claude-acp）。 */
export const PRESET_REGISTRY_ID: Readonly<Record<string, string>> = {
  "claude-code": "claude-acp",
  gemini: "gemini",
  kimi: "kimi-code",
  opencode: "opencode",
  qoder: "qoder",
  codex: "codex-acp",
  pi: "pi-acp",
};

/** 命令 basename → registry id：自定义注册条目按命令名匹配 registry（§20）。 */
const COMMAND_REGISTRY_ID: Readonly<Record<string, string>> = {
  qodercli: "qoder",
  kimi: "kimi-code",
  "claude-code-acp": "claude-acp",
  "claude-agent-acp": "claude-acp",
  opencode: "opencode",
  gemini: "gemini",
  "codex-acp": "codex-acp",
  "pi-acp": "pi-acp",
};

export function registryIdForCommand(command: string | undefined): string | undefined {
  if (!command) return undefined;
  const base = command.replace(/\\/g, "/").split("/").pop() ?? "";
  return COMMAND_REGISTRY_ID[base.replace(/\.(exe|cmd|bat)$/i, "")];
}

interface RegistryCacheFile {
  fetchedAt: number;
  agents: AcpRegistryAgent[];
}

let memoryCache: RegistryCacheFile | null = null;

function parseRegistry(raw: unknown): AcpRegistryAgent[] {
  const agents = (raw as { agents?: unknown })?.agents;
  if (!Array.isArray(agents)) return [];
  return agents.flatMap((entry) => {
    const record = entry as Record<string, unknown>;
    if (typeof record?.id !== "string" || typeof record?.version !== "string") return [];
    const npx = (record.distribution as { npx?: { package?: unknown; args?: unknown } })?.npx;
    return [
      {
        id: record.id,
        name: typeof record.name === "string" ? record.name : record.id,
        version: record.version,
        ...(typeof npx?.package === "string"
          ? {
              npx: {
                package: npx.package,
                ...(Array.isArray(npx.args)
                  ? { args: npx.args.filter((arg): arg is string => typeof arg === "string") }
                  : {}),
              },
            }
          : {}),
      },
    ];
  });
}

function readDiskCache(): RegistryCacheFile | null {
  try {
    const parsed = JSON.parse(
      readFileSync(join(getAppConfigDir(), REGISTRY_CACHE_FILE), "utf8"),
    ) as RegistryCacheFile;
    return Array.isArray(parsed?.agents) ? parsed : null;
  } catch {
    return null;
  }
}

/** 拉取 registry（内存→磁盘→网络）；网络失败回退陈旧缓存，绝不阻断启动/选择。 */
export async function getAcpRegistry(force = false): Promise<AcpRegistryAgent[]> {
  const now = Date.now();
  if (!force && memoryCache && now - memoryCache.fetchedAt < REGISTRY_TTL_MS) {
    return memoryCache.agents;
  }
  const disk = memoryCache ?? readDiskCache();
  if (!force && disk && now - disk.fetchedAt < REGISTRY_TTL_MS) {
    memoryCache = disk;
    return disk.agents;
  }
  try {
    const response = await fetch(REGISTRY_URL, {
      signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`registry HTTP ${response.status}`);
    const agents = parseRegistry(await response.json());
    if (agents.length === 0) throw new Error("registry empty");
    memoryCache = { fetchedAt: now, agents };
    void writeFile(
      join(getAppConfigDir(), REGISTRY_CACHE_FILE),
      JSON.stringify(memoryCache),
      "utf8",
    ).catch((error: unknown) => {
      logger.warn(undefined, "ACP registry 缓存落盘失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return agents;
  } catch (error) {
    logger.warn(undefined, "ACP registry 拉取失败，回退缓存", {
      error: error instanceof Error ? error.message : String(error),
    });
    return disk?.agents ?? [];
  }
}

export function registryAgentForPreset(
  agents: readonly AcpRegistryAgent[],
  presetId: string,
): AcpRegistryAgent | undefined {
  const registryId = PRESET_REGISTRY_ID[presetId];
  return registryId ? agents.find((agent) => agent.id === registryId) : undefined;
}

/** registry npx 分发 → 启动命令（win 的 npm shim 为 .cmd，adapter 对其经 shell 启动）。 */
export function registryNpxLaunch(
  agent: AcpRegistryAgent,
  options: { executable?: string; additionalPackages?: readonly string[] } = {},
): { command: string; args: string[] } | undefined {
  if (!agent.npx) return undefined;
  const packages = [agent.npx.package, ...(options.additionalPackages ?? [])];
  if (packages.length > 1 && !options.executable) return undefined;
  const args =
    packages.length === 1
      ? ["-y", agent.npx.package, ...(agent.npx.args ?? [])]
      : [
          "-y",
          ...packages.flatMap((packageSpec) => ["-p", packageSpec]),
          options.executable!,
          ...(agent.npx.args ?? []),
        ];
  return {
    command: process.platform === "win32" ? "npx.cmd" : "npx",
    args,
  };
}

/** 本地命令是否在 PATH/绝对路径存在（不 spawn agent 本体）。 */
export function localCommandExists(command: string): boolean {
  if (command.includes("/") || command.includes("\\") || /^[A-Za-z]:/.test(command)) {
    return existsSync(command);
  }
  const locator = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(locator, [command], { stdio: "ignore", windowsHide: true });
  return result.status === 0;
}

/** 数字段 semver 比较：a<b → -1，a>b → 1，相等 0；非数字段按字符串兜底。 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".");
  const pb = b.split(".");
  for (let index = 0; index < Math.max(pa.length, pb.length); index += 1) {
    const na = Number(pa[index] ?? 0);
    const nb = Number(pb[index] ?? 0);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na < nb ? -1 : 1;
    const sa = pa[index] ?? "";
    const sb = pb[index] ?? "";
    if (sa !== sb) return sa < sb ? -1 : 1;
  }
  return 0;
}

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";

/** 升级/安装命令（设置页经用户确认后执行）；无自升级通道的 agent 返回 undefined。 */
export function upgradeCommandFor(
  presetId: string,
  registryVersion: string | undefined,
  localCommand: string | undefined,
): { command: string; args: string[] } | undefined {
  switch (presetId) {
    case "qoder":
      return localCommand ? { command: localCommand, args: ["update"] } : undefined;
    case "kimi":
    case "kimi-code":
      return registryVersion
        ? {
            command: NPM_COMMAND,
            args: ["install", "-g", `@moonshot-ai/kimi-code@${registryVersion}`],
          }
        : undefined;
    case "opencode":
      return localCommand ? { command: localCommand, args: ["upgrade"] } : undefined;
    case "claude-code":
    case "claude-acp":
      return registryVersion
        ? {
            command: NPM_COMMAND,
            args: ["install", "-g", `@agentclientprotocol/claude-agent-acp@${registryVersion}`],
          }
        : undefined;
    case "gemini":
      return registryVersion
        ? { command: NPM_COMMAND, args: ["install", "-g", `@google/gemini-cli@${registryVersion}`] }
        : undefined;
    case "codex":
    case "codex-acp":
      return registryVersion
        ? {
            command: NPM_COMMAND,
            args: ["install", "-g", `@agentclientprotocol/codex-acp@${registryVersion}`],
          }
        : undefined;
    case "pi":
    case "pi-acp":
      return registryVersion
        ? {
            command: NPM_COMMAND,
            args: [
              "install",
              "-g",
              `pi-acp@${registryVersion}`,
              "@earendil-works/pi-coding-agent@latest",
            ],
          }
        : undefined;
    default:
      return undefined;
  }
}
