import type {
  AgentBotAskRecord,
  AgentBotMailRecord,
  AgentBotSendMailInput,
  AgentBotToolRequest,
  AgentBotToolResponse,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

export interface IAgentBotMailService {
  /** 以用户身份发邮件；chatId 省略时落到目标 bot 的 Home Chat。 */
  send(input: AgentBotSendMailInput): Promise<AgentBotMailRecord>;
  /** 收件箱，新的在前。 */
  inbox(botId: string): Promise<AgentBotMailRecord[]>;
  /** botId 省略时返回所有 ask，新的在前。 */
  listAsks(botId?: string): Promise<AgentBotAskRecord[]>;
  cancelAsk(askId: string): Promise<void>;
  /** mailIds 省略时把该 bot 的邮件全部标为已读。 */
  markRead(botId: string, mailIds?: string[]): Promise<void>;
  /** 处理 CLI 转交的 send_to_bot 调用；发件方按请求里的 sessionId 对应的会话确定。 */
  handleToolRequest(request: AgentBotToolRequest): Promise<AgentBotToolResponse>;
}
export const IAgentBotMailService = createServiceDescriptor<IAgentBotMailService>(
  ServiceChannels.AgentBotMail,
);
