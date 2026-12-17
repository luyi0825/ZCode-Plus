import type { AgentBotRecord, ModelSelection } from "@zcode/shared";
import { agentBotGroupThreads } from "@zcode/shared";
import { randomUUID } from "node:crypto";
import type { IZCodeTaskService } from "#src/index.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import {
  AGENT_BOT_UNTITLED_CHAT_TITLE,
  createAgentBotChatService,
  insertChatRecord,
} from "./chatService.js";
import type {
  IAgentBotChatService,
  IAgentBotGroupService,
  IAgentBotMailService,
  IAgentBotRegistryService,
} from "./contract.js";
import { createAgentBotGroupService } from "./groupService.js";
import { createAgentBotMailService } from "./mailService.js";
import {
  createMemoryEvolution,
  resolveEvolution,
  type MemoryTextGenerator,
} from "./memoryEvolution.js";
import { createAgentBotRegistryService, type AgentBotAcpBackendList } from "./registryService.js";
import { AgentBotStore } from "./store.js";
import {
  createAgentBotWake,
  type AgentBotTaskServiceResolver,
  type AgentBotTurnTarget,
} from "./wake.js";

export * from "./contract.js";

export interface AgentBotServicesOptions {
  /** 本 Host 的任务服务。 */
  taskService: IZCodeTaskService;
  /** 远端 workspace 的会话要用它所属 Host 的任务服务；省略时一律用本 Host 的。 */
  resolveTaskService?: AgentBotTaskServiceResolver;
  /** agent-bots 数据目录，即 `<dataBaseDir>/agent-bots`。 */
  dataDir: string;
  /** 按模型注册表补齐模型选择的思考档位（取最高档）；模型没有档位时返回 undefined。 */
  completeModelSelection(selection: ModelSelection): Promise<ModelSelection | undefined>;
  listAcpBackends(): Promise<AgentBotAcpBackendList>;
  /**
   * 宿主单次模型调用（提交消息生成同款端口）：记忆的提取与整理都走这里，
   * 不新建会话、不进会话上下文。
   */
  textGenerator: MemoryTextGenerator;
  /** 任一状态变化后调用，通知客户端重新读取。 */
  broadcastState(): Promise<void>;
}

export interface AgentBotServices {
  registry: IAgentBotRegistryService;
  chat: IAgentBotChatService;
  group: IAgentBotGroupService;
  mail: IAgentBotMailService & { disposeAll(): void };
  /** 重启补投：重新投递仍是 pending 的 ask，并启动记忆整理的定时器。 */
  start(): Promise<void>;
  /** 释放进行中各轮的订阅与整理定时器；应用退出时调用。 */
  dispose(): void;
}

