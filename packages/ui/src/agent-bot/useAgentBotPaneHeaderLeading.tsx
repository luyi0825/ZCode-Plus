// 分屏右栏标题栏里的 Bot 头像（docs/agent-bot-design.md §8.5）：按会话 id 反查所属 Bot。
// 头像取自界面快照而不是存进 pane binding：Bot 改了头像，右栏跟着变，不用随分屏布局另存一份。
import { useCallback, type ReactNode } from "react";
import { AgentBotAvatar } from "@/agent-bot/AgentBotAvatar.js";
import { useAgentBotStore } from "@/agent-bot/agentBotStore.js";

/** 返回「会话 id → 头像节点」的构造器；会话不属于任何 Bot 时返回 null（右栏标题栏不显示头像）。 */
export function useAgentBotPaneHeaderLeading(): (sessionId: string) => ReactNode {
  const chats = useAgentBotStore((state) => state.chats);
  const bots = useAgentBotStore((state) => state.bots);
  return useCallback(
    (sessionId: string) => {
      const chat = chats.find((item) => item.taskId === sessionId);
      const bot = chat ? bots.find((item) => item.id === chat.botId) : undefined;
      return bot ? (
        <AgentBotAvatar name={bot.name} avatar={bot.avatar} className="size-4 rounded" />
      ) : null;
    },
    [chats, bots],
  );
}
