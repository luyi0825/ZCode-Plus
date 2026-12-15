import { z } from "zod";
import { modelSelectionSchema } from "./model-selection.js";

/** agent-bot 域状态变化后的广播频道；载荷为空，客户端收到后重新读取。 */
export const AGENT_BOT_STATE_CHANNEL = "state:agent-bot";

/** ask 的等待窗口（毫秒）：超过后仍没有终态即视为过期。 */
export const AGENT_BOT_ASK_WINDOW_MS = 24 * 60 * 60 * 1000;

/** 同一条群消息根下允许的最大接龙次数，超过后暂停，等用户再发言。 */
export const AGENT_BOT_GROUP_HANDOFF_LIMIT = 4;

/** 记忆整理（Tidy-up）的节奏；Bot 记录上为 null 时表示跟随全局。 */
export const AGENT_BOT_EVOLUTION_FREQUENCIES = [
  "hourly",
  "sixHours",
  "daily",
  "weekly",
  "monthly",
] as const;
export const agentBotEvolutionFrequencySchema = z.enum(AGENT_BOT_EVOLUTION_FREQUENCIES);
export type AgentBotEvolutionFrequency = z.infer<typeof agentBotEvolutionFrequencySchema>;

/** 记忆卡要的全部事实（docs/agent-bot-design.md §8.6）。 */
export const agentBotMemoryStateSchema = z
  .object({
    /** 记忆目录（Bot 主目录下的 memory\），「打开记忆文件夹」用它。 */
    memoryDir: z.string().min(1),
    /** 记忆行数（不含标题与注释）。 */
    count: z.number().int().nonnegative(),
    /** 索引文件的最近更新时间；文件还没建出来时为 null。 */
    updatedAt: z.number().nullable(),
    /** 记忆行，最新在前；调用方自己决定展示几条。 */
    lines: z.array(z.string()),
    /** 连续失败后整理已自动暂停；「立即进化」可恢复。 */
    paused: z.boolean(),
    /** 最近一次整理失败的原因；没有为 null。 */
    lastError: z.string().nullable(),
    /** 最近一次整理完成的时间；从未整理过为 null。 */
    lastTidyAt: z.number().nullable(),
  })
  .strict();
export type AgentBotMemoryState = z.infer<typeof agentBotMemoryStateSchema>;

/** ask 的最大投递次数（含首次）；应用重启后重新投递时累加。 */
export const AGENT_BOT_ASK_MAX_DELIVERIES = 3;

/** Bot 使用的 agent 后端：ZCode 内置，或受控注册表里的 ACP 后端。 */
export const agentBotBackendSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("zcode-cli") }).strict(),
  z.object({ kind: z.literal("acp"), agentBackendId: z.string().min(1) }).strict(),
]);
export type AgentBotBackend = z.infer<typeof agentBotBackendSchema>;

/** Bot 头像可选的形象：子智能体「瓦片脸」的六种表情，与界面共用同一份清单。 */
export const AGENT_BOT_AVATAR_FACES = [
  "pill",
  "happy",
  "sleepy",
  "focused",
  "sad",
  "confused",
] as const;
export const agentBotAvatarFaceSchema = z.enum(AGENT_BOT_AVATAR_FACES);
export type AgentBotAvatarFace = z.infer<typeof agentBotAvatarFaceSchema>;

export const agentBotAvatarSchema = z
  .object({
    /** 选中的表情；null 表示没选形象，沿用机器人图标。 */
    face: agentBotAvatarFaceSchema.nullable(),
    /** 选中的底色（九色板 HEX）；null 表示按名称散列自动配色。 */
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullable(),
  })
  .strict();
export type AgentBotAvatar = z.infer<typeof agentBotAvatarSchema>;

/** 环境变量 / 请求头的一条键值对。 */
const agentBotMcpKeyValueSchema = z
  .object({ name: z.string().trim().min(1), value: z.string() })
  .strict();

