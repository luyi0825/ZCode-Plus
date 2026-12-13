// Agent Bot 界面的纯派生逻辑：只做投影与排序，不保存状态。
import type {
  AgentBotAskRecord,
  AgentBotAvatarFace,
  AgentBotBackend,
  AgentBotListItem,
} from "@zcode/shared";

/**
 * Bot 行第二行的摘要：去掉 Markdown 标记、合并空白，避免把 `**`、`##` 原样露在侧栏。
 * 只处理成对标记与行首标题 / 引用符号，单个 `_`、`*` 保留，免得把标识符里的下划线吃掉。
 */
export function agentBotPreviewText(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 默认脸只在两种中性表情里取：没选过形象的 Bot 不该一上来就是困、难过或疑惑的脸。 */
const DEFAULT_FACES: readonly AgentBotAvatarFace[] = ["happy", "pill"];

/** 没选过形象时的默认脸：按名称散列取一张，与自动配色同一套散列口径。 */
export function agentBotDefaultFace(name: string): AgentBotAvatarFace {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return DEFAULT_FACES[hash % DEFAULT_FACES.length]!;
}

/** 后端的下拉选项值：内置后端固定，ACP 后端带注册表 id；与解析函数成对使用。 */
export function agentBotBackendKey(backend: AgentBotBackend): string {
  return backend.kind === "zcode-cli" ? "zcode-cli" : `acp:${backend.agentBackendId}`;
}

export type AgentBotRunState = "disabled" | "idle" | "running";

/** 运行状态没有独立字段：停用优先；有未结束的来件 ask 即视为正在执行一轮，其余为空闲。 */
export function resolveAgentBotRunState(
  bot: Pick<AgentBotListItem, "enabled" | "incomingAskCount">,
): AgentBotRunState {
  if (!bot.enabled) return "disabled";
  return bot.incomingAskCount > 0 ? "running" : "idle";
}

/** tab 条顺序：钉住的会话固定在前，其余保持服务端顺序。 */
export function orderAgentBotChats<T extends { pinned: boolean }>(chats: readonly T[]): T[] {
  return chats.filter((chat) => chat.pinned).concat(chats.filter((chat) => !chat.pinned));
}

/** 「任务」页签：该 Bot 收到的 handoff。 */
export function selectIncomingHandoffs(
  asks: readonly AgentBotAskRecord[],
  botId: string,
): AgentBotAskRecord[] {
  return asks.filter((ask) => ask.toBotId === botId && ask.type === "handoff");
}

/** 「待答复」页签：该 Bot 发出、尚未得到回答的请求；已答复与已取消的不在其中。 */
export function selectOutstandingAsks(
  asks: readonly AgentBotAskRecord[],
  botId: string,
): AgentBotAskRecord[] {
  return asks.filter(
    (ask) =>
      ask.from.kind === "bot" &&
      ask.from.botId === botId &&
      ask.state !== "answered" &&
      ask.state !== "cancelled",
  );
}
