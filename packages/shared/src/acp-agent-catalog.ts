// ACP 会话后端候选目录（docs/acp-agent-backend.md §13.1/§14）：renderer 与 Host 共享的唯一 id 词表。
// displayName 为产品专名，不做 i18n。command/args 只存在于 Host 受控注册表
// （packages/services/src/zcode-agent/acpAgentRegistry.ts），renderer 永不接触可执行路径。
import { z } from "zod";
import { modelSelectionSchema } from "./model-selection.js";

export interface AcpAgentCatalogEntry {
  id: string;
  displayName: string;
}

export const ACP_AGENT_CATALOG: readonly AcpAgentCatalogEntry[] = [
  { id: "claude-code", displayName: "Claude Code" },
  { id: "gemini", displayName: "Gemini CLI" },
  { id: "opencode", displayName: "OpenCode" },
  { id: "kimi", displayName: "Kimi CLI" },
  { id: "codex", displayName: "Codex CLI" },
  { id: "pi", displayName: "Pi" },
];

/**
 * ZCode 模式词表 → ACP agent mode id 候选映射（docs/acp-agent-backend.md §18）。
 * 取第一个 agent 实际暴露的候选；都缺则该档位禁用（如 Qoder 无 plan）。
 * Claude 适配器的完全访问叫 bypassPermissions，与 Kimi/Qoder 的 yolo 不同名。
 */
export const ACP_ZCODE_MODE_TO_AGENT_MODE: Readonly<Record<string, readonly string[]>> = {
  plan: ["plan"],
  build: ["default"],
  guarded: ["auto"],
  yolo: ["yolo", "bypassPermissions"],
  auto: ["auto"],
};

export function resolveAcpAgentMode(
  zcodeMode: string,
  availableModes: readonly { id: string }[],
): string | undefined {
  const candidates = ACP_ZCODE_MODE_TO_AGENT_MODE[zcodeMode];
  if (!candidates) return undefined;
  return candidates.find((candidate) => availableModes.some((mode) => mode.id === candidate));
}

/**
 * 不暴露 thought_level configOption 但支持启动 effort flag 的 agent（§19）。
 * 键 = initialize 返回的 agentInfo.name；取值实测枚举（qodercli 1.1.87）。
 */
export const ACP_REASONING_EFFORT_FLAGS: Readonly<
  Record<string, { flag: string; levels: readonly string[] }>
> = {
  "qoder-cli": {
    flag: "--reasoning-effort",
    levels: ["auto", "none", "low", "medium", "high", "xhigh", "max", "ultracode"],
  },
};

/** 用户注册 ACP agent（§14.2）：id 由 Host 生成（custom: 前缀），内置 id 保留不可占用。 */
export const acpCustomAgentSchema = z.object({
  id: z.string().min(1).max(128),
  displayName: z.string().trim().min(1).max(120),
  command: z.string().trim().min(1).max(512),
  args: z.array(z.string().max(512)).max(64).optional(),
  env: z.record(z.string().min(1).max(256), z.string().max(4096)).optional(),
});
export type AcpCustomAgent = z.infer<typeof acpCustomAgentSchema>;

/** 注册表单输入：无 id = 新建（Host 生成 id），有 id = 更新。 */
export const acpCustomAgentSaveInputSchema = acpCustomAgentSchema.partial({ id: true });
export type AcpCustomAgentSaveInput = z.infer<typeof acpCustomAgentSaveInputSchema>;

/** 默认智能体（docs/acp-agent-backend.md §24）：设置页一栏配置，新会话草稿据此预选。 */
export const acpDefaultAgentSelectionSchema = z.discriminatedUnion("kind", [
  // ZCode 原生：modelSelection 缺席 = 不覆盖新会话模型（保持 Recent/首可用行为）。
  z
    .object({
      kind: z.literal("native"),
      modelSelection: modelSelectionSchema.optional(),
    })
    .strict(),
  // ACP 后端：modelId/thoughtLevel 可用性由创建期校验（§15.4/§18），读取端不设词表。
  z
    .object({
      kind: z.literal("acp"),
      agentBackendId: z.string().min(1).max(128),
      modelId: z.string().min(1).max(256).optional(),
      thoughtLevel: z.string().min(1).max(256).optional(),
    })
    .strict(),
]);
export type AcpDefaultAgentSelection = z.infer<typeof acpDefaultAgentSelectionSchema>;

