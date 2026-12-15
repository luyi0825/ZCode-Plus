import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import {
  ACP_AGENT_CATALOG,
  agentBotSaveInputSchema,
  type AgentBotBackend,
  type AgentBotBackendOption,
  type AgentBotListItem,
  type AgentBotRecord,
} from "@zcode/shared";
import {
  initBotHome,
  readSoul,
  readSoulOrEmpty,
  readSoulPurpose,
  replaceSoulPurpose,
  writeBotIdentity,
  writeSoul,
  syncAgentsFile,
} from "./botHome.js";
import { HOME_CHAT_ID, insertChatRecord } from "./chatService.js";
import type { IAgentBotRegistryService } from "./registryContract.js";
import type { AgentBotStore } from "./store.js";

/** 受控注册表里的 ACP 后端：内置目录加用户注册条目，以及停用名单。 */
export interface AgentBotAcpBackendList {
  agents: { id: string; displayName: string }[];
  disabledIds: string[];
}

export interface AgentBotRegistryServiceOptions {
  store: AgentBotStore;
  listAcpBackends(): Promise<AgentBotAcpBackendList>;
  changed(): Promise<void>;
}

export function createAgentBotRegistryService(
  options: AgentBotRegistryServiceOptions,
): IAgentBotRegistryService {
  const { store } = options;

  async function requireBot(id: string): Promise<AgentBotRecord> {
    const bot = (await store.readBots()).find((item) => item.id === id);
    if (!bot) throw new Error(`agent-bot 不存在：${id}`);
    return bot;
  }

  /** send_to_bot 按名称寻址，名称重复会让收件人有歧义。 */
  async function assertNameAvailable(name: string, exceptId: string): Promise<void> {
    const taken = (await store.readBots()).some(
      (bot) => bot.id !== exceptId && bot.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new Error(`名称「${name}」已被其他 bot 使用`);
  }

  async function assertBackendKnown(backend: AgentBotBackend): Promise<void> {
    if (backend.kind !== "acp") return;
    const { agents } = await options.listAcpBackends();
    if (!agents.some((agent) => agent.id === backend.agentBackendId)) {
      throw new Error(`未知的 ACP 智能体「${backend.agentBackendId}」`);
    }
  }

  async function patchBot(id: string, patch: Partial<AgentBotRecord>): Promise<AgentBotRecord> {
    const bots = await store.updateBots((items) =>
      items.map((bot) => (bot.id === id ? { ...bot, ...patch, updatedAt: Date.now() } : bot)),
    );
    return bots.find((bot) => bot.id === id)!;
  }

  return {
    async list(): Promise<AgentBotListItem[]> {
      const [bots, asks] = await Promise.all([store.readBots(), store.readAsks()]);
      const pending = asks.filter((ask) => ask.state === "pending");
      return Promise.all(
        bots.map(async (bot) => ({
          ...bot,
          description: readSoulPurpose(await readSoulOrEmpty(store.homeDir(bot.id))),
          chatCount: (await store.readChats(bot.id)).filter((chat) => !chat.archived).length,
          waitingAskCount: pending.filter(
            (ask) => ask.from.kind === "bot" && ask.from.botId === bot.id,
          ).length,
          incomingAskCount: pending.filter((ask) => ask.toBotId === bot.id).length,
        })),
      );
    },

    get: async (id) => (await store.readBots()).find((bot) => bot.id === id) ?? null,

    async create(input) {
      const parsed = agentBotSaveInputSchema.parse(input);
      const backend = parsed.backend ?? (await store.readSettings()).defaultBackend;
      await assertBackendKnown(backend);
      await assertNameAvailable(parsed.name, "");
      const now = Date.now();
      const bot: AgentBotRecord = {
        id: `bot-${randomUUID()}`,
        name: parsed.name,
        enabled: parsed.enabled ?? true,
        avatar: parsed.avatar ?? null,
        backend,
        modelSelection: parsed.modelSelection ?? null,
        acpModelId: parsed.acpModelId ?? null,
        thoughtLevel: parsed.thoughtLevel ?? null,
        skills: parsed.skills ?? [],
        mcpServers: parsed.mcpServers ?? [],
        autoMemoryEvolution: parsed.autoMemoryEvolution ?? null,
        evolutionFrequency: parsed.evolutionFrequency ?? null,
        workspacePath: parsed.workspacePath ?? null,
        workspaceIdentity: parsed.workspaceIdentity ?? null,
        createdAt: now,
        updatedAt: now,
      };
      // 先建 home：home 建不出来就不登记这个 bot。
      await initBotHome(store.homeDir(bot.id), bot, parsed.purpose);
      await store.updateBots((bots) => [...bots, bot]);
      await insertChatRecord(store, bot, {
        id: HOME_CHAT_ID,
        kind: "home",
        groupId: null,
        title: "主聊天",
        unread: false,
      });
      await options.changed();
      return bot;
    },

    async update(id, input) {
      const parsed = agentBotSaveInputSchema.partial().parse(input);
      await requireBot(id);
      if (parsed.name !== undefined) await assertNameAvailable(parsed.name, id);
      if (parsed.backend) await assertBackendKnown(parsed.backend);
      const homeDir = store.homeDir(id);
      // 使命不是记录字段，只写进 SOUL.md。
      const { purpose, ...patch } = parsed;
      // 先改 SOUL.md：它失败时不留下「记录已改、人格没改」的半截状态。
      if (purpose !== undefined) {
        await writeSoul(homeDir, replaceSoulPurpose(await readSoulOrEmpty(homeDir), purpose));
      }
      const bot = await patchBot(id, patch);
      if (parsed.name !== undefined || parsed.backend !== undefined) {
        await writeBotIdentity(homeDir, bot);
      }
      await syncAgentsFile(homeDir, bot);
      await options.changed();
      return bot;
    },

    async delete(id, deleteOptions) {
      if (!(await store.readBots()).some((bot) => bot.id === id)) return;
      await store.updateBots((bots) => bots.filter((bot) => bot.id !== id));
      await store.updateAsks((asks) =>
        asks.filter(
          (ask) => ask.toBotId !== id && !(ask.from.kind === "bot" && ask.from.botId === id),
        ),
      );
      await store.deleteMail(id);
      await store.deleteChats(id);
      // 成员因此不足 2 个的群保留下来，消息记录不丢；补齐成员之前它不能再派活。
      await store.updateGroups((groups) =>
        groups.map((group) =>
          group.memberBotIds.includes(id)
            ? {
                ...group,
                memberBotIds: group.memberBotIds.filter((botId) => botId !== id),
                // 默认回复目标被删除时同样回落，不再唤醒已不存在的 bot。
                replyTarget:
                  group.replyTarget?.kind === "bot" && group.replyTarget.botId === id
                    ? { kind: "mentions" as const }
                    : group.replyTarget,
                updatedAt: Date.now(),
              }
            : group,
        ),
      );
      // home 目录里有用户手写的人格与记忆，只在用户确认后删除。
      if (deleteOptions?.deleteHome === true) {
        await rm(store.homeDir(id), { recursive: true, force: true });
      }
      await options.changed();
    },

    async setEnabled(id, enabled) {
      await requireBot(id);
      await patchBot(id, { enabled });
      await options.changed();
    },

    async getHomeDir(id) {
      // 复制路径只要目录，不去读人格文件。
      await requireBot(id);
      return store.homeDir(id);
    },

    async readSoul(id) {
      await requireBot(id);
      const homeDir = store.homeDir(id);
      return { content: await readSoul(homeDir), homeDir };
    },

    async writeSoul(id, content) {
      const bot = await requireBot(id);
      const homeDir = store.homeDir(id);
      await writeSoul(homeDir, content);
      await syncAgentsFile(homeDir, bot);
      await options.changed();
    },

    async listBackendOptions(): Promise<AgentBotBackendOption[]> {
      const { agents, disabledIds } = await options.listAcpBackends();
      const entries = [
        ...ACP_AGENT_CATALOG.map((entry) => ({ id: entry.id, displayName: entry.displayName })),
        ...agents,
      ];
      return [
        {
          backend: { kind: "zcode-cli" },
          label: "ZCode CLI",
          modelIds: [],
          thoughtLevels: [],
        },
        // 模型与思考程度没有静态来源：现有实现要按 workspace 现场探测（listAcpAgentModels），
        // 这里不逐个拉起 agent，也不编造清单。
        ...entries
          .filter((entry) => !disabledIds.includes(entry.id))
          .map((entry) => ({
            backend: { kind: "acp" as const, agentBackendId: entry.id },
            label: entry.displayName,
            modelIds: [],
            thoughtLevels: [],
          })),
      ];
    },

    getSettings: async () => ({ ...(await store.readSettings()), dataDir: store.dataDir }),

    async updateSettings(input) {
      const settings = await store.writeSettings({
        ...(await store.readSettings()),
        ...input,
      });
      await options.changed();
      return settings;
    },
  };
}
