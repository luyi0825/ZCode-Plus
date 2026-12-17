// 侧栏群聊条目（docs/agent-bot-design.md §8.2）：点条目打开最近话题，行尾 chevron 展开话题，
// hover「+」新建话题；右键菜单包含重命名、群成员配置、新建话题、标记已读与删除。
import {
  ChevronDown,
  ChevronRight,
  Home,
  Mail,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import { memo, useState } from "react";
import type { AgentBotGroupRecord, AgentBotListItem } from "@zcode/shared";
import { AGENT_BOT_HOME_THREAD_ID, agentBotGroupThreads } from "@zcode/shared";
import { AgentBotGroupAvatar } from "@/agent-bot/AgentBotAvatar.js";
import { AgentBotGroupDialog } from "@/agent-bot/AgentBotGroupDialog.js";
import { useAgentBotStore } from "@/agent-bot/agentBotStore.js";
import {
  useDeleteAgentBotGroup,
  useMarkAgentBotGroupRead,
  useRenameAgentBotGroup,
} from "@/agent-bot/useAgentBotActions.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import { toast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useRelativeTime } from "@/lib/relativeTime.js";
import { logger } from "@/logger.js";

const CHEVRON_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtlest outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30";
const SUB_ROW_CLASS =
  "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md pr-2 pl-5 text-left text-ui-caption text-foreground-subtle outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30";
const ROW_ACTION_CLASS = "shrink-0 text-foreground-subtlest hover:bg-hover hover:text-foreground";

/** 群聊条目：与 Bot 行同构；成员配置弹窗由本行持有，菜单关闭后仍能保持打开。 */
export const AgentBotGroupRow = memo(function AgentBotGroupRow({
  group,
  bots,
  members,
  active,
  onOpenGroup,
}: {
  group: AgentBotGroupRecord;
  /** 全部 Bot：成员配置需要列出可新增的成员。 */
  bots: readonly AgentBotListItem[];
  /** 群成员里仍存在的 Bot（按成员顺序）；被删除的成员不再占格。 */
  members: readonly AgentBotListItem[];
  /** 主区当前打开的是这个群聊。 */
  active: boolean;
  onOpenGroup(groupId: string, threadId?: string): void;
}) {
  const { agentBotGroupService } = useServices();
  const { intl } = useZCodeIntl();
  const relativeTime = useRelativeTime();
  const expanded = useAgentBotStore((state) => Boolean(state.expandedGroupThreads[group.id]));
  const lastThreadId = useAgentBotStore(
    (state) => state.lastGroupThreads[group.id] ?? AGENT_BOT_HOME_THREAD_ID,
  );
  const threads = agentBotGroupThreads(group);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const newThreadLabel = intl.formatMessage({ id: "agentBot.group.newThread" });
  const memberNames = members
    .map((member) => member.name)
    .join(intl.formatMessage({ id: "common.listSeparator" }));
  const chevronLabel = intl.formatMessage(
    { id: expanded ? "agentBot.sidebar.collapseChats" : "agentBot.sidebar.expandChats" },
    { name: group.name },
  );

  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(group.name);
  const [membersOpen, setMembersOpen] = useState(false);
  const renameGroup = useRenameAgentBotGroup();
  const markGroupRead = useMarkAgentBotGroupRead();
  const deleteGroup = useDeleteAgentBotGroup();
  const msg = (id: string) => intl.formatMessage({ id });

  const open = (threadId: string) => {
    // 从侧栏打开被收起的话题时恢复它的 tab（群聊没有详情页，侧栏是唯一的找回入口）。
    useAgentBotStore.getState().unhideGroupThread(group.id, threadId);
    useAgentBotStore.getState().setLastGroupThread(group.id, threadId);
    onOpenGroup(group.id, threadId);
  };

  const commitRename = () => {
    if (!renaming) return;
    setRenaming(false);
    void renameGroup(group, draftName);
  };

  const createThread = async () => {
    try {
      const thread = await agentBotGroupService.createThread(group.id);
      useAgentBotStore.getState().setGroupThreadsExpanded(group.id, true);
      open(thread.id);
    } catch (error) {
      logger.warn("[agent-bot] 新建话题失败", { error: String(error) });
      toast(intl.formatMessage({ id: "agentBot.actionFailed" }, { error: String(error) }));
    }
  };

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "group/agent-bot-row flex min-w-0 items-start gap-0.5 rounded-md px-1 py-0.5 hover:bg-hover",
              active && "bg-selected",
            )}
          >
            <button
              type="button"
              onClick={() => open(lastThreadId)}
              title={group.name}
              data-testid={`agent-bot-sidebar-group-${group.id}`}
              // 与 Bot 行同款：头像在名称与成员名单两行之间垂直居中。
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left text-ui-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              <span className="relative shrink-0">
                <AgentBotGroupAvatar name={group.name} className="size-8 rounded-lg" />
                {group.unread ? (
                  <span
                    role="img"
                    aria-label={intl.formatMessage({ id: "agentBot.unread" })}
                    className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-icon-blue ring-2 ring-sidebar"
                  />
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
                    <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
                    <span className="shrink-0 text-ui-sm text-foreground-subtlest">
                      {relativeTime(group.updatedAt)}
                    </span>
                  </span>
                  <span className="truncate text-ui-sm text-foreground-subtle">{memberNames}</span>
                </span>
              )}
            </button>
            <div className="flex shrink-0 items-center self-center">
              <ControlHintTooltip title={newThreadLabel}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={cn(
                    ROW_ACTION_CLASS,
                    "hidden group-hover/agent-bot-row:inline-flex group-focus-within/agent-bot-row:inline-flex",
                  )}
                  aria-label={newThreadLabel}
                  data-testid={`agent-bot-sidebar-group-new-thread-${group.id}`}
                  onClick={() => void createThread()}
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
                  data-testid={`agent-bot-sidebar-group-expand-${group.id}`}
                  onClick={() =>
                    useAgentBotStore.getState().setGroupThreadsExpanded(group.id, !expanded)
                  }
                >
                  <Chevron className="size-3.5" />
                </button>
              </ControlHintTooltip>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            onSelect={() => {
              setDraftName(group.name);
              setRenaming(true);
            }}
          >
            <Pencil className="size-4 text-foreground-subtle" aria-hidden="true" />
            {msg("agentBot.menu.rename")}
          </ContextMenuItem>
          <ContextMenuItem
            data-testid={`agent-bot-group-members-${group.id}`}
            onSelect={() => setMembersOpen(true)}
          >
            <Users className="size-4 text-foreground-subtle" aria-hidden="true" />
            {msg("agentBot.menu.groupMembers")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void createThread()}>
            <Plus className="size-4 text-foreground-subtle" aria-hidden="true" />
            {newThreadLabel}
          </ContextMenuItem>
          {group.unread ? (
            <ContextMenuItem onSelect={() => void markGroupRead(group.id)}>
              <Mail className="size-4 text-foreground-subtle" aria-hidden="true" />
              {msg("agentBot.menu.markRead")}
            </ContextMenuItem>
          ) : null}
          <div role="separator" className="mx-2 my-1 h-px bg-border" />
          <ContextMenuItem variant="destructive" onSelect={() => void deleteGroup(group)}>
            <Trash2 className="size-4" aria-hidden="true" />
            {msg("common.delete")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {membersOpen ? (
        <AgentBotGroupDialog
          bots={bots}
          group={group}
          onClose={() => setMembersOpen(false)}
        />
      ) : null}
      {expanded
        ? threads.map((thread) => {
            const ThreadIcon = thread.id === AGENT_BOT_HOME_THREAD_ID ? Home : MessageSquare;
            return (
              <button
                key={thread.id}
                type="button"
                onClick={() => open(thread.id)}
                title={thread.title}
                data-testid={`agent-bot-sidebar-thread-${group.id}-${thread.id}`}
                className={SUB_ROW_CLASS}
              >
                <ThreadIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{thread.title}</span>
              </button>
            );
          })
        : null}
    </>
  );
});