/**
 * 每个 Bot 自己的 MCP 服务器（docs/agent-bot-design.md §8.6）：创建会话时注入，
 * 仅内置 ZCode CLI 后端生效；只影响之后新建的会话。密钥类值只存本地记录，不写日志。
 */
export const agentBotMcpServerSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("stdio"),
      name: z.string().trim().min(1).max(64),
      /** 可执行命令（不含参数）。 */
      command: z.string().trim().min(1),
      args: z.array(z.string()).default([]),
      env: z.array(agentBotMcpKeyValueSchema).default([]),
    })
    .strict(),
  z
    .object({
      type: z.literal("http"),
      name: z.string().trim().min(1).max(64),
      url: z.string().trim().min(1),
      headers: z.array(agentBotMcpKeyValueSchema).default([]),
    })
    .strict(),
]);
export type AgentBotMcpServer = z.infer<typeof agentBotMcpServerSchema>;

export const agentBotRecordSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    enabled: z.boolean(),
    /** 用户选过的头像；null 表示没选过，按名称自动配色并用机器人图标。 */
    avatar: agentBotAvatarSchema.nullable().default(null),
    backend: agentBotBackendSchema,
    /**
     * 内置后端下新会话的初始模型；null 表示跟随工作区默认。
     * 会话当前使用的模型归会话所有，这里不保存。
     */
    modelSelection: modelSelectionSchema.nullable(),
    /** ACP 后端下新会话的初始模型；null 表示跟随后端默认。 */
    acpModelId: z.string().nullable(),
    /** 新会话的初始思考程度；null 表示跟随后端默认。 */
    thoughtLevel: z.string().nullable(),
    skills: z.array(z.string()),
    /** 该 bot 专属的 MCP 服务器；旧记录没有此字段，缺省为空。 */
    mcpServers: z.array(agentBotMcpServerSchema).default([]),
    /** 记忆自动进化：true / false 是这个 Bot 单独的设置，null（含旧记录缺省）表示跟随全局开关。 */
    autoMemoryEvolution: z.boolean().nullable().default(null),
    /** 进化频率（多久整理一次记忆）；null（含旧记录缺省）表示跟随全局频率。 */
    evolutionFrequency: agentBotEvolutionFrequencySchema.nullable().default(null),
    /** 绑定的 workspace；不绑定时会话在 bot home 目录运行。 */
    workspacePath: z.string().nullable(),
    workspaceIdentity: z.string().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
export type AgentBotRecord = z.infer<typeof agentBotRecordSchema>;

/** Bot 清单里的一行：记录本身，加上展示用的派生信息。 */
export const agentBotListItemSchema = agentBotRecordSchema
  .extend({
    /** SOUL.md 的第一段，即使命；没有可用段落时为 null。 */
    description: z.string().nullable(),
    /** 未归档的会话数。 */
    chatCount: z.number().int().nonnegative(),
    /** 该 bot 发出、仍在等待对方回答的 ask 数。 */
    waitingAskCount: z.number().int().nonnegative(),
    /** 别人发给该 bot、尚未结束的 ask 数。 */
    incomingAskCount: z.number().int().nonnegative(),
  })
  .strict();
export type AgentBotListItem = z.infer<typeof agentBotListItemSchema>;

export const agentBotChatKindSchema = z.enum(["home", "normal", "group"]);
export type AgentBotChatKind = z.infer<typeof agentBotChatKindSchema>;

/** 会话颜色标记的六色板；六色之外的色值不落记录。 */
export const AGENT_BOT_CHAT_COLORS = [
  "#e5605b",
  "#e0a83c",
  "#46c779",
  "#4c8dff",
  "#a78bfa",
  "#22d3ee",
] as const;
export const agentBotChatColorSchema = z.enum(AGENT_BOT_CHAT_COLORS);
export type AgentBotChatColor = z.infer<typeof agentBotChatColorSchema>;

