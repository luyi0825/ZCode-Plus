// Bot 管理视图（docs/agent-bot-design.md §8.3）：只做两件事——查看全部 Bot 与群聊、新建。
// 这里不放任何全局设置，它们统一在「设置 › Agent 能力 › Bot」。
import { Plus, Settings, SlidersHorizontal, Users } from "lucide-react";
import { memo, useMemo, useState } from "react";
import type { AgentBotListItem } from "@zcode/shared";
import {
  TID_AGENT_BOT_CARD,
  TID_AGENT_BOT_CARD_SETTINGS,
  TID_AGENT_BOT_MANAGE_VIEW,
  TID_AGENT_BOT_NEW,
  TID_AGENT_BOT_NEW_GROUP,
  testId,
} from "@zcode/shared/test-ids";
import type { AgentBotManageViewProps } from "@/agent-bot/contract.js";
import { AgentBotAvatar, AgentBotUnreadDot } from "@/agent-bot/AgentBotAvatar.js";
import { AgentBotGroupDialog } from "@/agent-bot/AgentBotGroupDialog.js";
import { AgentBotRunStateBadge } from "@/agent-bot/AgentBotRunStateBadge.js";
import { refreshAgentBotSnapshot, useAgentBotSnapshot } from "@/agent-bot/agentBotStore.js";
import { resolveAgentBotRunState } from "@/agent-bot/agentBotPresentation.js";
import { Button } from "@/components/ui/button.js";
import { useServices } from "@/hooks/useServices.js";
import { formatTaskRelativeTime } from "@/lib/taskListItemPresentation.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/** 卡片主体是整面的点击区；右上角的设置按钮独立于它，点它不会进入详情。 */
const AgentBotCard = memo(function AgentBotCard({
  bot,
  onOpenDetail,
  onOpenSettings,
}: {
  bot: AgentBotListItem;
  onOpenDetail(): void;
  onOpenSettings(): void;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const openDetailLabel = msg("agentBot.manage.openDetail");
  const settingsLabel = msg("agentBot.form.settingsTitle");
  return (
    // 使命超出省略，悬停卡片时通过 title 看全文。
    <div
      data-testid={testId(TID_AGENT_BOT_CARD, bot.id)}
      className="relative flex min-w-0 flex-col gap-2 rounded-xl border border-card-border bg-card p-4 transition-colors hover:border-border-hover"
      title={bot.description ?? undefined}
    >
      <button
        type="button"
        aria-label={openDetailLabel}
        onClick={onOpenDetail}
        className="absolute inset-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
      />
      <div className="pointer-events-none flex min-w-0 items-center gap-2">
        <AgentBotAvatar name={bot.name} avatar={bot.avatar} className="size-6 rounded-md" />
        <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
          {bot.name}
        </span>
        <AgentBotRunStateBadge state={resolveAgentBotRunState(bot)} />
        <Button
          variant="ghost"
          size="icon-sm"
          className="pointer-events-auto relative text-foreground-subtle hover:text-foreground"
          aria-label={settingsLabel}
          data-testid={testId(TID_AGENT_BOT_CARD_SETTINGS, bot.id)}
          onClick={onOpenSettings}
        >
          <Settings className="size-3.5" />
        </Button>
      </div>
      <p className="pointer-events-none truncate text-ui-sm text-foreground-subtle">
        {bot.description ?? ""}
      </p>
      <p className="pointer-events-none text-ui-xs text-foreground-subtlest">
        {msg("agentBot.manage.chatCount", { count: String(bot.chatCount) })}
        {bot.waitingAskCount > 0
          ? ` · ${msg("agentBot.manage.waitingCount", { count: String(bot.waitingAskCount) })}`
          : ""}
      </p>
    </div>
  );
});

export const AgentBotManageView = memo(function AgentBotManageView({
  workspaceOptions,
  onOpenDetail,
  onOpenGroup,
  onOpenSettings,
}: AgentBotManageViewProps) {
  const { intl } = useZCodeIntl();
  const services = useServices();
  const { bots, groups, loaded, loadFailed } = useAgentBotSnapshot();
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const listSeparator = msg("common.listSeparator");
  const linkedLabel = msg("agentBot.manage.linkedProject");
  const groupRows = useMemo(
    () =>
      groups.map((group) => ({
        group,
        memberNames: group.memberBotIds
          .map((botId) => bots.find((bot) => bot.id === botId)?.name ?? botId)
          .join(listSeparator),
      })),
    [bots, groups, listSeparator],
  );

  return (
    <div data-testid={TID_AGENT_BOT_MANAGE_VIEW} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto flex w-full max-w-4xl flex-col px-4 py-4 md:px-6 md:py-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground-subtle">
              <SlidersHorizontal className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-ui-lg font-medium text-foreground">
                {msg("agentBot.manage.title")}
              </h1>
              <p className="text-ui-sm text-foreground-subtle">{msg("agentBot.manage.subtitle")}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {/* 窄屏下只显示图标，按钮的名称由 aria-label 提供。 */}
              <Button
                variant="outline"
                aria-label={msg("agentBot.newGroup")}
                data-testid={TID_AGENT_BOT_NEW_GROUP}
                onClick={() => setGroupDialogOpen(true)}
              >
                <Users className="size-3.5" />
                <span className="max-sm:hidden">{msg("agentBot.newGroup")}</span>
              </Button>
              <Button
                aria-label={msg("agentBot.newBot")}
                data-testid={TID_AGENT_BOT_NEW}
                onClick={() => onOpenSettings(null)}
              >
                <Plus className="size-3.5" />
                <span className="max-sm:hidden">{msg("agentBot.newBot")}</span>
              </Button>
            </div>
          </div>

          <h2 className="mt-6 mb-3 text-ui-sm font-medium text-foreground-subtle">
            {msg("agentBot.manage.botsSection")}
          </h2>
          {loadFailed ? (
            <p role="alert" className="flex items-center gap-3 text-ui-sm text-foreground-subtle">
              {msg("agentBot.loadFailed")}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refreshAgentBotSnapshot(services)}
              >
                {msg("common.retry")}
              </Button>
            </p>
          ) : null}
          {loaded && bots.length === 0 ? (
            <p className="text-ui-sm text-foreground-subtlest">{msg("agentBot.manage.noBots")}</p>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
            {bots.map((bot) => (
              <AgentBotCard
                key={bot.id}
                bot={bot}
                onOpenDetail={() => onOpenDetail(bot.id)}
                onOpenSettings={() => onOpenSettings(bot.id)}
              />
            ))}
          </div>

          <h2 className="mt-6 mb-2 text-ui-sm font-medium text-foreground-subtle">
            {msg("agentBot.manage.groupsSection")}
          </h2>
          {loaded && groups.length === 0 ? (
            <p className="text-ui-sm text-foreground-subtlest">{msg("agentBot.manage.noGroups")}</p>
          ) : null}
          <div className="flex min-w-0 flex-col">
            {groupRows.map(({ group, memberNames }) => (
              <button
                key={group.id}
                type="button"
                onClick={() => onOpenGroup(group.id)}
                className="flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/30"
              >
                <Users className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-ui-base text-foreground">{group.name}</span>
                    {group.unread ? <AgentBotUnreadDot /> : null}
                  </span>
                  <span className="block truncate text-ui-sm text-foreground-subtle">
                    {msg("agentBot.manage.memberLine", {
                      count: String(group.memberBotIds.length),
                      names: memberNames,
                    })}
                    {group.workspacePath ? ` · ${linkedLabel}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-ui-xs text-foreground-subtlest tabular-nums">
                  {formatTaskRelativeTime(group.createdAt, intl)}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      {groupDialogOpen ? (
        <AgentBotGroupDialog
          bots={bots}
          workspaceOptions={workspaceOptions}
          onClose={() => setGroupDialogOpen(false)}
        />
      ) : null}
    </div>
  );
});
