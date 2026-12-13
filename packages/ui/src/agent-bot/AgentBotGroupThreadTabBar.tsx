// 群聊视图头部下方的话题 tab 条（docs/agent-bot-design.md §8.5）：与 Bot 会话 tab 条同款——
// 切换话题、固定（服务端事实）、「×」只从 tab 条收起、+ 新建话题。
import { Pin, Plus, X } from "lucide-react";
import { memo } from "react";
import type { AgentBotGroupRecord, AgentBotGroupThread } from "@zcode/shared";
import { agentBotGroupThreads } from "@zcode/shared";
import { orderAgentBotChats } from "@/agent-bot/agentBotPresentation.js";
import { useAgentBotStore } from "@/agent-bot/agentBotStore.js";
import { cn } from "@/components/lib/utils.js";
import { toast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

const TAB_BUTTON_CLASS =
  "flex size-5 shrink-0 items-center justify-center rounded-sm text-foreground-subtlest outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30";
const EMPTY_HIDDEN: readonly string[] = [];

export const AgentBotGroupThreadTabBar = memo(function AgentBotGroupThreadTabBar({
  group,
  threadId,
  onOpenThread,
}: {
  group: AgentBotGroupRecord;
  /** 当前话题；缺省主聊天。 */
  threadId: string;
  onOpenThread(threadId: string): void;
}) {
  const { agentBotGroupService } = useServices();
  const { intl } = useZCodeIntl();
  const hidden = useAgentBotStore((state) => state.hiddenGroupThreadIds[group.id]) ?? EMPTY_HIDDEN;
  const hideThread = useAgentBotStore((state) => state.hideGroupThread);
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const visibleThreads = orderAgentBotChats(
    agentBotGroupThreads(group).filter((thread) => !hidden.includes(thread.id)),
  );
  if (visibleThreads.length === 0) return null;

  const closeTab = (target: AgentBotGroupThread) => {
    hideThread(group.id, target.id);
    if (target.id !== threadId) return;
    // 关掉的是当前话题：切到下一条可见话题；一条不剩时留在当前话题，tab 条随之消失。
    const next = visibleThreads.find((thread) => thread.id !== target.id);
    if (next) onOpenThread(next.id);
  };

  const togglePin = async (target: AgentBotGroupThread) => {
    try {
      await agentBotGroupService.setThreadPinned(group.id, target.id, !target.pinned);
      toast(
        msg(target.pinned ? "agentBot.tab.unpinned" : "agentBot.tab.pinned", {
          title: target.title,
        }),
      );
    } catch (error) {
      logger.warn("[agent-bot] 固定话题失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  const createThread = async () => {
    try {
      const thread = await agentBotGroupService.createThread(group.id);
      onOpenThread(thread.id);
    } catch (error) {
      logger.warn("[agent-bot] 新建话题失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  return (
    <div
      role="tablist"
      aria-label={msg("agentBot.thread.tabLabel")}
      data-testid="agent-bot-group-thread-tab-bar"
      className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-2"
    >
      {visibleThreads.map((thread) => {
        const active = thread.id === threadId;
        return (
          <div
            key={thread.id}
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
              title={thread.title}
              data-testid={`agent-bot-group-thread-tab-${thread.id}`}
              onClick={() => onOpenThread(thread.id)}
              className="h-full min-w-0 max-w-52 truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              {thread.title}
            </button>
            <button
              type="button"
              className={cn(
                TAB_BUTTON_CLASS,
                // 未固定时只在悬停或键盘聚焦时出现，固定后常显，用来区分钉住区。
                thread.pinned
                  ? "text-foreground"
                  : "hidden group-hover/tab:flex group-focus-within/tab:flex",
              )}
              aria-label={msg(thread.pinned ? "agentBot.thread.unpin" : "agentBot.thread.pin")}
              aria-pressed={thread.pinned}
              onClick={() => void togglePin(thread)}
            >
              <Pin className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={TAB_BUTTON_CLASS}
              aria-label={msg("agentBot.thread.close")}
              onClick={() => closeTab(thread)}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="mb-0 ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
        aria-label={msg("agentBot.group.newThread")}
        onClick={() => void createThread()}
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
});