export const agentBotChatRecordSchema = z
  .object({
    id: z.string().min(1),
    botId: z.string().min(1),
    kind: agentBotChatKindSchema,
    /** 群聊会话所属的群；其他会话为 null。 */
    groupId: z.string().nullable(),
    /** 群聊会话绑定的话题；null 表示主聊天（含旧群会话）。 */
    groupThreadId: z.string().nullable().default(null),
    title: z.string(),
    /** 对应的 task；会话尚未创建时为 null。 */
    taskId: z.string().nullable(),
    /** 会话所属的工作目录：bot 绑定的 workspace，未绑定时为 bot home。 */
    workspacePath: z.string(),
    archived: z.boolean(),
    pinned: z.boolean(),
    unread: z.boolean(),
    /** 用户给会话标的颜色；null 表示未标记（存量记录没有此字段时按未标记处理）。 */
    color: agentBotChatColorSchema.nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
export type AgentBotChatRecord = z.infer<typeof agentBotChatRecordSchema>;

/** 群聊话题；建群自带的「主聊天」用固定 id，旧群没有 threads 字段时按只有主聊天回退。 */
export const AGENT_BOT_HOME_THREAD_ID = "home";
export const agentBotGroupThreadSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    createdAt: z.number(),
    /** 固定后排在最前；服务端事实，跨窗口一致。 */
    pinned: z.boolean().default(false),
  })
  .strict();
export type AgentBotGroupThread = z.infer<typeof agentBotGroupThreadSchema>;

/** 谁来回复群消息（docs/agent-bot-design.md §8.5）：与文本里的 @ 取并集，不改写用户文本。 */
export const agentBotGroupReplyTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("bot"), botId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("all") }).strict(),
  z.object({ kind: z.literal("mentions") }).strict(),
]);
export type AgentBotGroupReplyTarget = z.infer<typeof agentBotGroupReplyTargetSchema>;

/** 群的话题列表（主聊天永远在最前）；group.threads 只存自定义话题，空数组即只有主聊天。 */
export function agentBotGroupThreads(group: AgentBotGroupRecord): AgentBotGroupThread[] {
  return [
    {
      id: AGENT_BOT_HOME_THREAD_ID,
      title: "主聊天",
      createdAt: group.createdAt,
      pinned: group.homeThreadPinned,
    },
    ...group.threads,
  ];
}

export const agentBotGroupRecordSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    /** 成员列表；删除 bot 后可能少于 2 个，这样的群保留，补齐成员前不能派活。 */
    memberBotIds: z.array(z.string().min(1)).min(1),
    /** 关联的项目；关联后群聊出现在该项目树里。 */
    workspacePath: z.string().nullable(),
    workspaceIdentity: z.string().nullable(),
    unread: z.boolean(),
    /** 话题列表；空数组表示只有「主聊天」（含一期旧群）。 */
    threads: z.array(agentBotGroupThreadSchema).default([]),
    /** 主聊天不落 threads，它的固定状态单独记在群记录上。 */
    homeThreadPinned: z.boolean().default(false),
    /** 回复目标；null 表示未设置，按第一个成员处理。 */
    replyTarget: agentBotGroupReplyTargetSchema.nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
export type AgentBotGroupRecord = z.infer<typeof agentBotGroupRecordSchema>;

export const agentBotGroupAuthorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }).strict(),
  z.object({ kind: z.literal("bot"), botId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("system") }).strict(),
]);
export type AgentBotGroupAuthor = z.infer<typeof agentBotGroupAuthorSchema>;

