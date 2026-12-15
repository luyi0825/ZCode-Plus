import { randomUUID } from "node:crypto";
import {
  AGENT_BOT_GROUP_HANDOFF_LIMIT,
  AGENT_BOT_HOME_THREAD_ID,
  agentBotGroupSaveInputSchema,
  agentBotGroupThreads,
  type AgentBotAskRecord,
  type AgentBotGroupAuthor,
  type AgentBotGroupMessage,
  type AgentBotGroupRecord,
  type AgentBotGroupReplyTarget,
  type AgentBotRecord,
} from "@zcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { AgentBotChatSessionPort } from "./chatService.js";
import type { IAgentBotGroupService } from "./groupContract.js";
import { parseGroupThreadId } from "./mailService.js";
import type { AgentBotStore } from "./store.js";

export interface AgentBotGroupServiceOptions {
  store: AgentBotStore;
  sessions: AgentBotChatSessionPort;
  readBots(): Promise<AgentBotRecord[]>;
  /** 对被 @ 的成员走与邮件相同的唤醒流程，发送方是这个群；threadId 决定落到哪个话题。
   *  返回投递的 ask id（邮件 id），用来结算工作中的占位消息。 */
  deliverToMember(params: {
    group: AgentBotGroupRecord;
    toBotId: string;
    rootSequence: number;
    threadId: string;
    text: string;
  }): Promise<string>;
  changed(): Promise<void>;
  logger: ServiceLogger;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 解析 @：成员名精确匹配，@everyone 表示全体；按成员顺序返回，不重复。 */
export function parseMentions(text: string, members: readonly AgentBotRecord[]): string[] {
  let remaining = text;
  const hits = new Set<string>();
  // 长名先匹配并从文本里抹掉，避免「@Alice 2」同时命中成员「Alice」。
  for (const member of members.toSorted((left, right) => right.name.length - left.name.length)) {
    const pattern = new RegExp(`@${escapeRegExp(member.name)}(?![\\p{L}\\p{N}_-])`, "u");
    if (pattern.test(remaining)) {
      hits.add(member.id);
      remaining = remaining.replace(new RegExp(pattern.source, "gu"), "");
    }
  }
  const everyone = /@everyone(?![\p{L}\p{N}_-])/u.test(text);
  return members.filter((member) => everyone || hits.has(member.id)).map((member) => member.id);
}

export function createAgentBotGroupService(options: AgentBotGroupServiceOptions): {
  service: IAgentBotGroupService;
  /** 成员回答结束后把回答结算到群消息记录（工作中的占位原地更新），并按 @ 继续接龙。 */
  onSettle(ask: AgentBotAskRecord, text: string, answered: boolean): Promise<void>;
} {
  async function requireGroup(groupId: string): Promise<AgentBotGroupRecord> {
    const group = (await options.store.readGroups()).find((item) => item.id === groupId);
    if (!group) throw new Error(`agent-bot 群聊不存在：${groupId}`);
    return group;
  }

  /** 群成员对应的 bot 记录，按成员顺序；已被删除的 bot 跳过。 */
  async function readMembers(group: AgentBotGroupRecord): Promise<AgentBotRecord[]> {
    const bots = await options.readBots();
    const members: AgentBotRecord[] = [];
    for (const botId of group.memberBotIds) {
      const bot = bots.find((item) => item.id === botId);
      if (bot) members.push(bot);
    }
    return members;
  }

  async function touchGroup(
    groupId: string,
    patch: Partial<Pick<AgentBotGroupRecord, "unread">>,
  ): Promise<void> {
    await options.store.updateGroups((groups) =>
      groups.map((group) =>
        group.id === groupId ? { ...group, ...patch, updatedAt: Date.now() } : group,
      ),
    );
    await options.changed();
  }

  /**
   * root 为 null 表示这条消息自己是一条根消息。
   * 接龙次数在写锁内统计：同一根消息下两个成员几乎同时回答时也不会数错。
   * sequence 全群递增（跨话题唯一），threadId 决定消息归哪个话题。
   */
  async function appendMessage(
    groupId: string,
    author: AgentBotGroupAuthor,
    text: string,
    mentionBotIds: string[],
    root: { rootSequence: number; handoffs: number | "next" } | null,
    threadId: string = AGENT_BOT_HOME_THREAD_ID,
    extra?: { askId?: string | null; status?: "working" | "done" | "failed" },
  ): Promise<AgentBotGroupMessage> {
    return options.store.appendGroupMessage(groupId, (current) => {
      const sequence = (current.at(-1)?.sequence ?? 0) + 1;
      const rootSequence = root?.rootSequence ?? sequence;
      const previous = current
        .filter((message) => message.rootSequence === rootSequence)
        .reduce((max, message) => Math.max(max, message.handoffs), 0);
      return {
        sequence,
        rootSequence,
        threadId,
        handoffs: root?.handoffs === "next" ? previous + 1 : (root?.handoffs ?? 0),
        author,
        mentionBotIds,
        text,
        askId: extra?.askId ?? null,
        status: extra?.status ?? "done",
        createdAt: Date.now(),
      };
    });
  }

  async function insertMemberChat(bot: AgentBotRecord, group: AgentBotGroupRecord): Promise<void> {
    const chats = await options.store.readChats(bot.id);
    if (chats.some((chat) => chat.kind === "group" && chat.groupId === group.id)) return;
    await options.sessions.insertChat(bot, {
      id: `chat-${randomUUID()}`,
      kind: "group",
      groupId: group.id,
      title: group.name,
      unread: false,
    });
  }

  async function dispatch(
    group: AgentBotGroupRecord,
    rootSequence: number,
    threadId: string,
    text: string,
    mentionBotIds: string[],
  ): Promise<void> {
    for (const botId of mentionBotIds) {
      // 派活即落一条「正在工作」的占位消息：成员一开始处理就出现在群里，完成后原地结算。
      const placeholder = await appendMessage(
        group.id,
        { kind: "bot", botId },
        "",
        [],
        { rootSequence, handoffs: "next" },
        threadId,
        { status: "working" },
      );
      await touchGroup(group.id, { unread: true });
      try {
        const askId = await options.deliverToMember({
          group,
          toBotId: botId,
          rootSequence,
          threadId,
          text,
        });
        await options.store.updateGroupMessage(group.id, placeholder.sequence, { askId });
      } catch (error) {
        // 一个成员被拒绝（已停用、全局开关关闭等）不影响其他成员；占位转为失败，不永久挂起。
        await options.store.updateGroupMessage(group.id, placeholder.sequence, { status: "failed" });
        options.logger.warn(undefined, "agent-bot 群聊派发失败", {
          groupId: group.id,
          botId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      await options.changed();
    }
  }

  /** 回复目标换算成要唤醒的成员：与文本里的 @ 取并集，不改写用户文本。 */
  function resolveReplyTarget(group: AgentBotGroupRecord): string[] {
    const target: AgentBotGroupReplyTarget = group.replyTarget ?? {
      kind: "bot",
      botId: group.memberBotIds[0] ?? "",
    };
    if (target.kind === "all") return [...group.memberBotIds];
    if (target.kind === "mentions") return [];
    return group.memberBotIds.includes(target.botId) ? [target.botId] : [];
  }

  /** 用户发言总是一条新的根消息，接龙次数从 0 开始。 */
  async function postMessage(
    id: string,
    text: string,
    postOptions?: { threadId?: string },
  ): Promise<void> {
    const group = await requireGroup(id);
    const threadId = postOptions?.threadId ?? AGENT_BOT_HOME_THREAD_ID;
    const merged = new Set([...parseMentions(text, await readMembers(group)), ...resolveReplyTarget(group)]);
    // 与 parseMentions 同一口径：按成员顺序依次唤醒。
    const mentionBotIds = group.memberBotIds.filter((botId) => merged.has(botId));
    // 新话题的第一条用户消息把话题名换成消息开头（判断要在本条入记录之前），和会话自动标题一个口径。
    const thread = agentBotGroupThreads(group).find((item) => item.id === threadId);
    const nameThread =
      thread &&
      thread.id !== AGENT_BOT_HOME_THREAD_ID &&
      thread.title === "新话题" &&
      !(await options.store.readGroupMessages(id)).some(
        (item) => item.threadId === threadId && item.author.kind === "user",
      );
    const message = await appendMessage(id, { kind: "user" }, text, mentionBotIds, null, threadId);
    if (nameThread && thread) {
      const title = text.replace(/\s+/g, " ").trim().slice(0, 20) || thread.title;
      await options.store.updateGroups((groups) =>
        groups.map((item) =>
          item.id === id
            ? {
                ...item,
                // 存储里只放自定义话题，主聊天由 agentBotGroupThreads 在读取时补上。
                threads: item.threads.map((entry) =>
                  entry.id === threadId ? { ...entry, title } : entry,
                ),
                updatedAt: Date.now(),
              }
            : item,
        ),
      );
    }
    await options.changed();
    await dispatch(group, message.rootSequence, threadId, text, mentionBotIds);
  }

  /** 投递终态结算：answered 时把工作中的占位填成回答，失败时标记失败；接龙只在 answered 时继续。 */
  async function onSettle(ask: AgentBotAskRecord, text: string, answered: boolean): Promise<void> {
    const thread = parseGroupThreadId(ask.threadId);
    const group = thread
      ? (await options.store.readGroups()).find((item) => item.id === thread.groupId)
      : undefined;
    // 群已经被删除时，回答无处可放。
    if (!thread || !group) return;
    const messages = await options.store.readGroupMessages(group.id);
    const placeholder = messages.find((message) => message.askId === ask.id);
    // 用户已停止这一轮：迟到的结算不再覆盖「已停止」，也不接着派活。
    if (placeholder?.status === "cancelled") return;
    // 回答里 @ 自己不再派发，否则会自己接自己的话。
    const mentionBotIds = answered
      ? parseMentions(text, await readMembers(group)).filter((botId) => botId !== ask.toBotId)
      : [];
    let answer: AgentBotGroupMessage;
    if (placeholder) {
      await options.store.updateGroupMessage(group.id, placeholder.sequence, {
        text: answered ? text : placeholder.text,
        mentionBotIds,
        status: answered ? "done" : "failed",
      });
      answer = { ...placeholder, status: answered ? "done" : "failed" };
    } else {
      // 旧在途 ask 没有占位消息（一期数据），按原方式追加一条回答。
      answer = await appendMessage(
        group.id,
        { kind: "bot", botId: ask.toBotId },
        answered ? text : "",
        mentionBotIds,
        { rootSequence: thread.rootSequence, handoffs: "next" },
        thread.threadId,
        { status: answered ? "done" : "failed" },
      );
    }
    // 未读标记只出现在群条目上，成员的群会话不标未读。
    await touchGroup(group.id, { unread: true });
    await options.changed();
    if (!answered || mentionBotIds.length === 0) return;
    if (answer.handoffs >= AGENT_BOT_GROUP_HANDOFF_LIMIT) {
      await appendMessage(group.id, { kind: "system" }, "已暂停，回复以继续", [], {
        rootSequence: thread.rootSequence,
        handoffs: answer.handoffs,
      });
      await options.changed();
      return;
    }
    await dispatch(group, thread.rootSequence, thread.threadId, text, mentionBotIds);
  }

  async function resolveMembers(botIds: string[]): Promise<AgentBotRecord[]> {
    const bots = await options.readBots();
    const members: AgentBotRecord[] = [];
    for (const botId of new Set(botIds)) {
      const bot = bots.find((item) => item.id === botId);
      if (!bot) throw new Error(`agent-bot 群聊成员不存在：${botId}`);
      members.push(bot);
    }
    if (members.length < 2) throw new Error("agent-bot 群聊至少需要 2 个 bot");
    return members;
  }

  const service: IAgentBotGroupService = {
    listGroups: () => options.store.readGroups(),

    async createGroup(input) {
      const parsed = agentBotGroupSaveInputSchema.parse(input);
      const members = await resolveMembers(parsed.memberBotIds ?? []);
      const now = Date.now();
      const group: AgentBotGroupRecord = {
        id: `group-${randomUUID()}`,
        name: parsed.name,
        memberBotIds: members.map((bot) => bot.id),
        workspacePath: parsed.workspacePath ?? null,
        workspaceIdentity: parsed.workspaceIdentity ?? null,
        unread: false,
        threads: [],
        homeThreadPinned: false,
        replyTarget: null,
        createdAt: now,
        updatedAt: now,
      };
      await options.store.updateGroups((groups) => [...groups, group]);
      for (const member of members) await insertMemberChat(member, group);
      await options.changed();
      return group;
    },

    async updateGroup(id, input) {
      const parsed = agentBotGroupSaveInputSchema.partial().parse(input);
      const bots = await options.readBots();
      const groups = await options.store.updateGroups((items) =>
        items.map((group) => {
          if (group.id !== id) return group;
          const memberBotIds = parsed.memberBotIds
            ? [...new Set(parsed.memberBotIds)]
            : group.memberBotIds;
          for (const botId of memberBotIds) {
            if (!bots.some((bot) => bot.id === botId)) {
              throw new Error(`agent-bot 群聊成员不存在：${botId}`);
            }
          }
          if (memberBotIds.length < 2) throw new Error("agent-bot 群聊至少需要 2 个 bot");
          return {
            ...group,
            ...(parsed.name !== undefined ? { name: parsed.name } : {}),
            memberBotIds,
            // 默认回复目标被移出群时回落为「仅在被提及时」，不再唤醒已离开的成员。
            replyTarget:
              group.replyTarget?.kind === "bot" && !memberBotIds.includes(group.replyTarget.botId)
                ? { kind: "mentions" as const }
                : group.replyTarget,
            ...(parsed.workspacePath !== undefined ? { workspacePath: parsed.workspacePath } : {}),
            ...(parsed.workspaceIdentity !== undefined
              ? { workspaceIdentity: parsed.workspaceIdentity }
              : {}),
            updatedAt: Date.now(),
          };
        }),
      );
      const group = groups.find((item) => item.id === id);
      if (!group) throw new Error(`agent-bot 群聊不存在：${id}`);
      for (const botId of group.memberBotIds) {
        const bot = bots.find((item) => item.id === botId);
        if (bot) await insertMemberChat(bot, group);
      }
      await options.changed();
      return group;
    },

    async deleteGroup(id) {
      if (!(await options.store.readGroups()).some((group) => group.id === id)) return;
      await options.store.updateGroups((groups) => groups.filter((group) => group.id !== id));
      await options.store.deleteGroupMessages(id);
      // 成员在群里的会话记录一并删除；它们对应的 task 不删除。
      for (const bot of await options.readBots()) {
        const chats = await options.store.readChats(bot.id);
        if (chats.some((chat) => chat.groupId === id)) {
          await options.store.updateChats(bot.id, (items) =>
            items.filter((chat) => chat.groupId !== id),
          );
        }
      }
      // 这个群发出的、仍在等待回答的 ask 一并取消。
      await options.store.updateAsks((asks) =>
        asks.map((ask) =>
          ask.state === "pending" && ask.from.kind === "group" && ask.from.groupId === id
            ? { ...ask, state: "cancelled" as const, updatedAt: Date.now() }
            : ask,
        ),
      );
      await options.changed();
    },

    postMessage,

    async createThread(id) {
      // 群不存在时直接失败，不产出孤儿话题。
      await requireGroup(id);
      const thread = {
        id: `thread-${randomUUID()}`,
        title: "新话题",
        createdAt: Date.now(),
        pinned: false,
      };
      await options.store.updateGroups((groups) =>
        groups.map((item) =>
          item.id === id
            ? // 只追加自定义话题；主聊天不落库，由读取侧补。
              { ...item, threads: [...item.threads, thread], updatedAt: Date.now() }
            : item,
        ),
      );
      await options.changed();
      return thread;
    },

    async setThreadPinned(id, threadId, pinned) {
      const group = await requireGroup(id);
      // 话题不存在时直接失败，不静默写出一个新话题。
      if (!agentBotGroupThreads(group).some((thread) => thread.id === threadId)) {
        throw new Error(`agent-bot 话题不存在：${threadId}`);
      }
      // 固定不是发言活动，不改群的 updatedAt。
      await options.store.updateGroups((groups) =>
        groups.map((item) => {
          if (item.id !== id) return item;
          if (threadId === AGENT_BOT_HOME_THREAD_ID) {
            return { ...item, homeThreadPinned: pinned };
          }
          return {
            ...item,
            threads: item.threads.map((thread) =>
              thread.id === threadId ? { ...thread, pinned } : thread,
            ),
          };
        }),
      );
      await options.changed();
    },

    async setReplyTarget(id, target) {
      const group = await requireGroup(id);
      if (target?.kind === "bot" && !group.memberBotIds.includes(target.botId)) {
        throw new Error(`agent-bot 回复目标不是群成员：${target.botId}`);
      }
      await options.store.updateGroups((groups) =>
        groups.map((item) =>
          item.id === id ? { ...item, replyTarget: target, updatedAt: Date.now() } : item,
        ),
      );
      await options.changed();
    },

    listMessages: async (id, threadId) => {
      await requireGroup(id);
      const wanted = threadId ?? AGENT_BOT_HOME_THREAD_ID;
      return (await options.store.readGroupMessages(id)).filter(
        (message) => message.threadId === wanted,
      );
    },

    markRead: (id) => touchGroup(id, { unread: false }),
  };

  return { service, onSettle };
}
