import type { AgentBotRecord, ModelSelection } from "@zcode/shared";
import { agentBotGroupThreads } from "@zcode/shared";
import { randomUUID } from "node:crypto";
import type { IZCodeTaskService } from "#src/index.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { createAgentBotChatService, insertChatRecord } from "./chatService.js";
import type {
  IAgentBotChatService,
  IAgentBotGroupService,
  IAgentBotMailService,
  IAgentBotRegistryService,
} from "./contract.js";
import { createAgentBotGroupService } from "./groupService.js";
import { createAgentBotMailService } from "./mailService.js";
import { createAgentBotRegistryService, type AgentBotAcpBackendList } from "./registryService.js";
import { AgentBotStore } from "./store.js";
import { createAgentBotWake, type AgentBotTaskServiceResolver } from "./wake.js";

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
  /** 任一状态变化后调用，通知客户端重新读取。 */
  broadcastState(): Promise<void>;
}

export interface AgentBotServices {
  registry: IAgentBotRegistryService;
  chat: IAgentBotChatService;
  group: IAgentBotGroupService;
  mail: IAgentBotMailService & { disposeAll(): void };
  /** 重启补投：重新投递仍是 pending 的 ask。 */
  start(): Promise<void>;
  /** 释放进行中各轮的订阅；应用退出时调用。 */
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
  });
  const chat = createAgentBotChatService({
    store,
    wake,
    readBot: requireBot,
    requireEnabled,
    changed,
    logger,
  });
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

  return {
    registry,
    chat: chat.service,
    group: group.service,
    // disposeAll 让服务集合退出时的统一清理能找到这里。
    mail: Object.assign(mail.service, { disposeAll: () => wake.dispose() }),
    start: () => mail.start(),
    dispose: () => wake.dispose(),
  };
}
