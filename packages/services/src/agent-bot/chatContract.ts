import type { AgentBotChatRecord } from "@zcode/shared";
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
  /** 标记为已读：清掉这个 bot 全部会话的未读。 */
  markAllRead(botId: string): Promise<void>;
  /** 标记为未读：标在最近一条未归档会话上，未读点因此回到 BOT 行。 */
  markUnread(botId: string): Promise<void>;
  /** 按会话对应的 task 反查，用于判断当前打开的是不是 bot 会话。 */
  findByTaskId(taskId: string): Promise<AgentBotChatRecord | null>;
}
export const IAgentBotChatService = createServiceDescriptor<IAgentBotChatService>(
  ServiceChannels.AgentBotChat,
);
