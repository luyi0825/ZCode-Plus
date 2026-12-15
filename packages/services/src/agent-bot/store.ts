import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  agentBotAskRecordSchema,
  agentBotChatRecordSchema,
  agentBotGroupMessageSchema,
  agentBotGroupRecordSchema,
  agentBotMailRecordSchema,
  agentBotRecordSchema,
  agentBotSettingsSchema,
  type AgentBotAskRecord,
  type AgentBotChatRecord,
  type AgentBotGroupMessage,
  type AgentBotGroupRecord,
  type AgentBotMailRecord,
  type AgentBotRecord,
  type AgentBotSettings,
} from "@zcode/shared";
import { atomicWritePrivateTextFile, withFileLock } from "@zcode/shared/node";

const botsFileSchema = z.array(agentBotRecordSchema);
const chatsFileSchema = z.array(agentBotChatRecordSchema);
const groupsFileSchema = z.array(agentBotGroupRecordSchema);
const groupMessagesFileSchema = z.array(agentBotGroupMessageSchema);
const asksFileSchema = z.array(agentBotAskRecordSchema);

/** 文件不存在时的默认设置：功能开启，记忆自动进化关闭、每天整理一次，新 bot 预选内置后端。 */
const DEFAULT_SETTINGS: AgentBotSettings = {
  enabled: true,
  autoMemoryEvolution: false,
  evolutionFrequency: "daily",
  evolutionModelSelection: null,
  evolutionThoughtLevel: null,
  defaultBackend: { kind: "zcode-cli" },
};

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function readJson(path: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await atomicWritePrivateTextFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** agent-bot 域全部状态的落盘入口；文件位置见 docs/agent-bot-design.md §3。 */
export class AgentBotStore {
  constructor(readonly dataDir: string) {}

  homeDir(botId: string): string {
    return join(this.dataDir, botId);
  }

  private groupsDir(groupId: string): string {
    return join(this.dataDir, "groups", groupId);
  }

  private async read<T>(path: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
    const raw = await readJson(path);
    return raw === undefined ? fallback : schema.parse(raw);
  }

  /** 锁覆盖完整的读改写；change 抛错时不写盘。 */
  private async update<T>(
    path: string,
    schema: z.ZodType<T>,
    fallback: T,
    change: (current: T) => T,
  ): Promise<T> {
    return withFileLock(path, async () => {
      const next = schema.parse(change(await this.read(path, schema, fallback)));
      await writeJson(path, next);
      return next;
    });
  }

  readBots(): Promise<AgentBotRecord[]> {
    return this.read(join(this.dataDir, "index.json"), botsFileSchema, []);
  }

  updateBots(change: (bots: AgentBotRecord[]) => AgentBotRecord[]): Promise<AgentBotRecord[]> {
    return this.update(join(this.dataDir, "index.json"), botsFileSchema, [], change);
  }

  readSettings(): Promise<AgentBotSettings> {
    return this.read(join(this.dataDir, "settings.json"), agentBotSettingsSchema, DEFAULT_SETTINGS);
  }

  async writeSettings(settings: AgentBotSettings): Promise<AgentBotSettings> {
    const parsed = agentBotSettingsSchema.parse(settings);
    const path = join(this.dataDir, "settings.json");
    await withFileLock(path, () => writeJson(path, parsed));
    return parsed;
  }

  readChats(botId: string): Promise<AgentBotChatRecord[]> {
    return this.read(join(this.homeDir(botId), "chats.json"), chatsFileSchema, []);
  }

  updateChats(
    botId: string,
    change: (chats: AgentBotChatRecord[]) => AgentBotChatRecord[],
  ): Promise<AgentBotChatRecord[]> {
    return this.update(join(this.homeDir(botId), "chats.json"), chatsFileSchema, [], change);
  }

  async deleteChats(botId: string): Promise<void> {
    await rm(join(this.homeDir(botId), "chats.json"), { force: true });
  }

  readGroups(): Promise<AgentBotGroupRecord[]> {
    return this.read(join(this.dataDir, "groups.json"), groupsFileSchema, []);
  }

  updateGroups(
    change: (groups: AgentBotGroupRecord[]) => AgentBotGroupRecord[],
  ): Promise<AgentBotGroupRecord[]> {
    return this.update(join(this.dataDir, "groups.json"), groupsFileSchema, [], change);
  }

  readGroupMessages(groupId: string): Promise<AgentBotGroupMessage[]> {
    return this.read(join(this.groupsDir(groupId), "messages.json"), groupMessagesFileSchema, []);
  }

  /** build 在写锁内收到当前全部消息，用来算下一个序号和接龙次数；返回追加的那条消息。 */
  async appendGroupMessage(
    groupId: string,
    build: (messages: AgentBotGroupMessage[]) => AgentBotGroupMessage,
  ): Promise<AgentBotGroupMessage> {
    const path = join(this.groupsDir(groupId), "messages.json");
    return withFileLock(path, async () => {
      const current = await this.read(path, groupMessagesFileSchema, []);
      const next = groupMessagesFileSchema.parse([...current, build(current)]);
      await writeJson(path, next);
      return next.at(-1)!;
    });
  }

  /** 结算工作中的占位消息：填入回答正文、更新状态或关联 ask；按 sequence 定位，序号不变。 */
  async updateGroupMessage(
    groupId: string,
    sequence: number,
    patch: Partial<Pick<AgentBotGroupMessage, "text" | "status" | "askId" | "mentionBotIds">>,
  ): Promise<void> {
    const path = join(this.groupsDir(groupId), "messages.json");
    return withFileLock(path, async () => {
      const current = await this.read(path, groupMessagesFileSchema, []);
      const next = groupMessagesFileSchema.parse(
        current.map((message) => (message.sequence === sequence ? { ...message, ...patch } : message)),
      );
      await writeJson(path, next);
    });
  }

  async deleteGroupMessages(groupId: string): Promise<void> {
    await rm(this.groupsDir(groupId), { recursive: true, force: true });
  }

  /** 收件箱，新的在前；按收件 bot 分目录，每封邮件一个文件。 */
  async listMail(botId: string): Promise<AgentBotMailRecord[]> {
    const dir = join(this.dataDir, "mail", botId);
    const names = await readdir(dir).catch((error: unknown) => {
      if (isNotFound(error)) return [];
      throw error;
    });
    const mails = await Promise.all(
      names
        .filter((name) => name.endsWith(".json"))
        .map(async (name) => agentBotMailRecordSchema.parse(await readJson(join(dir, name)))),
    );
    return mails.toSorted((left, right) => right.createdAt - left.createdAt);
  }

  async readMail(botId: string, mailId: string): Promise<AgentBotMailRecord | null> {
    const raw = await readJson(join(this.dataDir, "mail", botId, `${mailId}.json`));
    return raw === undefined ? null : agentBotMailRecordSchema.parse(raw);
  }

  /** 幂等：同一 id 已经落盘时返回原记录，不覆盖。 */
  writeMail(mail: AgentBotMailRecord): Promise<AgentBotMailRecord> {
    const path = join(this.dataDir, "mail", mail.toBotId, `${mail.id}.json`);
    return withFileLock(path, async () => {
      const current = await this.read(path, agentBotMailRecordSchema.nullable(), null);
      if (current) return current;
      const parsed = agentBotMailRecordSchema.parse(mail);
      await writeJson(path, parsed);
      return parsed;
    });
  }

  /** 邮件不存在时返回 null，不新建。 */
  updateMail(
    botId: string,
    mailId: string,
    change: (mail: AgentBotMailRecord) => AgentBotMailRecord,
  ): Promise<AgentBotMailRecord | null> {
    const path = join(this.dataDir, "mail", botId, `${mailId}.json`);
    return withFileLock(path, async () => {
      const current = await this.read(path, agentBotMailRecordSchema.nullable(), null);
      if (!current) return null;
      const next = agentBotMailRecordSchema.parse(change(current));
      await writeJson(path, next);
      return next;
    });
  }

  async deleteMail(botId: string): Promise<void> {
    await rm(join(this.dataDir, "mail", botId), { recursive: true, force: true });
  }

  readAsks(): Promise<AgentBotAskRecord[]> {
    return this.read(join(this.dataDir, "asks.json"), asksFileSchema, []);
  }

  updateAsks(
    change: (asks: AgentBotAskRecord[]) => AgentBotAskRecord[],
  ): Promise<AgentBotAskRecord[]> {
    return this.update(join(this.dataDir, "asks.json"), asksFileSchema, [], change);
  }
}
