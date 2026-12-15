import { randomUUID } from "node:crypto";
import {
  AGENT_BOT_ASK_MAX_DELIVERIES,
  AGENT_BOT_ASK_WINDOW_MS,
  agentBotSendMailInputSchema,
  agentBotToolRequestSchema,
  type AgentBotAskRecord,
  type AgentBotAskState,
  type AgentBotChatRecord,
  type AgentBotMailRecord,
  type AgentBotRecord,
  type AgentBotSendMailInput,
  type AgentBotSender,
} from "@zcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { readSoulOrEmpty, readSoulPurpose } from "./botHome.js";
import { buildWakePrompt } from "./brief.js";
import { HOME_CHAT_ID, type AgentBotChatSessionPort } from "./chatService.js";
import type { IAgentBotMailService } from "./mailContract.js";
import type { AgentBotStore } from "./store.js";
import type { AgentBotTurnResult, AgentBotWake } from "./wake.js";

/** 群聊派发的邮件用 threadId 记住回答要挂到哪条根消息、哪个话题，重启补投之后也能据此归位。 */
export function groupThreadId(
  groupId: string,
  rootSequence: number,
  threadId: string = "home",
): string {
  return `group:${groupId}:${threadId}:${rootSequence}`;
}

export function parseGroupThreadId(
  threadId: string,
): { groupId: string; threadId: string; rootSequence: number } | null {
  // 旧格式没有话题段，一律归主聊天。
  const legacy = /^group:([^:]+):(\d+)$/.exec(threadId);
  if (legacy) return { groupId: legacy[1] ?? "", threadId: "home", rootSequence: Number(legacy[2]) };
  const match = /^group:([^:]+):([^:]+):(\d+)$/.exec(threadId);
  return match
    ? { groupId: match[1] ?? "", threadId: match[2] ?? "home", rootSequence: Number(match[3]) }
    : null;
}

