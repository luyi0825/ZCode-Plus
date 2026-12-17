import { randomUUID } from "node:crypto";
import type { AgentBotChatColor, AgentBotChatKind, AgentBotChatRecord, AgentBotMemoryState, AgentBotRecord } from "@zcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IAgentBotChatService } from "./chatContract.js";
import type { MemoryEvolution } from "./memoryEvolution.js";
import { resolveEvolution } from "./memoryEvolution.js";
import type { AgentBotStore } from "./store.js";
import type { AgentBotWake } from "./wake.js";

export const HOME_CHAT_ID = "home";

/** 新建会话的占位标题：首轮结束后由服务端用首条用户消息替换（docs/agent-bot-design.md §6）。 */
export const AGENT_BOT_UNTITLED_CHAT_TITLE = "新会话";

/** 邮件与群聊服务共用的会话入口。 */
export interface AgentBotChatSessionPort {
  findByTaskId(taskId: string): Promise<AgentBotChatRecord | null>;
  readChat(botId: string, chatId: string): Promise<AgentBotChatRecord>;
  /** 会话里一轮开始或结束时调用：刷新该会话的活动时间（updatedAt）。 */
  markActivity(botId: string, chatId: string): Promise<void>;
  /** 目标会话还没有 task 时先创建；已有会话先确认它的模型选择可用。 */
  ensureChatSession(bot: AgentBotRecord, chat: AgentBotChatRecord): Promise<AgentBotChatRecord>;
  /** 成员入群时为它在群里登记一条会话。 */
  insertChat(
    bot: AgentBotRecord,
    fields: {
      id: string;
      kind: AgentBotChatKind;
      groupId: string | null;
      /** 群会话绑定的话题；缺省为 null，表示主聊天。 */
      groupThreadId?: string | null;
      title: string;
      unread: boolean;
    },
  ): Promise<AgentBotChatRecord>;
}

export interface AgentBotChatServiceOptions {
  store: AgentBotStore;
  wake: AgentBotWake;
  /** 记忆自动进化：轮末提取、整理与记忆卡的事实都从这里来。 */
  memory: MemoryEvolution;
  readBot(botId: string): Promise<AgentBotRecord>;
  requireEnabled(): Promise<void>;
  changed(): Promise<void>;
  logger: ServiceLogger;
}

/** 登记一条 chat 记录；会话要到第一次打开或被唤醒时才创建。 */
/** 登记一条 chat 记录；会话要到第一次打开或被唤醒时才创建。 */
export async function insertChatRecord(
  store: AgentBotStore,
  bot: AgentBotRecord,
  fields: {
    id: string;
    kind: AgentBotChatKind;
    groupId: string | null;
    /** 群会话绑定的话题；缺省为 null，表示主聊天。 */
    groupThreadId?: string | null;
    title: string;
    unread: boolean;
  },
): Promise<AgentBotChatRecord> {
  const now = Date.now();
  const chat: AgentBotChatRecord = {
    id: fields.id,
    botId: bot.id,
    kind: fields.kind,
    groupId: fields.groupId,
    groupThreadId: fields.groupThreadId ?? null,
    title: fields.title,
    taskId: null,
    workspacePath: store.homeDir(bot.id),
    archived: false,
    pinned: false,
    unread: fields.unread,
    color: null,
    createdAt: now,
    updatedAt: now,
  };
  await store.updateChats(bot.id, (chats) => [...chats, chat]);
  return chat;
}