/**
 * 提交消息生成配置（docs/git/commit-message-generation-config.md）：整组缺席 = 现状行为
 * （当前会话模型 + 内置模板 + standard 档）。selection 复用默认智能体（§24）双分支结构，
 * native.modelSelection 缺席 = 跟随当前会话模型；acp 分支 modelId/thoughtLevel 由生成期校验。
 */
export const acpCommitMessageConfigSchema = z
  .object({
    selection: acpDefaultAgentSelectionSchema.optional(),
    // 附加提示词：追加在内置模板后（不替换）；服务端 trim，空串等价缺席。
    promptSuffix: z.string().max(4000).optional(),
    // 详略档位：concise 仅 subject；standard 同现状；detailed 含分点 body。
    detailLevel: z.enum(["concise", "standard", "detailed"]).optional(),
  })
  .strict();
export type AcpCommitMessageConfig = z.infer<typeof acpCommitMessageConfigSchema>;

/** ~/.zcode/v2/acp-agents.json 的文件形态；读写归 Host acpAgentRegistry。 */
export const acpAgentsFileSchema = z.object({
  version: z.literal(1),
  agents: z.array(acpCustomAgentSchema).max(256),
  // 启停开关（docs/acp-agent-backend.md §21）：内置与自定义条目共用停用名单；
  // 缺席 = 全部启用（旧文件兼容）。只影响新建会话候选，已创建会话回显/运行不受影响。
  disabledAgentIds: z.array(z.string().min(1).max(128)).max(256).optional(),
  // 默认智能体（§24）：缺席 = ZCode 原生。只约束预选，不锁定；
  // 预选时校验候选存在且未停用，失效回落原生；modelId/thoughtLevel 由创建期校验。
  defaultAgent: acpDefaultAgentSelectionSchema.optional(),
  // 提交消息生成配置（docs/git/commit-message-generation-config.md）：缺席 = 现状行为。
  commitMessageConfig: acpCommitMessageConfigSchema.optional(),
});
export type AcpAgentsFile = z.infer<typeof acpAgentsFileSchema>;

/** 子智能体持久化的 ACP 选择；renderer/Core 只持有注册表 id 与模型 id。 */
export const acpSubagentBackendSelectionSchema = z
  .object({
    kind: z.literal("acp"),
    backendId: z.string().min(1).max(128),
    modelId: z.string().min(1).max(256).optional(),
  })
  .strict();
export type AcpSubagentBackendSelection = z.infer<typeof acpSubagentBackendSelectionSchema>;

/** Host -> CLI stdio 的受控 ACP 启动配置，不进入 renderer 或 Core profile。 */
export const acpResolvedBackendSchema = z
  .object({
    kind: z.literal("acp"),
    command: z.string().min(1).max(512),
    args: z.array(z.string().max(512)).max(64).optional(),
    env: z.record(z.string().min(1).max(256), z.string().max(4096)).optional(),
    displayName: z.string().min(1).max(120),
    id: z.string().min(1).max(128).optional(),
  })
  .strict();
export type AcpResolvedBackend = z.infer<typeof acpResolvedBackendSchema>;

/**
 * 内置预置的受控启动映射（docs/acp-agent-backend.md §13.1）：唯一数据源，
 * Host 注册表（services/acpAgentRegistry）与 CLI 侧只读解析器（shared/node）共用。
 * Windows npm 全局 shim 为 .cmd（adapter 对其经 shell 启动）；platform 显式入参保持纯函数。
 */
export function acpAgentLaunchFor(platform: string): Readonly<
  Record<string, { command: string; args?: readonly string[]; requiredCommands?: readonly string[] }>
> {
  const win32 = platform === "win32";
  return {
    "claude-code": { command: "claude-code-acp" },
    gemini: { command: "gemini", args: ["--experimental-acp"] },
    opencode: { command: "opencode", args: ["acp"] },
    kimi: { command: win32 ? "kimi.cmd" : "kimi", args: ["acp"] },
    codex: { command: win32 ? "codex-acp.cmd" : "codex-acp" },
    pi: {
      command: win32 ? "pi-acp.cmd" : "pi-acp",
      requiredCommands: [win32 ? "pi.cmd" : "pi"],
    },
  };
}