function newMailId(): string {
  return `mail-${randomUUID()}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface AgentBotMailServiceOptions {
  store: AgentBotStore;
  sessions: AgentBotChatSessionPort;
  wake: AgentBotWake;
  readBot(botId: string): Promise<AgentBotRecord | null>;
  readBots(): Promise<AgentBotRecord[]>;
  requireEnabled(): Promise<void>;
  changed(): Promise<void>;
  /** 发送方是群聊时，成员的投递终态交给群聊结算（answered 或失败）。 */
  groups: { onSettle(ask: AgentBotAskRecord, text: string, answered: boolean): Promise<void> };
  logger: ServiceLogger;
}

export function createAgentBotMailService(options: AgentBotMailServiceOptions): {
  service: IAgentBotMailService;
  /** 群聊对被 @ 成员派活：与邮件走同一条唤醒流程，发送方是这个群；threadId 决定回答落回哪个话题。 */
  deliverFromGroup(params: {
    groupId: string;
    groupName: string;
    toBotId: string;
    chatId: string;
    rootSequence: number;
    /** 所属话题；缺省主聊天。 */
    threadId?: string;
    text: string;
  }): Promise<AgentBotMailRecord>;
  /** 重启补投：重新投递仍是 pending 的 ask。 */
  start(): Promise<void>;
} {
  // 本进程里仍在进行中的投递；ask 被取消或过期时据此停止跟踪那一轮。
  const delivering = new Map<string, { taskId: string; traceId: string }>();

  function isPendingWithinWindow(ask: AgentBotAskRecord, now: number): boolean {
    return ask.state === "pending" && now - ask.createdAt < AGENT_BOT_ASK_WINDOW_MS;
  }

  function stopDelivering(askId: string): void {
    const delivery = delivering.get(askId);
    if (!delivery) return;
    delivering.delete(askId);
    options.wake.cancelTurn(delivery.taskId, delivery.traceId);
  }

  async function senderName(from: AgentBotSender): Promise<string> {
    if (from.kind === "user") return "所有者";
    if (from.kind === "group") {
      const group = (await options.store.readGroups()).find((item) => item.id === from.groupId);
      return `群聊「${group?.name ?? from.groupId}」`;
    }
    return (await options.readBot(from.botId))?.name ?? from.botId;
  }

  /** 超过等待窗口仍是 pending 的 ask 记为已过期。 */
  async function expireStaleAsks(): Promise<void> {
    const now = Date.now();
    const staleIds = new Set(
      (await options.store.readAsks())
        .filter((ask) => ask.state === "pending" && !isPendingWithinWindow(ask, now))
        .map((ask) => ask.id),
    );
    if (staleIds.size === 0) return;
    for (const askId of staleIds) stopDelivering(askId);
    await options.store.updateAsks((asks) =>
      asks.map((ask) =>
        staleIds.has(ask.id) ? { ...ask, state: "expired" as const, updatedAt: now } : ask,
      ),
    );
    await options.changed();
  }

  /** 只迁移仍是 pending 的 ask；没有发生迁移时返回 null。 */
  async function patchAsk(
    askId: string,
    state: AgentBotAskState,
    extra: Partial<AgentBotAskRecord> = {},
  ): Promise<AgentBotAskRecord | null> {
    const current = (await options.store.readAsks()).find((ask) => ask.id === askId);
    if (!current || current.state !== "pending") return null;
    const now = Date.now();
    let transitioned = false;
    const asks = await options.store.updateAsks((items) =>
      items.map((ask) => {
        if (ask.id !== askId || ask.state !== "pending") return ask;
        transitioned = true;
        return { ...ask, ...extra, state, updatedAt: now };
      }),
    );
    return transitioned ? (asks.find((ask) => ask.id === askId) ?? null) : null;
  }

  /** 终态结算；取消或过期之后到达的终态不再产生回信。 */
  async function settleAsk(askId: string, result: AgentBotTurnResult): Promise<void> {
    let state: AgentBotAskState = "unanswered";
    if (result.outcome === "failed") state = "failed";
    else if (result.text) state = "answered";
    const ask = await patchAsk(askId, state);
    if (!ask) return;
    await options.changed();
    await notifySender(ask, result.text);
  }

  /** 真正打断会话里正在跑的那一轮；打断失败不阻断取消流程。 */
  async function stopChatTurn(ask: AgentBotAskRecord): Promise<void> {
    const bot = await options.readBot(ask.toBotId);
    if (!bot) return;
    try {
      const chat = await options.sessions.readChat(ask.toBotId, ask.chatId);
      await options.wake.stopTurn({ bot, chat });
    } catch (error) {
      options.logger.warn(ask.id, "agent-bot 打断会话生成失败", { error: errorMessage(error) });
    }
  }

  /** 群聊里被停止的这一轮：占位消息原地转为「已停止」，不再等它跑完。 */
  async function stopGroupPlaceholder(ask: AgentBotAskRecord): Promise<void> {
    if (ask.from.kind !== "group") return;
    const messages = await options.store.readGroupMessages(ask.from.groupId);
    const placeholder = messages.find(
      (message) => message.askId === ask.id && message.status === "working",
    );
    if (!placeholder) return;
    await options.store.updateGroupMessage(ask.from.groupId, placeholder.sequence, {
      status: "cancelled",
    });
  }

  async function notifySender(ask: AgentBotAskRecord, text: string): Promise<void> {
    // 用户发起的邮件没有回信去处，结果直接在目标会话里看。
    if (ask.from.kind === "user") return;
    if (ask.from.kind === "group") {
      await options.groups.onSettle(ask, text, ask.state === "answered");
      return;
    }
    const sender = await options.readBot(ask.from.botId);
    if (!sender || !sender.enabled) return;
    const targetName = (await options.readBot(ask.toBotId))?.name ?? ask.toBotId;
    const record = {
      id: newMailId(),
      threadId: ask.threadId,
      replyToId: ask.id,
      from: { kind: "bot" as const, botId: ask.toBotId, chatId: ask.chatId },
      toBotId: sender.id,
      read: false,
      createdAt: Date.now(),
    };
    if (ask.state !== "answered") {
      // status 永不唤醒，只落盘。
      await options.store.writeMail({
        ...record,
        type: "status" as const,
        subject: ask.subject,
        body:
          ask.state === "unanswered"
            ? `「${targetName}」处理「${ask.subject}」时没有给出回答。`
            : `「${targetName}」处理「${ask.subject}」失败。`,
      });
      await options.changed();
      return;
    }
    const reply = await options.store.writeMail({
      ...record,
      type: "answer" as const,
      subject: `回复：${ask.subject}`,
      body: text,
    });
    await options.changed();
    const chat = await options.sessions.readChat(sender.id, ask.from.chatId);
    if (chat.archived) return;
    try {
      await options.requireEnabled();
      const targetChat = await options.sessions.ensureChatSession(sender, chat);
      const prompt = buildWakePrompt({
        type: "answer",
        senderName: targetName,
        subject: reply.subject,
        body: text,
      });
      await options.wake.runTurn({ bot: sender, chat: targetChat }, prompt).result;
    } catch (error) {
      options.logger.warn(undefined, "agent-bot 回信未能唤醒发送方会话", {
        askId: ask.id,
        chatId: chat.id,
        error: errorMessage(error),
      });
    }
  }

  /** 唤醒目标会话并等待这一轮结束；任何失败都结算为 failed。 */
  async function dispatchAsk(askId: string): Promise<void> {
    const ask = (await options.store.readAsks()).find((item) => item.id === askId);
    if (!ask || ask.state !== "pending") return;
    try {
      const bot = await options.readBot(ask.toBotId);
      const mail = await options.store.readMail(ask.toBotId, ask.id);
      if (!bot || !bot.enabled) throw new Error(`目标 bot 不可用：${ask.toBotId}`);
      if (!mail) throw new Error("邮件记录不存在");
      await options.requireEnabled();
      const existingChat = await options.sessions.readChat(bot.id, ask.chatId);
      const chat = await options.sessions.ensureChatSession(bot, existingChat);
      if (!chat.taskId) throw new Error("agent-bot 会话尚未创建");
      const prompt = buildWakePrompt({
        type: ask.type,
        senderName: await senderName(ask.from),
        subject: mail.subject,
        body: mail.body,
      });
      const turn = options.wake.runTurn({ bot, chat }, prompt);
      delivering.set(askId, { taskId: chat.taskId, traceId: turn.traceId });
      try {
        await settleAsk(askId, await turn.result);
      } finally {
        delivering.delete(askId);
      }
      // 这一轮是会话的第一条输入，标题会被自动生成成邮件内容；会话是这次唤醒新建的才改回来。
      if (!existingChat.taskId) await options.wake.renameSession({ bot, chat });
    } catch (error) {
      options.logger.warn(ask.id, "agent-bot 唤醒失败", { error: errorMessage(error) });
      await settleAsk(askId, { outcome: "failed", text: "" });
    }
  }

  /** chatId 指定时必须存在；不指定时落到 Home Chat。 */
  async function resolveTargetChat(
    bot: AgentBotRecord,
    chatId: string | undefined,
  ): Promise<AgentBotChatRecord> {
    const chats = await options.store.readChats(bot.id);
    const chat = chatId
      ? chats.find((item) => item.id === chatId)
      : chats.find((item) => item.kind === "home");
    if (chat) return chat;
    if (chatId) throw new Error(`agent-bot 会话不存在：${bot.id}/${chatId}`);
    return options.sessions.insertChat(bot, {
      id: HOME_CHAT_ID,
      kind: "home",
      groupId: null,
      title: "主聊天",
      unread: false,
    });
  }

  async function deliver(
    from: AgentBotSender,
    input: AgentBotSendMailInput,
    threadId?: string,
  ): Promise<AgentBotMailRecord> {
    await options.requireEnabled();
    const bot = await options.readBot(input.toBotId);
    if (!bot || !bot.enabled) throw new Error(`目标 bot 不可用：${input.toBotId}`);
    const now = Date.now();
    const mailId = newMailId();
    const thread = threadId ?? mailId;
    const type = input.type;
    const record = {
      id: mailId,
      threadId: thread,
      replyToId: null,
      from,
      toBotId: bot.id,
      subject: input.subject,
      body: input.body,
      read: false,
      createdAt: now,
    };
    // status 只落盘：不建会话，也不追加输入。
    if (type === "status") {
      const mail = await options.store.writeMail({ ...record, type });
      await options.changed();
      return mail;
    }
    const chat = await resolveTargetChat(bot, input.chatId);
    // 防循环判断与登记 ask 放在同一把锁里，两封并发的邮件无法互相绕过门禁。
    await options.store.updateAsks((asks) => {
      if (from.kind === "bot") {
        const blocking = asks.find(
          (ask) =>
            ask.from.kind === "bot" &&
            ask.from.botId === bot.id &&
            ask.toBotId === from.botId &&
            isPendingWithinWindow(ask, now),
        );
        if (blocking) {
          throw new Error(
            `「${bot.name}」正在等你回答它发来的「${blocking.subject}」，请先回答那一封。`,
          );
        }
      }
      const ask: AgentBotAskRecord = {
        id: mailId,
        threadId: thread,
        from,
        toBotId: bot.id,
        chatId: chat.id,
        type,
        subject: input.subject,
        state: "pending",
        attempts: 1,
        createdAt: now,
        updatedAt: now,
      };
      return [...asks, ask];
    });
    let mail: AgentBotMailRecord;
    try {
      mail = await options.store.writeMail({ ...record, type });
    } catch (error) {
      await settleAsk(mailId, { outcome: "failed", text: "" });
      throw error;
    }
    await options.changed();
    void dispatchAsk(mailId);
    return mail;
  }

  async function start(): Promise<void> {
    await expireStaleAsks();
    if (!(await options.store.readSettings()).enabled) return;
    const pending = (await options.store.readAsks()).filter((ask) => ask.state === "pending");
    for (const ask of pending) {
      if (ask.attempts >= AGENT_BOT_ASK_MAX_DELIVERIES) {
        await patchAsk(ask.id, "expired");
        continue;
      }
      // 投递次数先落盘再发送：重启会丢掉终态订阅，补投后再次中断也不会超过上限。
      await patchAsk(ask.id, "pending", { attempts: ask.attempts + 1 });
      void dispatchAsk(ask.id);
    }
    await options.changed();
  }

  async function describeAvailableBots(bots: AgentBotRecord[], name: string): Promise<string> {
    const lines = await Promise.all(
      bots
        .filter((bot) => bot.enabled)
        .map(async (bot) => {
          const purpose = readSoulPurpose(await readSoulOrEmpty(options.store.homeDir(bot.id)));
          return purpose ? `「${bot.name}」：${purpose}` : `「${bot.name}」`;
        }),
    );
    return `没有名为「${name}」的可用 bot。可用：${lines.join("；") || "无"}`;
  }

  const service: IAgentBotMailService = {
    send: (input) => deliver({ kind: "user" }, agentBotSendMailInputSchema.parse(input)),

    inbox: (botId) => options.store.listMail(botId),

    async listAsks(botId) {
      await expireStaleAsks();
      const asks = await options.store.readAsks();
      return asks
        .filter(
          (ask) =>
            !botId ||
            ask.toBotId === botId ||
            (ask.from.kind === "bot" && ask.from.botId === botId),
        )
        .toSorted((left, right) => right.createdAt - left.createdAt);
    },

    async cancelAsk(askId) {
      const ask = (await options.store.readAsks()).find((item) => item.id === askId);
      if (!ask) return;
      // 先标记取消：之后到达的终态就再也改不动它；ask 已结算时这一步是空操作。
      await patchAsk(askId, "cancelled");
      stopDelivering(askId);
      // 取消只停跟踪；会话里那一轮要真正停下来得打断生成，否则它会一直跑完。
      await stopChatTurn(ask);
      await stopGroupPlaceholder(ask);
      await options.changed();
    },

    async markRead(botId, mailIds) {
      const targets = (await options.store.listMail(botId)).filter(
        (mail) => !mail.read && (!mailIds || mailIds.includes(mail.id)),
      );
      for (const mail of targets) {
        await options.store.updateMail(botId, mail.id, (item) => ({ ...item, read: true }));
      }
      if (targets.length > 0) await options.changed();
    },

    async handleToolRequest(request) {
      const parsed = agentBotToolRequestSchema.safeParse(request);
      if (!parsed.success) return { ok: false, error: "send_to_bot 的入参不合法。" };
      const { sessionId, input } = parsed.data;
      const chat = await options.sessions.findByTaskId(sessionId);
      if (!chat) return { ok: false, error: "当前会话不是 bot 会话，不能发送 bot 邮件。" };
      const bots = await options.readBots();
      const target = bots.find((bot) => bot.name.toLowerCase() === input.to.toLowerCase());
      if (!target) return { ok: false, error: await describeAvailableBots(bots, input.to) };
      try {
        // 调用方由 Host 按会话绑定确定，模型只能提供收件人与正文。
        const mail = await deliver(
          { kind: "bot", botId: chat.botId, chatId: chat.id },
          {
            toBotId: target.id,
            type: input.type,
            subject: input.subject,
            body: input.body,
          },
        );
        return { ok: true, mailId: mail.id };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
  };

  return {
    service,
    deliverFromGroup: (params) =>
      deliver(
        { kind: "group", groupId: params.groupId },
        {
          toBotId: params.toBotId,
          chatId: params.chatId,
          type: "question",
          subject: `群聊「${params.groupName}」`,
          body: params.text,
        },
        groupThreadId(params.groupId, params.rootSequence, params.threadId),
      ),
    start,
  };
}