/** 群消息记录里的一条；用户发言是根消息，成员的回答挂在根消息下。 */
export const agentBotGroupMessageSchema = z
  .object({
    sequence: z.number().int().positive(),
    /** 所属根消息的序号。 */
    rootSequence: z.number().int().positive(),
    /** 所属话题；旧消息没有此字段，归主聊天。 */
    threadId: z.string().default(AGENT_BOT_HOME_THREAD_ID),
    /** 关联的投递 ask；工作中的占位消息据此结算，普通消息为 null。 */
    askId: z.string().nullable().default(null),
    /** 生命周期：working=已派发待回答；failed=未能给出回答；cancelled=被用户停止；历史消息缺省 done。 */
    status: z.enum(["working", "done", "failed", "cancelled"]).default("done"),
    /** 这条根消息下到本条为止的接龙次数。 */
    handoffs: z.number().int().nonnegative(),
    author: agentBotGroupAuthorSchema,
    /** 消息里被 @ 的成员；没有 @ 时为空数组。 */
    mentionBotIds: z.array(z.string()),
    text: z.string(),
    createdAt: z.number(),
  })
  .strict();
export type AgentBotGroupMessage = z.infer<typeof agentBotGroupMessageSchema>;

export const agentBotMailTypeSchema = z.enum(["status", "question", "handoff", "answer"]);
export type AgentBotMailType = z.infer<typeof agentBotMailTypeSchema>;

/** 邮件的发送方：用户、某个 bot 的会话，或一个群聊。 */
export const agentBotSenderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }).strict(),
  z
    .object({
      kind: z.literal("bot"),
      botId: z.string().min(1),
      /** 发起提问的会话；回信会寄回并唤醒它。 */
      chatId: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("group"), groupId: z.string().min(1) }).strict(),
]);
export type AgentBotSender = z.infer<typeof agentBotSenderSchema>;

export const agentBotMailRecordSchema = z
  .object({
    id: z.string().min(1),
    threadId: z.string().min(1),
    /** 作为回信或通知时，指向所回复的那封邮件。 */
    replyToId: z.string().nullable(),
    from: agentBotSenderSchema,
    toBotId: z.string().min(1),
    type: agentBotMailTypeSchema,
    subject: z.string(),
    body: z.string(),
    read: z.boolean(),
    createdAt: z.number(),
  })
  .strict();
export type AgentBotMailRecord = z.infer<typeof agentBotMailRecordSchema>;

export const agentBotAskStateSchema = z.enum([
  "pending",
  "answered",
  "unanswered",
  "failed",
  "cancelled",
  "expired",
]);
export type AgentBotAskState = z.infer<typeof agentBotAskStateSchema>;

/**
 * 等待回答的记录（ask）：一封 question / handoff 从投递到收到终态的过程。
 * 它的状态只在本记录里修改，邮件记录本身不变。
 */