export function createAgentBotChatService(options: AgentBotChatServiceOptions): {
  service: IAgentBotChatService;
  sessions: AgentBotChatSessionPort;
} {
  // 打开会话与邮件唤醒可能同时到达，同一会话只允许建一次 task。
  const creating = new Map<string, Promise<{ chat: AgentBotChatRecord; created: boolean }>>();

  async function readChat(botId: string, chatId: string): Promise<AgentBotChatRecord> {
    const chat = (await options.store.readChats(botId)).find((item) => item.id === chatId);
    if (!chat) throw new Error(`agent-bot 会话不存在：${botId}/${chatId}`);
    return chat;
  }

  async function patchChat(
    botId: string,
    chatId: string,
    patch: Partial<Pick<AgentBotChatRecord, "title" | "archived" | "pinned" | "unread" | "color">>,
  ): Promise<void> {
    // 这里改的都是整理性字段，不动 updatedAt：它是活动时间，只在一轮开始/结束时刷新（markActivity），
    // 否则点开一下会话就显示「此刻」（docs/agent-bot-design.md §8.2）。
    await options.store.updateChats(botId, (chats) =>
      chats.map((chat) => (chat.id === chatId ? { ...chat, ...patch } : chat)),
    );
    await options.changed();
  }

  /** 一轮开始或结束时刷新会话的活动时间；侧栏子条目的相对时间只认它。 */
  async function markActivity(botId: string, chatId: string): Promise<void> {
    await options.store.updateChats(botId, (chats) =>
      chats.map((chat) => (chat.id === chatId ? { ...chat, updatedAt: Date.now() } : chat)),
    );
    await options.changed();
  }

  /** 创建会话时把 chat 的工作目录对齐到 bot home；存量会话不迁移。 */
  function ensureChatSession(
    bot: AgentBotRecord,
    chat: AgentBotChatRecord,
  ): Promise<{ chat: AgentBotChatRecord; created: boolean }> {
    // 已有会话先确认它还在（首条消息之前的会话在应用重启后会丢失，丢了就重新创建），
    // 再确认它的模型选择可用（存量会话可能缺思考档位）；补不齐也不影响打开。
    if (chat.taskId) {
      return options.wake.hasSession({ bot, chat }).then((exists) =>
        exists
          ? options.wake
              .repairSessionModelSelection({ bot, chat })
              .then(() => ({ chat, created: false }))
          : createSession(),
      );
    }
    return createSession();

    /** 主聊天的 id 在每个 bot 里都是 home，键必须带上 botId。 */
    function createSession(): Promise<{ chat: AgentBotChatRecord; created: boolean }> {
    const key = `${chat.botId}:${chat.id}`;
    const pending = creating.get(key);
    if (pending) return pending;
    const creation = (async () => {
      const fresh = { ...chat, workspacePath: options.store.homeDir(bot.id) };
      const taskId = await options.wake.createSession({ bot, chat: fresh });
      const chats = await options.store.updateChats(bot.id, (items) =>
        items.map((item) =>
          item.id === chat.id
            ? { ...item, taskId, workspacePath: fresh.workspacePath, updatedAt: Date.now() }
            : item,
        ),
      );
      // taskId 是 tab 条判断「运行中」的锚点：写回后必须广播快照，否则本窗口的会话记录一直没有 taskId。
      await options.changed();
      return {
        chat: chats.find((item) => item.id === chat.id) ?? { ...fresh, taskId },
        created: true,
      };
    })().finally(() => creating.delete(key));
    creating.set(key, creation);
    return creation;
    }
  }

  async function findByTaskId(taskId: string): Promise<AgentBotChatRecord | null> {
    for (const bot of await options.store.readBots()) {
      const chat = (await options.store.readChats(bot.id)).find((item) => item.taskId === taskId);
      if (chat) return chat;
    }
    return null;
  }

  async function insertChat(
    bot: AgentBotRecord,
    fields: Parameters<AgentBotChatSessionPort["insertChat"]>[1],
  ): Promise<AgentBotChatRecord> {
    const chat = await insertChatRecord(options.store, bot, fields);
    await options.changed();
    return chat;
  }

  const sessions: AgentBotChatSessionPort = {
    findByTaskId,
    readChat,
    markActivity,
    async ensureChatSession(bot, chat) {
      return (await ensureChatSession(bot, chat)).chat;
    },
    insertChat,
  };

  const service: IAgentBotChatService = {
    listChats: async (botId) => {
      if (botId) return options.store.readChats(botId);
      const bots = await options.store.readBots();
      return (await Promise.all(bots.map((bot) => options.store.readChats(bot.id)))).flat();
    },

    async openChat(botId, chatId) {
      await options.requireEnabled();
      const [bot, chat] = await Promise.all([options.readBot(botId), readChat(botId, chatId)]);
      await patchChat(botId, chatId, { unread: false });
      // 只创建会话，不发开场消息：人格与规则由 harness 从 bot home 的 AGENTS.md 读入。
      const ensured = await ensureChatSession(bot, chat);
      // 打开过就转成常驻观测：之后用户发起的每一轮都会进记忆进化。
      if (ensured.chat.taskId) {
        options.wake.watchSession({ bot, chat: ensured.chat });
      }
      return ensured.chat;
    },

    createChat: (botId, title) =>
      options.readBot(botId).then((bot) =>
        insertChat(bot, {
          id: `chat-${randomUUID()}`,
          kind: "normal",
          groupId: null,
          title: title?.trim() || AGENT_BOT_UNTITLED_CHAT_TITLE,
          unread: false,
        }),
      ),

    archiveChat: (botId, chatId) => patchChat(botId, chatId, { archived: true }),

    renameChat: (botId, chatId, title) => patchChat(botId, chatId, { title: title.trim() }),

    setPinned: (botId, chatId, pinned) => patchChat(botId, chatId, { pinned }),

    setChatUnread: (botId, chatId, unread) => patchChat(botId, chatId, { unread }),

    setColor: (botId, chatId, color: AgentBotChatColor | null) =>
      patchChat(botId, chatId, { color }),

    async markAllRead(botId) {
      await options.store.updateChats(botId, (chats) =>
        chats.map((chat) => (chat.unread ? { ...chat, unread: false } : chat)),
      );
      await options.changed();
    },

    async markUnread(botId) {
      // 手动标未读落在最近一条未归档会话上，未读点才会回到 BOT 行。
      const chats = await options.store.readChats(botId);
      const target = chats
        .filter((chat) => !chat.archived)
        .sort((left, right) => right.updatedAt - left.updatedAt)[0];
      if (!target) return;
      // 标未读是整理动作，不改活动时间（与 patchChat 同口径）。
      await options.store.updateChats(botId, (items) =>
        items.map((item) => (item.id === target.id ? { ...item, unread: true } : item)),
      );
      await options.changed();
    },

    findByTaskId,

    memoryState: async (botId): Promise<AgentBotMemoryState> => {
      await options.readBot(botId);
      return options.memory.memoryState(botId);
    },

    evolveMemoryNow: async (botId) => {
      const bot = await options.readBot(botId);
      await options.requireEnabled();
      const settings = await options.store.readSettings();
      // 与界面置灰同一条规则：进化没开的 Bot 没有可整理的东西。
      if (!resolveEvolution(bot, settings).enabled) {
        throw new Error("这台 Bot 的记忆自动进化没有开启");
      }
      await options.memory.tidyUp(bot, settings, true);
    },
  };

  return { service, sessions };
}
