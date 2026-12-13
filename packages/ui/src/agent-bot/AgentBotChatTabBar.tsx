// Bot 会话上方的 tab 条（docs/agent-bot-design.md §8.5）：列出该 Bot 未隐藏的会话，钉住的排最前。
// 「×」把会话从 tab 条和侧栏一起隐藏（hiddenTabChatIds 两处共用）；固定是服务端事实，经 setPinned 修改。
import { Pin, Plus, X } from "lucide-react";
import { memo, useEffect, useState } from "react";
import type { AgentBotChatRecord } from "@zcode/shared";
import { TID_AGENT_BOT_CHAT_TAB_BAR } from "@zcode/shared/test-ids";
import type { AgentBotChatTabBarProps } from "@/agent-bot/contract.js";
import { useAgentBotSnapshot, useAgentBotStore } from "@/agent-bot/agentBotStore.js";
import { orderAgentBotChats } from "@/agent-bot/agentBotPresentation.js";
import { useCreateAgentBotChat, useOpenAgentBotChat } from "@/agent-bot/useAgentBotActions.js";
import { toast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { cn } from "@/components/lib/utils.js";

const TAB_BUTTON_CLASS =
  "flex size-5 shrink-0 items-center justify-center rounded-sm text-foreground-subtlest outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30";

const AgentBotChatTabBarContent = memo(function AgentBotChatTabBarContent({
  current,
  onOpenDetail,
  onVisibleChange,
}: {
  current: AgentBotChatRecord;
  onOpenDetail(botId: string): void;
  onVisibleChange(visible: boolean): void;
}) {
  const { agentBotChatService } = useServices();
  const { intl } = useZCodeIntl();
  const { chats } = useAgentBotSnapshot();
  const hiddenChatIds = useAgentBotStore((state) => state.hiddenTabChatIds);
  const hideTab = useAgentBotStore((state) => state.hideTab);
  const openChat = useOpenAgentBotChat();
  const createChat = useCreateAgentBotChat();
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const hidden = hiddenChatIds[current.botId] ?? [];
  const visibleChats = orderAgentBotChats(
    chats.filter((chat) => chat.botId === current.botId && !hidden.includes(chat.id)),
  );
  const hasVisibleTabs = visibleChats.length > 0;

  // 宿主按这两次通知为 tab 条让出（或收回）会话区的高度。
  useEffect(() => {
    onVisibleChange(hasVisibleTabs);
  }, [hasVisibleTabs, onVisibleChange]);
  useEffect(() => () => onVisibleChange(false), [onVisibleChange]);

  const closeTab = (target: AgentBotChatRecord) => {
    hideTab(target.botId, target.id);
    if (target.id !== current.id) return;
    // 关掉的是当前会话：切到下一条可见的会话；一条不剩时回到详情页。
    const next = visibleChats.find((chat) => chat.id !== target.id);
    if (next) void openChat(target.botId, next.id);
    else onOpenDetail(target.botId);
  };

  const togglePin = async (chat: AgentBotChatRecord) => {
    try {
      await agentBotChatService.setPinned(chat.botId, chat.id, !chat.pinned);
      toast(
        msg(chat.pinned ? "agentBot.tab.unpinned" : "agentBot.tab.pinned", { title: chat.title }),
      );
    } catch (error) {
      logger.warn("[agent-bot] 固定会话失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  if (!hasVisibleTabs) return null;
  return (
    <div
      role="tablist"
      aria-label={msg("agentBot.tab.label")}
      data-testid={TID_AGENT_BOT_CHAT_TAB_BAR}
      className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-2"
    >
      {visibleChats.map((chat) => {
        const active = chat.id === current.id;
        return (
          <div
            key={chat.id}
            className={cn(
              "group/tab inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md pl-1.5 pr-0.5 text-ui-sm",
              active
                ? "bg-selected text-foreground"
                : "text-foreground-subtle hover:bg-hover hover:text-foreground",
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              title={chat.title}
              onClick={() => void openChat(chat.botId, chat.id)}
              className="h-full min-w-0 max-w-52 truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              {chat.title}
            </button>
            <button
              type="button"
              className={cn(
                TAB_BUTTON_CLASS,
                // 未固定时只在悬停或键盘聚焦时出现，固定后常显，用来区分钉住区。
                chat.pinned
                  ? "text-foreground"
                  : "hidden group-hover/tab:flex group-focus-within/tab:flex",
              )}
              aria-label={msg(chat.pinned ? "agentBot.tab.unpin" : "agentBot.tab.pin")}
              aria-pressed={chat.pinned}
              onClick={() => void togglePin(chat)}
            >
              <Pin className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={TAB_BUTTON_CLASS}
              aria-label={msg("agentBot.tab.close")}
              onClick={() => closeTab(chat)}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="mb-0 ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
        aria-label={msg("agentBot.newChat")}
        onClick={() => void createChat(current.botId)}
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
});

export const AgentBotChatTabBar = memo(function AgentBotChatTabBar({
  taskId,
  onOpenDetail,
  onVisibleChange,
}: AgentBotChatTabBarProps) {
  const { agentBotChatService } = useServices();
  const [lookup, setLookup] = useState<{
    taskId: string;
    chat: AgentBotChatRecord | null;
  } | null>(null);

  // 只在当前任务确实是 Bot 会话时才挂载 tab 条；普通会话不读取 Bot 数据。
  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    agentBotChatService
      .findByTaskId(taskId)
      .then((chat) => {
        if (!cancelled) setLookup({ taskId, chat });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.debug("[agent-bot] 反查 Bot 会话失败", { error: String(error) });
        setLookup({ taskId, chat: null });
      });
    return () => {
      cancelled = true;
    };
  }, [agentBotChatService, taskId]);

  // 结果按 taskId 认领：切换任务后，上一个任务的迟到结果不能冒充当前会话。
  const current = taskId && lookup?.taskId === taskId ? lookup.chat : null;
  // 内容组件只在有可见 tab 时渲染，所以挂载即出现、卸载即消失。
  return current ? (
    <AgentBotChatTabBarContent
      current={current}
      onOpenDetail={onOpenDetail}
      onVisibleChange={onVisibleChange}
    />
  ) : null;
});
