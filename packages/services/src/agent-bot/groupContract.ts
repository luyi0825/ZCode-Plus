import type {
  AgentBotGroupMessage,
  AgentBotGroupRecord,
  AgentBotGroupReplyTarget,
  AgentBotGroupSaveInput,
  AgentBotGroupThread,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

export interface IAgentBotGroupService {
  listGroups(): Promise<AgentBotGroupRecord[]>;
  createGroup(input: AgentBotGroupSaveInput): Promise<AgentBotGroupRecord>;
  updateGroup(id: string, input: Partial<AgentBotGroupSaveInput>): Promise<AgentBotGroupRecord>;
  deleteGroup(id: string): Promise<void>;
  /**
   * 用户在群里发言：文本里 @ 了谁就唤醒谁，再与群的回复目标取并集；
   * threadId 缺省为主聊天。用户文本原样入记录，不自动补 @。
   */
  postMessage(id: string, text: string, options?: { threadId?: string }): Promise<void>;
  /** 新建话题（空消息流）；成员首次被唤醒时才建该话题的群会话。 */
  createThread(id: string): Promise<AgentBotGroupThread>;
  /** 固定 / 取消固定话题；主聊天与自定义话题都支持，固定的话题在 tab 条排最前。 */
  setThreadPinned(id: string, threadId: string, pinned: boolean): Promise<void>;
  /** 谁来回复这个群的消息；null 恢复默认（第一个成员）。 */
  setReplyTarget(id: string, target: AgentBotGroupReplyTarget | null): Promise<void>;
  /** 按话题读取消息；缺省为主聊天。 */
  listMessages(id: string, threadId?: string): Promise<AgentBotGroupMessage[]>;
  markRead(id: string): Promise<void>;
}
export const IAgentBotGroupService = createServiceDescriptor<IAgentBotGroupService>(
  ServiceChannels.AgentBotGroup,
);