export function createAgentBotServices(options: AgentBotServicesOptions): AgentBotServices {
  const store = new AgentBotStore(options.dataDir);
  const logger = createServiceLogger("agent-bot");
  const changed = () =>
    options.broadcastState().catch((error: unknown) => {
      logger.warn(undefined, "agent-bot 状态广播失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  const requireEnabled = async (): Promise<void> => {
    if (!(await store.readSettings()).enabled) throw new Error("Bot 功能已在设置里关闭");
  };
  const readBot = async (botId: string): Promise<AgentBotRecord | null> =>
    (await store.readBots()).find((bot) => bot.id === botId) ?? null;
  const requireBot = async (botId: string): Promise<AgentBotRecord> => {
    const bot = await readBot(botId);
    if (!bot) throw new Error(`agent-bot 不存在：${botId}`);
    return bot;
  };

  const wake = createAgentBotWake({
    taskService: options.taskService,
    resolveTaskService: options.resolveTaskService,
    homeDir: (botId) => store.homeDir(botId),
    completeModelSelection: options.completeModelSelection,
    logger,
    // 每一轮结束（含用户自己发起的）都交给记忆进化提取；失败已在进化模块里兜底。
    onTurnFinished: async (target, result) => {
      // 顺手给还没起名的会话落标题；失败只影响标题显示，不挡记忆进化。
      void syncChatTitleFromFirstTurn(target);
      if (result.outcome !== "succeeded") return;
      const settings = await store.readSettings();
      if (!settings.enabled) return;
      await memory.onTurnFinished(target.bot, settings, result.text);
    },
    // 每轮开始与结束都记一次会话活动：侧栏子条目的相对时间只认它（docs/agent-bot-design.md §8.2）。
    // 记录失败只影响时间显示，不能变成未处理的 rejection。
    onTurnActivity: (target) => {
      void chat.sessions.markActivity(target.bot.id, target.chat.id).catch((error: unknown) => {
        logger.warn(target.chat.taskId ?? undefined, "agent-bot 记录会话活动时间失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    },
  });
  const memory = createMemoryEvolution({
    homeDir: (botId) => store.homeDir(botId),
    textGenerator: options.textGenerator,
    logger,
    onChanged: changed,
  });
  const chat = createAgentBotChatService({
    store,
    wake,
    memory,
    readBot: requireBot,
    requireEnabled,
    changed,
    logger,
  });

  /** 首轮结束后把首条用户消息落成会话标题（§6 与普通任务同一口径）；只补还没起名的会话。 */
  async function syncChatTitleFromFirstTurn(target: AgentBotTurnTarget): Promise<void> {
    try {
      const chats = await store.readChats(target.bot.id);
      const record = chats.find((item) => item.id === target.chat.id);
      // 手动重命名过、主聊天与唤醒时已命名的标题不动。
      if (!record || record.title !== AGENT_BOT_UNTITLED_CHAT_TITLE) return;
      const title = await wake.readSessionFirstUserMessage(target);
      if (!title) return;
      await chat.service.renameChat(target.bot.id, target.chat.id, title);
    } catch (error) {
      logger.warn(target.chat.taskId ?? undefined, "agent-bot 会话自动命名失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const mail = createAgentBotMailService({
    store,
    sessions: chat.sessions,
    wake,
    readBot,
    readBots: () => store.readBots(),
    requireEnabled,
    changed,
    logger,
    groups: { onSettle: (ask, text, answered) => group.onSettle(ask, text, answered) },
  });
  const group = createAgentBotGroupService({
    store,
    sessions: chat.sessions,
    readBots: () => store.readBots(),
    changed,
    logger,
    deliverToMember: async ({ group: target, toBotId, rootSequence, threadId, text }) => {
      // 成员按「群 + 话题」各有一个群会话；新话题里首次被唤醒时才创建（全新上下文）。
      let chat = (await store.readChats(toBotId)).find(
        (item) =>
          item.kind === "group" &&
          item.groupId === target.id &&
          (item.groupThreadId ?? "home") === threadId,
      );
      if (!chat) {
        const threadTitle = agentBotGroupThreads(target).find((item) => item.id === threadId)?.title;
        chat = await insertChatRecord(store, await requireBot(toBotId), {
          id: `chat-${randomUUID()}`,
          kind: "group",
          groupId: target.id,
          groupThreadId: threadId === "home" ? null : threadId,
          title:
            threadId === "home" || !threadTitle ? target.name : `${target.name} / ${threadTitle}`,
          unread: false,
        });
      }
      // ask id 交给群服务，用来把工作中的占位消息结算为回答。
      const delivered = await mail.deliverFromGroup({
        groupId: target.id,
        groupName: target.name,
        toBotId,
        chatId: chat.id,
        rootSequence,
        threadId,
        text,
      });
      return delivered.id;
    },
  });
  const registry = createAgentBotRegistryService({
    store,
    listAcpBackends: options.listAcpBackends,
    changed,
  });

  /** 记忆整理的到点巡检；到频率且这台 Bot 空闲（没有进行中的轮、没有待答复的 ask）才动手。 */
  async function runDueTidyUps(): Promise<void> {
    const settings = await store.readSettings();
    if (!settings.enabled) return;
    for (const bot of await store.readBots()) {
      const resolved = resolveEvolution(bot, settings);
      if (!resolved.enabled) continue;
      if (!(await memory.isTidyDue(bot.id, resolved.frequency))) continue;
      const chats = await store.readChats(bot.id);
      const busy =
        chats.some((chat) => wake.isSessionRunning({ bot, chat })) ||
        (await store.readAsks()).some((ask) => ask.toBotId === bot.id && ask.state === "pending");
      if (busy) continue;
      // 单个 Bot 的失败不拦别的 Bot；失败计数与自动暂停在整理模块里。
      await memory.tidyUp(bot, settings, false).catch(() => {});
    }
  }

  let memoryTimer: ReturnType<typeof setInterval> | null = null;

  return {
    registry,
    chat: chat.service,
    group: group.service,
    // disposeAll 让服务集合退出时的统一清理能找到这里。
    mail: Object.assign(mail.service, { disposeAll: () => wake.dispose() }),
    start: async () => {
      await mail.start();
      // 巡检间隔远小于最细的频率（每小时），到点判断交给 isTidyDue。
      memoryTimer = setInterval(() => {
        void runDueTidyUps().catch((error: unknown) => {
          logger.warn(undefined, "agent-bot 记忆整理巡检失败", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }, 60_000);
    },
    dispose: () => {
      if (memoryTimer) clearInterval(memoryTimer);
      memoryTimer = null;
      wake.dispose();
    },
  };
}
