// Bot 会话上方的 tab 条（docs/agent-bot-design.md §8.5）：列出该 Bot 未隐藏的会话，钉住的排最前。
// 2026-12-15：× 收起名单持久化（关掉的 tab 跨重启不再自动出现）；每项 = Bot 头像 + 标题 + 右侧状态点
// （静色点=会话颜色标记，转圈=运行中），未读在头像右上角；右键可标颜色、按会话标未读/已读、关闭。
import {
  Check,
  Columns2,
  ExternalLink,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Pencil,
  Pin,
  Plus,
  X,
} from "lucide-react";
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AGENT_BOT_CHAT_COLORS, type AgentBotChatColor, type AgentBotChatRecord } from "@zcode/shared";
import { TID_AGENT_BOT_CHAT_TAB_BAR } from "@zcode/shared/test-ids";
import { usePlatform } from "@/hooks/usePlatform.js";
import { isTaskPopoutWindow } from "@/root/taskPopoutWindow.js";
import type { AgentBotChatTabBarProps } from "@/agent-bot/contract.js";
import { useAgentBotSnapshot, useAgentBotStore } from "@/agent-bot/agentBotStore.js";
import { orderAgentBotChats } from "@/agent-bot/agentBotPresentation.js";
import { useCreateAgentBotChat, useOpenAgentBotChat } from "@/agent-bot/useAgentBotActions.js";
import { useWorkspaceSessionsIndexItems } from "@/v4/useWorkspaceSessionsIndexItems.js";
import {
  findPaneIdForSession,
  leafPaneIds,
  usePaneLayoutStore,
  V4_PRIMARY_PANE_ID,
} from "@/v4/paneLayoutStore.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { toast } from "@/components/ui/toast.js";
import { Input } from "@/components/ui/input.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { cn } from "@/components/lib/utils.js";

/** tab 的关闭：选中 tab 常显（与聊天应用一致），其余悬停/键盘聚焦才出现。 */
const TAB_CLOSE_BASE =
  "size-4 shrink-0 items-center justify-center rounded-sm text-foreground-subtlest outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30";

/**
 * 运行中的会话：按 chat 的 taskId 读 sessions-index 里对应任务的 status（running/结束态），
 * 与任务列表同一事实源；当前打开和后台会话都能收到广播，不另存一份状态。
 */
function useAgentBotRunningTaskIds(
  workspacePath: string,
  workspaceIdentity: string | null | undefined,
): ReadonlySet<string> {
  const scopes = useMemo(
    () => [
      {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      },
    ],
    [workspacePath, workspaceIdentity],
  );
  const { items } = useWorkspaceSessionsIndexItems(scopes);
  return useMemo(() => {
    const running = new Set<string>();
    for (const item of items) {
      if (item.status === "running") running.add(item.taskId);
    }
    return running;
  }, [items]);
}