export const agentBotAskRecordSchema = z
  .object({
    /** 与触发它的那封邮件的 id 相同。 */
    id: z.string().min(1),
    threadId: z.string().min(1),
    from: agentBotSenderSchema,
    toBotId: z.string().min(1),
    /** 被唤醒的会话。 */
    chatId: z.string().min(1),
    type: z.enum(["question", "handoff"]),
    subject: z.string(),
    state: agentBotAskStateSchema,
    /** 包含首次在内已投递的次数。 */
    attempts: z.number().int().positive(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
export type AgentBotAskRecord = z.infer<typeof agentBotAskRecordSchema>;

export const agentBotSettingsSchema = z
  .object({
    /** Bot 功能总开关；关闭后所有 bot 不可唤醒、不可新建会话。 */
    enabled: z.boolean(),
    /** 新建 Bot 表单里预选的后端。 */
    defaultBackend: agentBotBackendSchema,
    /** 记忆自动进化的全局默认开关；单个 Bot 没有单独设置时沿用。 */
    autoMemoryEvolution: z.boolean().default(false),
    /** 进化频率的全局默认值。 */
    evolutionFrequency: agentBotEvolutionFrequencySchema.default("daily"),
    /** 自动记与整理记忆时调用的模型；null（含旧设置缺省）表示跟随应用当前选中的模型。 */
    evolutionModelSelection: modelSelectionSchema.nullable().default(null),
    /** 自动记与整理记忆时的思考程度；null（含旧设置缺省）表示用该模型的最低档。 */
    evolutionThoughtLevel: z.string().nullable().default(null),
  })
  .strict();
export type AgentBotSettings = z.infer<typeof agentBotSettingsSchema>;

/** 新建 Bot 表单里可选的后端，以及该后端下可选的模型与思考程度。 */
export const agentBotBackendOptionSchema = z
  .object({
    backend: agentBotBackendSchema,
    label: z.string(),
    /** 内置后端没有固定清单，为空数组，由界面使用现有的模型选择器。 */
    modelIds: z.array(z.string()),
    thoughtLevels: z.array(z.string()),
  })
  .strict();
export type AgentBotBackendOption = z.infer<typeof agentBotBackendOptionSchema>;

/** 新建与修改 Bot 共用的输入；create 时只有 name 必填。 */
export const agentBotSaveInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    enabled: z.boolean().optional(),
    avatar: agentBotAvatarSchema.nullable().optional(),
    backend: agentBotBackendSchema.optional(),
    modelSelection: modelSelectionSchema.nullable().optional(),
    acpModelId: z.string().nullable().optional(),
    thoughtLevel: z.string().nullable().optional(),
    skills: z.array(z.string()).optional(),
    mcpServers: z.array(agentBotMcpServerSchema).optional(),
    /** 记忆自动进化：true / false 单独设置，null 表示跟随全局开关；不传则不改现有值。 */
    autoMemoryEvolution: z.boolean().nullable().optional(),
    /** 进化频率：单独设置，null 表示跟随全局；不传则不改现有值。 */
    evolutionFrequency: agentBotEvolutionFrequencySchema.nullable().optional(),
    workspacePath: z.string().nullable().optional(),
    workspaceIdentity: z.string().nullable().optional(),
    /** 使命，写入 SOUL.md 的第一段。 */
    purpose: z.string().optional(),
  })
  .strict();
export type AgentBotSaveInput = z.infer<typeof agentBotSaveInputSchema>;

export const agentBotSendMailInputSchema = z
  .object({
    toBotId: z.string().min(1),
    /** 目标会话；不传时落到目标 bot 的 Home Chat。 */
    chatId: z.string().min(1).optional(),
    type: z.enum(["status", "question", "handoff"]),
    subject: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20000),
  })
  .strict();
export type AgentBotSendMailInput = z.infer<typeof agentBotSendMailInputSchema>;

export const agentBotGroupSaveInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    memberBotIds: z.array(z.string().min(1)).min(2).optional(),
    workspacePath: z.string().nullable().optional(),
    workspaceIdentity: z.string().nullable().optional(),
  })
  .strict();
export type AgentBotGroupSaveInput = z.infer<typeof agentBotGroupSaveInputSchema>;

/** `send_to_bot` 工具的入参：按名称寻址，模型不能指定发件方。 */
export const agentBotToolSendInputSchema = z
  .object({
    to: z.string().trim().min(1).max(64),
    type: z.enum(["status", "question", "handoff"]),
    subject: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20000),
  })
  .strict();
export type AgentBotToolSendInput = z.infer<typeof agentBotToolSendInputSchema>;

/**
 * CLI 把 send_to_bot 的调用转交给 Host 的请求。sessionId 由 CLI 按当前会话填入，
 * Host 用它确定是哪个 bot 的哪个会话在发信；模型只能提供 input。
 */
export const agentBotToolRequestSchema = z
  .object({
    op: z.literal("send"),
    sessionId: z.string().min(1),
    input: agentBotToolSendInputSchema,
  })
  .strict();
export type AgentBotToolRequest = z.infer<typeof agentBotToolRequestSchema>;

export const agentBotToolResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      mailId: z.string().min(1),
    })
    .strict(),
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
]);
export type AgentBotToolResponse = z.infer<typeof agentBotToolResponseSchema>;
