// 侧栏「Bot 会话」区（docs/agent-bot-design.md §8.2）：
// Bot 与群聊同为第一层条目；点条目打开它的主聊天 / 最近话题，行尾 chevron 才展开子条目；
// 组头标题收起整组；右键打开功能菜单（没有「⋯」按钮，避免两套入口）。
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Home,
  Info,
  LoaderCircle,
  Mail,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  Settings,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { memo, useRef, useState } from "react";
import type {
  AgentBotChatRecord,
  AgentBotListItem,
  ZCodeTaskLastMessage,
} from "@zcode/shared";
import { TID_AGENT_BOT_MANAGE_OPEN, TID_AGENT_BOT_SIDEBAR_SECTION } from "@zcode/shared/test-ids";
import type { AgentBotSidebarSectionProps } from "@/agent-bot/contract.js";
import { AgentBotAvatar, AgentBotUnreadDot } from "@/agent-bot/AgentBotAvatar.js";
import { AgentBotGroupRow } from "@/agent-bot/AgentBotGroupRow.js";
import { AgentBotProfileCard } from "@/agent-bot/AgentBotProfileCard.js";
import {
  agentBotPreviewText,
  orderAgentBotChats,
  resolveAgentBotRunState,
} from "@/agent-bot/agentBotPresentation.js";
import { useAgentBotSnapshot, useAgentBotStore } from "@/agent-bot/agentBotStore.js";
import {
  useCopyAgentBotHomeDir,
  useAgentBotReadState,
  useCreateAgentBotChat,
  useDeleteAgentBot,
  useOpenAgentBotChat,
  useRenameAgentBot,
  useSetAgentBotEnabled,
} from "@/agent-bot/useAgentBotActions.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useRelativeTime } from "@/lib/relativeTime.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";

const ROW_ACTION_CLASS = "shrink-0 text-foreground-subtlest hover:bg-hover hover:text-foreground";
/** 行尾展开箭头不带底色：带底色会和行的悬停灰底叠成框套框。 */
const CHEVRON_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtlest outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30";
/** 会话 / 话题子条目：浅缩进（不越过 Bot 名称），右端带时间。 */
const SUB_ROW_CLASS =
  "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md pr-2 pl-5 text-left text-ui-caption text-foreground-subtle outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30";
const EMPTY_HIDDEN: readonly string[] = [];

type AgentBotRowAction =
  | "rename"
  | "settings"
  | "detail"
  | "toggle-enabled"
  | "copy-path"
  | "mark-read"
  | "mark-unread"
  | "delete";

function AgentBotRowMenuItems({
  bot,
  hasUnread,
  onAction,
}: {
  bot: AgentBotListItem;
  hasUnread: boolean;
  onAction(action: AgentBotRowAction): void;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id });
  return (
    <>
      <ContextMenuItem onSelect={() => onAction("rename")}>
        <Pencil className="size-4 text-foreground-subtle" aria-hidden="true" />
        {msg("agentBot.menu.rename")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onAction("settings")}>
        <Settings className="size-4 text-foreground-subtle" aria-hidden="true" />
        {msg("agentBot.form.settingsTitle")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onAction("detail")}>
        <Info className="size-4 text-foreground-subtle" aria-hidden="true" />
        {msg("agentBot.openDetail")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onAction("toggle-enabled")}>
        {bot.enabled ? (
          <Pause className="size-4 text-foreground-subtle" aria-hidden="true" />
        ) : (
          <Play className="size-4 text-foreground-subtle" aria-hidden="true" />
        )}
        {msg(bot.enabled ? "agentBot.menu.disable" : "agentBot.menu.enable")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onAction("copy-path")}>
        <Copy className="size-4 text-foreground-subtle" aria-hidden="true" />
        {msg("agentBot.menu.copyPath")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onAction(hasUnread ? "mark-read" : "mark-unread")}>
        <Mail className="size-4 text-foreground-subtle" aria-hidden="true" />
        {msg(hasUnread ? "agentBot.menu.markRead" : "agentBot.menu.markUnread")}
      </ContextMenuItem>
      <div role="separator" className="mx-2 my-1 h-px bg-border" />
      <ContextMenuItem variant="destructive" onSelect={() => onAction("delete")}>
        <Trash2 className="size-4" aria-hidden="true" />
        {msg("common.delete")}
      </ContextMenuItem>
    </>
  );
}