/** tab 标题：超长省略；只有真正被截断时用原生 title 在悬停显示完整名称。 */
const AgentBotTabLabel = memo(function AgentBotTabLabel({
  title,
  onClick,
}: {
  title: string;
  onClick(): void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setTruncated(element.scrollWidth > element.clientWidth + 1);
  }, [title]);
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      title={truncated ? title : undefined}
      className="h-full min-w-0 max-w-40 truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
    >
      {title}
    </button>
  );
});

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
  const platform = usePlatform();
  const { intl } = useZCodeIntl();
  const { chats, bots } = useAgentBotSnapshot();
  const hiddenChatIds = useAgentBotStore((state) => state.hiddenTabChatIds);
  const hideTab = useAgentBotStore((state) => state.hideTab);
  const fullscreenChat = useAgentBotStore((state) => state.fullscreenChat);
  const openChat = useOpenAgentBotChat();
  const createChat = useCreateAgentBotChat();
  const bot = bots.find((item) => item.id === current.botId);
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const hidden = hiddenChatIds[current.botId] ?? [];
  const botChats = useMemo(
    () => chats.filter((chat) => chat.botId === current.botId),
    [chats, current.botId],
  );
  const runningTaskIds = useAgentBotRunningTaskIds(
    current.workspacePath,
    bot?.workspaceIdentity ?? null,
  );
  const [renamingChatId, setRenamingChatId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const committingRenameRef = useRef(false);
  const visibleChats = orderAgentBotChats(
    botChats.filter((chat) => !hidden.includes(chat.id)),
  );
  const hasVisibleTabs = visibleChats.length > 0;

  // 宿主按这两次通知为 tab 条让出（或收回）会话区的高度。
  useEffect(() => {
    onVisibleChange(hasVisibleTabs);
  }, [hasVisibleTabs, onVisibleChange]);
  useEffect(() => () => onVisibleChange(false), [onVisibleChange]);

  const togglePin = async (target: AgentBotChatRecord) => {
    try {
      await agentBotChatService.setPinned(target.botId, target.id, !target.pinned);
      toast(
        msg(target.pinned ? "agentBot.tab.unpinned" : "agentBot.tab.pinned", {
          title: target.title,
        }),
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

  const closeTab = (target: AgentBotChatRecord) => {
    // 会话在右侧分屏里：关闭 tab 同时收起那一栏（关 pane ≠ 关会话）。
    const paneId = target.taskId
      ? findPaneIdForSession(
          usePaneLayoutStore.getState(),
          {
            workspacePath: target.workspacePath,
            ...(bot?.workspaceIdentity ? { workspaceIdentity: bot.workspaceIdentity } : {}),
          },
          target.taskId,
        )
      : null;
    if (paneId && paneId !== V4_PRIMARY_PANE_ID) {
      usePaneLayoutStore.getState().closePane(paneId);
    }
    hideTab(target.botId, target.id);
    if (target.id !== current.id) return;
    // 关掉的是当前会话：切到下一条可见的会话；一条不剩时回到详情页。
    const next = visibleChats.find((chat) => chat.id !== target.id);
    if (next) void openChat(target.botId, next.id);
    else onOpenDetail(target.botId);
  };

  /**
   * 应用内分屏（复用 v4 Workbench 分屏宿主）：把会话放到右侧 pane。
   * 同一会话已在分屏里就聚焦；已有右栏时替换右栏，保持最多两栏。
   */
  const splitChatIntoPane = async (target: AgentBotChatRecord) => {
    try {
      const opened = await agentBotChatService.openChat(target.botId, target.id);
      if (!opened.taskId) throw new Error(msg("agentBot.tab.splitNoTask"));
      const scope = {
        workspacePath: opened.workspacePath,
        ...(bot?.workspaceIdentity ? { workspaceIdentity: bot.workspaceIdentity } : {}),
      };
      const paneStore = usePaneLayoutStore.getState();
      const existingPaneId = findPaneIdForSession(paneStore, scope, opened.taskId);
      if (existingPaneId) {
        paneStore.focusPane(existingPaneId);
        toast(msg("agentBot.tab.splitFocused", { title: target.title }));
        return;
      }
      const secondaryPaneId = leafPaneIds(paneStore.root).find(
        (paneId) => paneId !== V4_PRIMARY_PANE_ID,
      );
      if (secondaryPaneId) {
        paneStore.replacePaneBinding(secondaryPaneId, {
          workspaceScope: scope,
          sessionId: opened.taskId,
          title: target.title,
        });
        paneStore.focusPane(secondaryPaneId);
      } else {
        paneStore.openSessionInNewPane(scope, opened.taskId);
        // 首次拆出的 pane 也带上 Bot 会话名，pane 头显示 chat 标题而不是 session 生成标题。
        const newPaneId = leafPaneIds(usePaneLayoutStore.getState().root).find(
          (paneId) => paneId !== V4_PRIMARY_PANE_ID,
        );
        if (newPaneId) {
          usePaneLayoutStore.getState().replacePaneBinding(newPaneId, {
            workspaceScope: scope,
            sessionId: opened.taskId,
            title: target.title,
          });
        }
      }
      // 分屏动作会把 pane 焦点带到新栏；把焦点还给左栏，主区 tab 条继续绑定当前会话。
      usePaneLayoutStore.getState().focusPane(V4_PRIMARY_PANE_ID);
      toast(msg("agentBot.tab.splitOpened", { title: target.title }));
    } catch (error) {
      logger.warn("[agent-bot] 打开右侧分屏失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  const toggleUnread = async (target: AgentBotChatRecord) => {
    const unread = !target.unread;
    try {
      await agentBotChatService.setChatUnread(target.botId, target.id, unread);
      toast(
        msg(unread ? "agentBot.tab.markedUnread" : "agentBot.tab.markedRead", {
          title: target.title,
        }),
      );
    } catch (error) {
      logger.warn("[agent-bot] 标记会话未读失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  const setChatColor = async (target: AgentBotChatRecord, color: AgentBotChatColor | null) => {
    try {
      await agentBotChatService.setColor(target.botId, target.id, color);
      toast(
        msg(color ? "agentBot.tab.colorSet" : "agentBot.tab.colorCleared", {
          title: target.title,
        }),
      );
    } catch (error) {
      logger.warn("[agent-bot] 标记会话颜色失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  const startRename = (target: AgentBotChatRecord) => {
    setRenamingChatId(target.id);
    setDraftTitle(target.title);
  };

  const commitRename = async (target: AgentBotChatRecord) => {
    if (committingRenameRef.current) return;
    const title = draftTitle.trim();
    if (!title || title === target.title) {
      setRenamingChatId(null);
      return;
    }
    committingRenameRef.current = true;
    try {
      await agentBotChatService.renameChat(target.botId, target.id, title);
      toast(msg("agentBot.tab.renamed", { title }));
    } catch (error) {
      logger.warn("[agent-bot] 重命名会话失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      committingRenameRef.current = false;
      setRenamingChatId(null);
    }
  };

  /**
   * 全屏页：把会话铺满聊天区（应用内全屏，退出回到原视图）；打开/切换会话走服务端事实。
   */
  const openFullscreen = async (target: AgentBotChatRecord) => {
    if (fullscreenChat?.chatId === target.id) {
      useAgentBotStore.getState().setFullscreenChat(null);
      return;
    }
    try {
      const opened = await agentBotChatService.openChat(target.botId, target.id);
      if (!opened.taskId) throw new Error(msg("agentBot.tab.splitNoTask"));
      useAgentBotStore.getState().setFullscreenChat({
        botId: target.botId,
        chatId: target.id,
        taskId: opened.taskId,
        title: target.title,
        workspacePath: opened.workspacePath,
        workspaceIdentity: bot?.workspaceIdentity ?? null,
      });
      toast(msg("agentBot.tab.fullscreenOpened", { title: target.title }));
    } catch (error) {
      logger.warn("[agent-bot] 打开全屏页失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  /** 独立窗口：桌面端另开一个系统窗口显示这个会话（可自由拖动）；同一会话只开一个，再点会聚焦它。 */
  const openInWindow = async (target: AgentBotChatRecord) => {
    try {
      const opened = await agentBotChatService.openChat(target.botId, target.id);
      if (!opened.taskId) throw new Error(msg("agentBot.tab.splitNoTask"));
      await platform.openTaskWindow?.({
        workspacePath: opened.workspacePath,
        ...(bot?.workspaceIdentity ? { workspaceIdentity: bot.workspaceIdentity } : {}),
        taskId: opened.taskId,
      });
    } catch (error) {
      logger.warn("[agent-bot] 在独立窗口打开会话失败", { error: String(error) });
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
      className="flex h-9 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border px-2"
    >
      {visibleChats.map((chat, index) => {
        const active = chat.id === current.id;
        // 运行中按该会话对应 task 的 sessions-index status；当前与后台会话同一口径。
        const running = chat.taskId !== null && runningTaskIds.has(chat.taskId);
        return (
          <Fragment key={chat.id}>
            {index > 0 ? (
              // tab 之间的细分隔线（参考聊天应用的会话条）。
              <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border" />
            ) : null}
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div
                  role="tab"
                  aria-selected={active}
                  data-testid={`agent-bot-chat-tab-${chat.id}`}
                  className={cn(
                    "group/tab relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-ui-base",
                    active ? "bg-selected text-foreground" : "text-foreground hover:bg-hover",
                  )}
                >
                {chat.unread && !running ? (
                  <span
                    role="img"
                    aria-label={msg("agentBot.unread")}
                    className="size-[6px] shrink-0 rounded-full bg-icon-blue"
                  />
                ) : null}
                {renamingChatId === chat.id ? (
                  <Input
                    autoFocus
                    value={draftTitle}
                    aria-label={msg("agentBot.tab.rename")}
                    className="h-6 w-36 min-w-0 px-1 text-ui-sm"
                    onChange={(event) => setDraftTitle(event.target.value)}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void commitRename(chat);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        setRenamingChatId(null);
                      }
                    }}
                    onBlur={() => void commitRename(chat)}
                  />
                ) : (
                  <AgentBotTabLabel
                    title={chat.title}
                    onClick={() => void openChat(chat.botId, chat.id)}
                  />
                )}
                {running ? (
                  <span
                    role="img"
                    aria-label={msg("agentBot.tab.running")}
                    className="flex size-3.5 shrink-0 items-center justify-center"
                  >
                    <LoaderCircle
                      className={cn("size-3 animate-spin", !chat.color && "text-icon-blue")}
                      style={chat.color ? { color: chat.color } : undefined}
                      aria-hidden="true"
                    />
                  </span>
                ) : chat.color ? (
                  <span
                    role="img"
                    aria-label={msg("agentBot.tab.colorDot")}
                    className="size-[6px] shrink-0 rounded-full"
                    style={{ backgroundColor: chat.color }}
                  />
                ) : null}
                <button
                  type="button"
                  className={cn(
                    TAB_CLOSE_BASE,
                    active ? "flex" : "hidden group-hover/tab:flex group-focus-within/tab:flex",
                  )}
                  aria-label={msg("agentBot.tab.close")}
                  onClick={() => closeTab(chat)}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onSelect={() => startRename(chat)}>
                <Pencil className="size-3.5" aria-hidden="true" />
                {msg("agentBot.tab.rename")}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={chat.id === current.id}
                onSelect={() => void splitChatIntoPane(chat)}
              >
                <Columns2 className="size-3.5" aria-hidden="true" />
                {msg("agentBot.tab.split")}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => void openFullscreen(chat)}>
                {fullscreenChat?.chatId === chat.id ? (
                  <Minimize2 className="size-3.5" aria-hidden="true" />
                ) : (
                  <Maximize2 className="size-3.5" aria-hidden="true" />
                )}
                {msg(
                  fullscreenChat?.chatId === chat.id
                    ? "agentBot.tab.fullscreenClose"
                    : "agentBot.tab.fullscreen",
                )}
              </ContextMenuItem>
              {platform.openTaskWindow ? (
                <ContextMenuItem
                  data-testid="agent-bot-tab-open-window"
                  onSelect={() => void openInWindow(chat)}
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  {msg("agentBot.tab.openWindow")}
                </ContextMenuItem>
              ) : null}
              <ContextMenuItem onSelect={() => void togglePin(chat)}>
                <Pin className="size-3.5" aria-hidden="true" />
                {msg(chat.pinned ? "agentBot.tab.unpin" : "agentBot.tab.pin")}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => void toggleUnread(chat)}>
                {msg(chat.unread ? "agentBot.tab.markRead" : "agentBot.tab.markUnread")}
              </ContextMenuItem>
              <ContextMenuSub>
                <ContextMenuSubTrigger>{msg("agentBot.tab.color")}</ContextMenuSubTrigger>
                <ContextMenuSubContent className="min-w-40">
                  {AGENT_BOT_CHAT_COLORS.map((color) => (
                    <ContextMenuItem
                      key={color}
                      onSelect={() => void setChatColor(chat, color)}
                    >
                      <span
                        className="size-3.5 shrink-0 rounded-full"
                        style={{ backgroundColor: color }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 font-mono text-ui-sm text-foreground-subtle">
                        {color}
                      </span>
                      {chat.color === color ? (
                        <Check className="size-3.5 shrink-0" aria-hidden="true" />
                      ) : null}
                    </ContextMenuItem>
                  ))}
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    onSelect={() => void setChatColor(chat, null)}
                    disabled={!chat.color}
                  >
                    {msg("agentBot.tab.colorClear")}
                  </ContextMenuItem>
                </ContextMenuSubContent>
              </ContextMenuSub>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" onSelect={() => closeTab(chat)}>
                <X className="size-3.5" aria-hidden="true" />
                {msg("agentBot.tab.close")}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          </Fragment>
        );
      })}
      <button
        type="button"
        className="ml-0.5 flex size-7 shrink-0 items-center justify-center rounded-md text-foreground-subtle outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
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

  // 会话独立窗口：整页只显示被弹出的这一页（复用全屏页），不露出整套应用界面。
  useEffect(() => {
    if (!taskId || !current || !isTaskPopoutWindow()) return;
    const store = useAgentBotStore.getState();
    if (store.fullscreenChat) return;
    const bot = store.bots.find((item) => item.id === current.botId);
    store.setFullscreenChat({
      botId: current.botId,
      chatId: current.id,
      taskId,
      title: current.title,
      workspacePath: current.workspacePath,
      workspaceIdentity: bot?.workspaceIdentity ?? null,
    });
  }, [current, taskId]);
  // 内容组件只在有可见 tab 时渲染，所以挂载即出现、卸载即消失。
  return current ? (
    <AgentBotChatTabBarContent
      current={current}
      onOpenDetail={onOpenDetail}
      onVisibleChange={onVisibleChange}
    />
  ) : null;
});
