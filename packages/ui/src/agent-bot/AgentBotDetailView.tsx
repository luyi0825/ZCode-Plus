// Bot 详情页（docs/agent-bot-design.md §8.4）：页头 + 后端 / 工作区 / 技能标签 + 任务 / 会话 / 待答复三个页签。
import { Activity, Clock3, Cpu, Folder, MessageSquare, Plus, Wrench } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { AgentBotAskRecord, AgentBotAskState } from "@zcode/shared";
import { TID_AGENT_BOT_DETAIL_VIEW } from "@zcode/shared/test-ids";
import type { AgentBotDetailViewProps } from "@/agent-bot/contract.js";
import { AgentBotAvatar, AgentBotUnreadDot } from "@/agent-bot/AgentBotAvatar.js";
import { AgentBotRunStateBadge } from "@/agent-bot/AgentBotRunStateBadge.js";
import { useAgentBotSnapshot } from "@/agent-bot/agentBotStore.js";
import {
  agentBotBackendKey,
  resolveAgentBotRunState,
  selectIncomingHandoffs,
  selectOutstandingAsks,
} from "@/agent-bot/agentBotPresentation.js";
import { useAgentBotBackendOptions } from "@/agent-bot/useAgentBotBackendOptions.js";
import { useCreateAgentBotChat, useOpenAgentBotChat } from "@/agent-bot/useAgentBotActions.js";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { toast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { cn } from "@/components/lib/utils.js";
import { useRelativeTime } from "@/lib/relativeTime.js";

const CHIP_CLASS =
  "inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md bg-surface px-2 text-ui-sm text-foreground-subtle";
const ROW_CLASS =
  "flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/30";
/** 只读行：不可点击，不给出可点击的悬停反馈。 */
const STATIC_ROW_CLASS = "flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left";
const ASK_STATE_CLASS: Record<AgentBotAskState, string> = {
  pending: "bg-progress-surface text-progress-surface-foreground",
  answered: "bg-tag text-foreground-subtle",
  unanswered: "bg-tag text-foreground-subtle",
  cancelled: "bg-tag text-foreground-subtle",
  failed: "bg-destructive-surface text-destructive-surface-foreground",
  expired: "bg-destructive-surface text-destructive-surface-foreground",
};

function AskStateBadge({ state }: { state: AgentBotAskState }) {
  const { intl } = useZCodeIntl();
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-md px-2 text-ui-xs font-medium",
        ASK_STATE_CLASS[state],
      )}
    >
      {intl.formatMessage({ id: `agentBot.ask.state.${state}` })}
    </span>
  );
}

type DetailTab = "tasks" | "chats" | "asks";