const AgentBotChatRow = memo(function AgentBotChatRow({
  chat,
  workspaceIdentity,
  activeWorkspaceKey,
  onOpen,
}: {
  chat: AgentBotChatRecord;
  /** Bot 绑定的工作区身份；选中态按身份键精确匹配，避免同路径的其他连接误亮。 */
  workspaceIdentity?: string;
  /** 主区当前显示的工作区键；主区不是这个 Bot 的会话时（别的会话、群聊、其他视图）为 null。 */
  activeWorkspaceKey: string | null;
  onOpen(): void;
}) {
  // 与会话导航同一口径：绑定的工作区身份优先，未绑定时用会话自己的工作目录（Bot 主目录）。
  const workspaceKey = workspaceIdentity?.trim() || chat.workspacePath;
  // 每行只订阅自身的选中态，切换会话时不让整棵树重渲染。
  const active = useZCodeSessionStore(
    (state) =>
      activeWorkspaceKey != null &&
      activeWorkspaceKey === workspaceKey &&
      chat.taskId !== null &&
      state.workspaces[workspaceKey]?.activeTaskId === chat.taskId,
  );
  const relativeTime = useRelativeTime();
  const ChatIcon = chat.kind === "home" ? Home : MessageSquare;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active ? "page" : undefined}
      title={chat.title}
      data-testid={`agent-bot-sidebar-chat-${chat.id}`}
      className={cn(SUB_ROW_CLASS, active && "bg-selected text-foreground")}
    >
      <ChatIcon className="size-3.5 shrink-0" aria-hidden="true" />
      {chat.color ? (
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: chat.color }}
          aria-hidden="true"
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{chat.title}</span>
      {chat.unread ? <AgentBotUnreadDot /> : null}
      <span className="shrink-0 text-ui-sm text-foreground-subtlest">
        {relativeTime(chat.updatedAt)}
      </span>
    </button>
  );
});

/**
 * Bot 行第二行预览：单行省略。原生 title 会把整段最近消息塞进系统朴素小提示框，又长又难看；
 * 所以只在文字真的被截断时，悬停才用应用样式的提示气泡显示全文。
 */
