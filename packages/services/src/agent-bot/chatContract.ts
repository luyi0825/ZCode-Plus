import type { AgentBotChatColor, AgentBotChatRecord, AgentBotMemoryState } from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

export interface IAgentBotChatService {
  /** botId 省略时返回所有 bot 的会话。 */
  listChats(botId?: string): Promise<AgentBotChatRecord[]>;
  /** 打开会话并清除未读；会话尚未创建时先创建，并发送带人格的开场一轮。 */
  openChat(botId: string, chatId: string): Promise<AgentBotChatRecord>;
  /** 只登记一条新会话，不创建 task；首次打开时才创建。 */
  createChat(botId: string, title?: string): Promise<AgentBotChatRecord>;
  archiveChat(botId: string, chatId: string): Promise<void>;
  renameChat(botId: string, chatId: string, title: string): Promise<void>;
  setPinned(botId: string, chatId: string, pinned: boolean): Promise<void>;
  /** 按会话标记未读/已读；BOT 行级入口是 markUnread / markAllRead，两者不要混用。 */
  setChatUnread(botId: string, chatId: string, unread: boolean): Promise<void>;
  /** 设置会话的颜色标记；null 清除。 */
  setColor(botId: string, chatId: string, color: AgentBotChatColor | null): Promise<void>;
  /** 标记为已读：清掉这个 bot 全部会话的未读。 */
  markAllRead(botId: string): Promise<void>;
  /** 标记为未读：标在最近一条未归档会话上，未读点因此回到 BOT 行。 */
  markUnread(botId: string): Promise<void>;
  /** 按会话对应的 task 反查，用于判断当前打开的是不是 bot 会话。 */
  findByTaskId(taskId: string): Promise<AgentBotChatRecord | null>;
  /** 记忆卡的全部事实：条数、最近更新、记忆行、整理状态与记忆目录（§8.6）。 */
  memoryState(botId: string): Promise<AgentBotMemoryState>;
  /** 立即进化：立刻做一次记忆整理（与定时整理同一个动作）；进化没开的 Bot 会报错。 */
  evolveMemoryNow(botId: string): Promise<void>;
}
export const IAgentBotChatService = createServiceDescriptor<IAgentBotChatService>(
  ServiceChannels.AgentBotChat,
);
