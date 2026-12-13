import type { IAgentBotChatService, IAgentBotRegistryService } from "#src/agent-bot/contract.js";

export async function openBotHomeChatExample(
  registry: IAgentBotRegistryService,
  chats: IAgentBotChatService,
) {
  const bot = await registry.create({ name: "研究助手", purpose: "跟进依赖的安全公告" });
  return chats.openChat(bot.id, "home");
}