const AgentBotPreviewLine = memo(function AgentBotPreviewLine({
  text,
  tooltipDisabled = false,
}: {
  text: string;
  /** 资料卡已经展示完整摘要时，不再让摘要自己的 Tooltip 叠上去。 */
  tooltipDisabled?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  // 悬停那一刻才量是否被截断：挂载时量会因侧栏还在过渡、窗口之后缩放而失真。
  const changeOpen = (next: boolean) => {
    if (tooltipDisabled) {
      setOpen(false);
      return;
    }
    const element = ref.current;
    setOpen(next && Boolean(element && element.scrollWidth > element.clientWidth + 1));
  };
  return (
    <ControlHintTooltip
      title={text}
      side="right"
      open={!tooltipDisabled && open}
      onOpenChange={changeOpen}
      triggerClassName="min-w-0"
    >
      <span ref={ref} className="truncate text-ui-sm text-foreground-subtle">
        {text}
      </span>
    </ControlHintTooltip>
  );
});

const AgentBotBotRow = memo(function AgentBotBotRow({
  bot,
  chats,
  lastMessage,
  expanded,
  activeWorkspaceKey,
  onToggleExpanded,
  onNewChat,
  onOpenChat,
  onOpenDetail,
  onOpenSettings,
}: {
  bot: AgentBotListItem;
  chats: AgentBotChatRecord[];
  /** 全 Bot 最近一条会话消息；没有会话内容时第二行回退为使命。 */
  lastMessage?: ZCodeTaskLastMessage;
  expanded: boolean;
  /** 主区当前显示的工作区键；主区不是这个 Bot 的会话时（别的会话、群聊、其他视图）为 null。 */
  activeWorkspaceKey: string | null;
  onToggleExpanded(): void;
  onNewChat(): void;
  onOpenChat(chatId: string): void;
  onOpenDetail(): void;
  onOpenSettings(): void;
}) {
  const { intl } = useZCodeIntl();
  const relativeTime = useRelativeTime();
  const deleteBot = useDeleteAgentBot();
  const renameBot = useRenameAgentBot();
  const setEnabled = useSetAgentBotEnabled();
  const copyHomeDir = useCopyAgentBotHomeDir();
  const readState = useAgentBotReadState();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(bot.name);
  const [profileOpen, setProfileOpen] = useState(false);
  // 与主区 tab 条共用同一份收起名单：tab 上「×」关掉一个，这里同步少一个。
  const hidden = useAgentBotStore((state) => state.hiddenTabChatIds[bot.id]) ?? EMPTY_HIDDEN;
  const visibleChats = orderAgentBotChats(chats.filter((chat) => !hidden.includes(chat.id)));
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const newChatLabel = intl.formatMessage({ id: "agentBot.newChat" });
  const hasUnread = chats.some((chat) => chat.unread);
  // 运行状态与 Bot 管理视图同一口径：停用优先，有未结束的来件即视为正在执行一轮。
  const runState = resolveAgentBotRunState(bot);
  const workspaceIdentity = bot.workspaceIdentity ?? undefined;
  const workspaceKey = workspaceIdentity?.trim() || chats[0]?.workspacePath;
  // 同一时间只高亮一行：这个 Bot 的会话是主区当前会话时，仅在子条目收起时高亮 Bot 行。
  // 只看 Bot 工作区自己的 activeTaskId 不够：切到别的会话后它还留着，会让这一行一直亮着。
  const activeTaskId = useZCodeSessionStore((state) =>
    workspaceKey ? state.workspaces[workspaceKey]?.activeTaskId : undefined,
  );
  const active =
    !expanded &&
    activeWorkspaceKey != null &&
    activeWorkspaceKey === workspaceKey &&
    activeTaskId != null &&
    chats.some((chat) => chat.taskId === activeTaskId);
  const homeChat = chats.find((chat) => chat.kind === "home") ?? chats[0];
  // 点这一行打开上次打开的会话而不是固定主聊天；被「×」收起或已删除的不算，回退主聊天。
  const lastChatId = useAgentBotStore((state) => state.lastBotChats[bot.id]);
  const rowChat =
    (lastChatId ? visibleChats.find((chat) => chat.id === lastChatId) : undefined) ?? homeChat;
  const preview = lastMessage ? agentBotPreviewText(lastMessage.text) : (bot.description ?? "");
  const chevronLabel = intl.formatMessage(
    { id: expanded ? "agentBot.sidebar.collapseChats" : "agentBot.sidebar.expandChats" },
    { name: bot.name },
  );

  const commitRename = () => {
    if (!renaming) return;
    setRenaming(false);
    void renameBot(bot, draftName);
  };

  const handleAction = (action: AgentBotRowAction) => {
    if (action === "rename") {
      setDraftName(bot.name);
      setRenaming(true);
    } else if (action === "settings") onOpenSettings();
    else if (action === "detail") onOpenDetail();
    else if (action === "toggle-enabled") void setEnabled(bot, !bot.enabled);
    else if (action === "copy-path") void copyHomeDir(bot);
    else if (action === "mark-unread") void readState.markUnread(bot.id);
    else if (action === "mark-read") void readState.markAllRead(bot.id);
    else if (action === "delete") void deleteBot(bot);
  };

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "group/agent-bot-row flex min-w-0 items-start gap-0.5 rounded-md px-1 py-0.5 hover:bg-hover",
              active && "bg-selected",
              !bot.enabled && "opacity-50",
            )}
          >
            <HoverCard
              open={profileOpen && !renaming}
              onOpenChange={setProfileOpen}
              openDelay={300}
              closeDelay={120}
            >
              <HoverCardTrigger asChild>
                <button
                  type="button"
                  // 点这一行是打开会话，不是展开列表；展开由行尾 chevron 负责。
                  onClick={() => rowChat && onOpenChat(rowChat.id)}
              title={bot.name}
              data-testid={`agent-bot-sidebar-bot-${bot.id}`}
              // 头像在名称与预览两行之间垂直居中：顶部对齐时头像比文字块矮，底部悬空看着偏上。
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left text-ui-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              <span className="relative shrink-0">
                <AgentBotAvatar name={bot.name} avatar={bot.avatar} className="size-8 rounded-lg" />
                {hasUnread ? (
                  <span
                    role="img"
                    aria-label={intl.formatMessage({ id: "agentBot.unread" })}
                    className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-icon-blue ring-2 ring-sidebar"
                  />
                ) : null}
                {/* 运行中与未读可以同时成立：未读在右上角，运行中在右下角，互不遮挡。 */}
                {runState === "running" ? (
                  <span
                    role="img"
                    aria-label={intl.formatMessage({ id: "agentBot.status.running" })}
                    className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full bg-sidebar ring-1 ring-sidebar"
                  >
                    <LoaderCircle aria-hidden="true" className="size-3 animate-spin text-progress-surface-foreground" />
                  </span>
                ) : null}
              </span>
              {renaming ? (
                <Input
                  value={draftName}
                  autoFocus
                  aria-label={intl.formatMessage({ id: "agentBot.menu.rename" })}
                  className="h-7 min-w-0 flex-1 self-center px-1"
                  onChange={(event) => setDraftName(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitRename();
                    if (event.key === "Escape") setRenaming(false);
                  }}
                  onBlur={commitRename}
                />
              ) : (
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                    {lastMessage ? (
                      <span className="shrink-0 text-ui-sm text-foreground-subtlest">
                        {relativeTime(lastMessage.at)}
                      </span>
                    ) : null}
                  </span>
                  <AgentBotPreviewLine text={preview} tooltipDisabled={profileOpen} />
                </span>
              )}
                </button>
              </HoverCardTrigger>
              <HoverCardContent
                side="right"
                align="start"
                sideOffset={8}
                data-testid={`agent-bot-hover-card-${bot.id}`}
                className="w-96 max-w-(--radix-hover-card-content-available-width) rounded-xl p-0"
                onContextMenu={(event) => event.stopPropagation()}
              >
                <AgentBotProfileCard
                  bot={bot}
                  runState={runState}
                  preview={preview}
                  lastMessageAt={lastMessage?.at}
                  homeChatId={homeChat?.id ?? null}
                  onOpenHome={(chatId) => {
                    setProfileOpen(false);
                    onOpenChat(chatId);
                  }}
                />
              </HoverCardContent>
            </HoverCard>
            <div className="flex shrink-0 items-center self-center">
              <ControlHintTooltip title={newChatLabel}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={cn(
                    ROW_ACTION_CLASS,
                    "hidden group-hover/agent-bot-row:inline-flex group-focus-within/agent-bot-row:inline-flex",
                  )}
                  aria-label={newChatLabel}
                  onClick={onNewChat}
                >
                  <Plus className="size-3.5" />
                </Button>
              </ControlHintTooltip>
              <ControlHintTooltip title={chevronLabel}>
                <button
                  type="button"
                  className={CHEVRON_CLASS}
                  aria-expanded={expanded}
                  aria-label={chevronLabel}
                  data-testid={`agent-bot-sidebar-bot-expand-${bot.id}`}
                  onClick={onToggleExpanded}
                >
                  <Chevron className="size-3.5" />
                </button>
              </ControlHintTooltip>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <AgentBotRowMenuItems bot={bot} hasUnread={hasUnread} onAction={handleAction} />
        </ContextMenuContent>
      </ContextMenu>
      {expanded
        ? visibleChats.map((chat) => (
            <AgentBotChatRow
              key={chat.id}
              chat={chat}
              workspaceIdentity={workspaceIdentity}
              activeWorkspaceKey={activeWorkspaceKey}
              onOpen={() => onOpenChat(chat.id)}
            />
          ))
        : null}
    </>
  );
});