export const AgentBotDetailView = memo(function AgentBotDetailView({
  botId,
  onOpenManage,
}: AgentBotDetailViewProps) {
  const { agentBotMailService } = useServices();
  const { intl } = useZCodeIntl();
  const { bots, chats, groups, loaded, revision } = useAgentBotSnapshot();
  const backendOptions = useAgentBotBackendOptions();
  const openChat = useOpenAgentBotChat();
  const createChat = useCreateAgentBotChat();
  const relativeTime = useRelativeTime();
  const [asks, setAsks] = useState<AgentBotAskRecord[]>([]);
  const [tab, setTab] = useState<DetailTab>("tasks");
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const bot = bots.find((item) => item.id === botId) ?? null;
  const botChats = useMemo(
    () =>
      chats
        .filter((chat) => chat.botId === botId)
        .sort((left, right) => right.updatedAt - left.updatedAt),
    [chats, botId],
  );

  // ask 不在共享快照里：进入详情页时读取，快照每次更新（广播后的重读）后再读一次。
  useEffect(() => {
    let cancelled = false;
    agentBotMailService
      .listAsks(botId)
      .then((result) => {
        if (!cancelled) setAsks(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[agent-bot] 读取待答复记录失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [agentBotMailService, botId, revision]);

  // Bot 已被删除时不再停留在一页空详情上。
  const missing = loaded && !bot;
  useEffect(() => {
    if (missing) onOpenManage();
  }, [missing, onOpenManage]);
  if (!bot) return null;

  const backendLabel =
    backendOptions.find(
      (option) => agentBotBackendKey(option.backend) === agentBotBackendKey(bot.backend),
    )?.label ??
    (bot.backend.kind === "zcode-cli"
      ? msg("agentBot.detail.builtinBackend")
      : bot.backend.agentBackendId);
  const tasks = selectIncomingHandoffs(asks, botId);
  const outstandingAsks = selectOutstandingAsks(asks, botId);
  const senderLabel = (ask: AgentBotAskRecord): string => {
    // 联合类型的收窄进不了回调，先落到局部常量。
    const from = ask.from;
    if (from.kind === "user") return msg("agentBot.ask.sender.user");
    if (from.kind === "group") {
      return msg("agentBot.ask.sender.group", {
        name: groups.find((group) => group.id === from.groupId)?.name ?? from.groupId,
      });
    }
    return bots.find((item) => item.id === from.botId)?.name ?? from.botId;
  };
  const targetLabel = (ask: AgentBotAskRecord) =>
    msg("agentBot.ask.target", {
      name: bots.find((item) => item.id === ask.toBotId)?.name ?? ask.toBotId,
    });
  const cancelAsk = async (askId: string) => {
    try {
      await agentBotMailService.cancelAsk(askId);
      toast(msg("agentBot.ask.cancelled"));
    } catch (error) {
      logger.warn("[agent-bot] 取消待答复请求失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  return (
    <div data-testid={TID_AGENT_BOT_DETAIL_VIEW} className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-4 pt-4 md:px-6 md:pt-6">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <AgentBotAvatar name={bot.name} avatar={bot.avatar} />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h1 className="min-w-0 truncate text-ui-lg font-medium text-foreground">
                  {bot.name}
                </h1>
                <AgentBotRunStateBadge state={resolveAgentBotRunState(bot)} />
              </div>
              <p
                className="truncate text-ui-sm text-foreground-subtle"
                title={bot.description ?? undefined}
              >
                {bot.description ?? ""}
              </p>
            </div>
            <Button onClick={() => void createChat(bot.id)}>
              <Plus className="size-3.5" />
              {msg("agentBot.newChat")}
            </Button>
          </div>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            <span className={CHIP_CLASS}>
              <Cpu className="size-3.5 shrink-0" aria-hidden="true" />
              {backendLabel}
            </span>
            <span className={cn(CHIP_CLASS, "font-mono")} title={bot.workspacePath ?? undefined}>
              <Folder className="size-3.5 shrink-0" aria-hidden="true" />
              {bot.workspacePath ?? msg("agentBot.detail.noWorkspace")}
            </span>
            {bot.skills.map((skill) => (
              <span key={skill} className={CHIP_CLASS}>
                <Wrench className="size-3.5 shrink-0" aria-hidden="true" />
                {skill}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 md:px-6 md:pb-6">
        <div className="mx-auto flex w-full max-w-4xl flex-col">
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as DetailTab)}
            className="mt-4 gap-3"
          >
            <TabsList>
              <TabsTrigger value="tasks">
                <Activity className="size-3.5" aria-hidden="true" />
                {msg("agentBot.detail.tab.tasks")}
                <span className="tabular-nums text-foreground-subtle">{tasks.length}</span>
              </TabsTrigger>
              <TabsTrigger value="chats">
                <MessageSquare className="size-3.5" aria-hidden="true" />
                {msg("agentBot.detail.tab.chats")}
                <span className="tabular-nums text-foreground-subtle">{botChats.length}</span>
              </TabsTrigger>
              <TabsTrigger value="asks">
                <Clock3 className="size-3.5" aria-hidden="true" />
                {msg("agentBot.detail.tab.asks")}
                <span className="tabular-nums text-foreground-subtle">
                  {outstandingAsks.length}
                </span>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="tasks" className="flex min-w-0 flex-col">
              {tasks.length === 0 ? (
                <p className="px-3 py-2 text-ui-sm text-foreground-subtlest">
                  {msg("agentBot.detail.noTasks")}
                </p>
              ) : (
                tasks.map((ask) => (
                  <button
                    key={ask.id}
                    type="button"
                    className={ROW_CLASS}
                    onClick={() => void openChat(botId, ask.chatId)}
                  >
                    <AskStateBadge state={ask.state} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui-base text-foreground">
                        {ask.subject}
                      </span>
                      <span className="block truncate text-ui-sm text-foreground-subtle">
                        {msg("agentBot.ask.source", { source: senderLabel(ask) })}
                      </span>
                    </span>
                  </button>
                ))
              )}
            </TabsContent>

            <TabsContent value="chats" className="flex min-w-0 flex-col">
              {botChats.length === 0 ? (
                <p className="px-3 py-2 text-ui-sm text-foreground-subtlest">
                  {msg("agentBot.detail.noChats")}
                </p>
              ) : (
                botChats.map((chat) => (
                  <button
                    key={chat.id}
                    type="button"
                    className={ROW_CLASS}
                    onClick={() => void openChat(botId, chat.id)}
                  >
                    <MessageSquare
                      className="size-4 shrink-0 text-foreground-subtle"
                      aria-hidden="true"
                    />
                    {chat.color ? (
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: chat.color }}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui-base text-foreground">
                        {chat.title}
                      </span>
                      {chat.groupId ? (
                        <span className="block truncate text-ui-sm text-foreground-subtle">
                          {msg("agentBot.detail.groupChat", {
                            name:
                              groups.find((group) => group.id === chat.groupId)?.name ??
                              chat.groupId,
                          })}
                        </span>
                      ) : null}
                    </span>
                    {chat.unread ? <AgentBotUnreadDot /> : null}
                    <span className="shrink-0 text-ui-sm text-foreground-subtlest">
                      {relativeTime(chat.updatedAt)}
                    </span>
                  </button>
                ))
              )}
            </TabsContent>

            <TabsContent value="asks" className="flex min-w-0 flex-col">
              {outstandingAsks.length === 0 ? (
                <p className="px-3 py-2 text-ui-sm text-foreground-subtlest">
                  {msg("agentBot.detail.noAsks")}
                </p>
              ) : (
                outstandingAsks.map((ask) => (
                  <div key={ask.id} className={STATIC_ROW_CLASS}>
                    <span className="inline-flex h-5 shrink-0 items-center rounded-md bg-tag px-2 text-ui-xs font-medium text-foreground-subtle">
                      {msg(`agentBot.ask.type.${ask.type}`)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="min-w-0 truncate text-ui-base text-foreground">
                          {ask.subject}
                        </span>
                        <AskStateBadge state={ask.state} />
                      </span>
                      <span className="block truncate text-ui-sm text-foreground-subtle">
                        {targetLabel(ask)}
                      </span>
                    </span>
                    {ask.state === "pending" ? (
                      <Button variant="outline" size="sm" onClick={() => void cancelAsk(ask.id)}>
                        {msg("common.cancel")}
                      </Button>
                    ) : null}
                  </div>
                ))
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
});