export const AgentBotSidebarSection = memo(function AgentBotSidebarSection({
  taskLastMessages,
  activeGroupId,
  activeWorkspaceKey,
  onOpenManage,
  manageActive,
  onOpenDetail,
  onOpenGroup,
  onOpenSettings,
}: AgentBotSidebarSectionProps) {
  const { intl } = useZCodeIntl();
  const { bots, chats, groups, settings } = useAgentBotSnapshot();
  const expandedBots = useAgentBotStore((state) => state.expandedBots);
  const setBotExpanded = useAgentBotStore((state) => state.setBotExpanded);
  const sectionCollapsed = useAgentBotStore((state) => state.sectionCollapsed);
  const setSectionCollapsed = useAgentBotStore((state) => state.setSectionCollapsed);
  const openChat = useOpenAgentBotChat();
  const createChat = useCreateAgentBotChat();
  const chatsByBot = new Map<string, AgentBotChatRecord[]>();
  for (const chat of chats) {
    const list = chatsByBot.get(chat.botId);
    if (list) list.push(chat);
    else chatsByBot.set(chat.botId, [chat]);
  }
  // 名称行的时间与第二行的摘要取这个 Bot 全部会话里时间最新的一条消息。
  const lastMessageByBot = new Map<string, ZCodeTaskLastMessage>();
  for (const chat of chats) {
    if (!chat.taskId) continue;
    const last = taskLastMessages?.get(chat.taskId);
    if (!last) continue;
    const previous = lastMessageByBot.get(chat.botId);
    if (!previous || last.at > previous.at) lastMessageByBot.set(chat.botId, last);
  }
  const msg = (id: string) => intl.formatMessage({ id });
  const manageLabel = msg("agentBot.manage.title");
  const SectionChevron = sectionCollapsed ? ChevronRight : ChevronDown;

  return (
    <section
      data-testid={TID_AGENT_BOT_SIDEBAR_SECTION}
      aria-label={msg("agentBot.sidebar.sectionTitle")}
      // 总开关关闭时所有 Bot 停止响应，这里只做置灰提示；是否拒绝操作由服务端判定。
      className={cn(
        "group/agent-bot-section min-w-0",
        settings && !settings.enabled && "opacity-50",
      )}
    >
      {/* 组头与侧栏「项目」分区同款：点标题收起 / 展开整组，箭头与操作按钮在悬停或展开时出现。 */}
      <Collapsible open={!sectionCollapsed} onOpenChange={(open) => setSectionCollapsed(!open)}>
        <div className="ml-2 mr-1 flex h-7 min-w-0 items-center">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              data-testid="agent-bot-sidebar-section-toggle"
              className="flex h-7 min-w-0 flex-1 items-center gap-1 px-2.5 text-left text-ui-base font-medium text-foreground-subtlest outline-none transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              <span className="min-w-0 truncate">{msg("agentBot.sidebar.sectionTitle")}</span>
              <SectionChevron
                aria-hidden="true"
                className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/agent-bot-section:opacity-100 group-focus-within/agent-bot-section:opacity-100 [@media(hover:none)]:opacity-100"
              />
            </button>
          </CollapsibleTrigger>
          <div
            className={cn(
              "flex shrink-0 items-center gap-1 transition-opacity",
              // 展开时常显管理入口；收起后只在悬停 / 聚焦时出现（与「项目」分区一致）。
              sectionCollapsed
                ? "opacity-0 group-hover/agent-bot-section:opacity-100 group-focus-within/agent-bot-section:opacity-100 [@media(hover:none)]:opacity-100"
                : "opacity-100",
            )}
          >
            <ControlHintTooltip title={manageLabel}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0 text-foreground-subtle hover:text-foreground"
                aria-label={manageLabel}
                aria-pressed={manageActive}
                data-testid={TID_AGENT_BOT_MANAGE_OPEN}
                onClick={onOpenManage}
              >
                <SlidersHorizontal className="size-3.5" />
              </Button>
            </ControlHintTooltip>
          </div>
        </div>
        <CollapsibleContent>
          <div className="flex min-w-0 flex-col gap-0.5 px-2">
            {bots.map((bot) => (
              <AgentBotBotRow
                key={bot.id}
                bot={bot}
                chats={chatsByBot.get(bot.id) ?? []}
                lastMessage={lastMessageByBot.get(bot.id)}
                expanded={Boolean(expandedBots[bot.id])}
                // 只有主区正在显示这个 Bot 的会话时才亮；别的会话、群聊、其他视图下都不亮。
                activeWorkspaceKey={activeWorkspaceKey ?? null}
                onToggleExpanded={() => setBotExpanded(bot.id, !expandedBots[bot.id])}
                onNewChat={() => void createChat(bot.id)}
                onOpenChat={(chatId) => void openChat(bot.id, chatId)}
                onOpenDetail={() => onOpenDetail(bot.id)}
                onOpenSettings={() => onOpenSettings(bot.id)}
              />
            ))}
            {/* 群聊与 Bot 平级：不属于任何 Bot，各自占一行。 */}
            {groups.map((group) => (
              <AgentBotGroupRow
                key={group.id}
                group={group}
                bots={bots}
                members={group.memberBotIds.flatMap((id) => bots.filter((bot) => bot.id === id))}
                active={activeGroupId === group.id}
                onOpenGroup={onOpenGroup}
              />
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
});
