// 侧栏 Bot 行悬停资料卡：头像、名称、运行状态与最近消息摘要（从 AgentBotSidebarSection 抽出，控制该文件行数）。
import { Home, LoaderCircle, MessageSquare } from "lucide-react";
import type { AgentBotListItem } from "@zcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { AgentBotAvatar } from "@/agent-bot/AgentBotAvatar.js";
import type { AgentBotRunState } from "@/agent-bot/agentBotPresentation.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useRelativeTime } from "@/lib/relativeTime.js";

export function AgentBotProfileCard({
  bot,
  runState,
  preview,
  lastMessageAt,
  homeChatId,
  onOpenHome,
}: {
  bot: Pick<AgentBotListItem, "id" | "name" | "avatar">;
  runState: AgentBotRunState;
  preview: string;
  lastMessageAt: number | undefined;
  homeChatId: string | null;
  onOpenHome(chatId: string): void;
}) {
  const { intl } = useZCodeIntl();
  const relativeTime = useRelativeTime();
  const homeLabel = intl.formatMessage({ id: "agentBot.sidebar.openHomeChat" });
  return (
    <>
      <div className="flex items-start gap-3 p-4">
        <AgentBotAvatar name={bot.name} avatar={bot.avatar} className="size-12 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquare className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
            <span className="min-w-0 truncate text-ui-lg font-semibold text-foreground">{bot.name}</span>
          </div>
          <div className="mt-1.5 flex items-center gap-2 text-ui-sm text-foreground-subtle">
            {runState === "running" ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <span
                className={cn(
                  "size-2 rounded-full",
                  runState === "disabled" ? "bg-warning" : "border border-foreground-subtlest",
                )}
                aria-hidden="true"
              />
            )}
            {intl.formatMessage({ id: `agentBot.status.${runState}` })}
          </div>
        </div>
        <ControlHintTooltip title={homeLabel}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!homeChatId}
            aria-label={homeLabel}
            data-testid={`agent-bot-hover-home-${bot.id}`}
            onClick={() => {
              if (!homeChatId) return;
              onOpenHome(homeChatId);
            }}
          >
            <Home className="size-4" aria-hidden="true" />
          </Button>
        </ControlHintTooltip>
      </div>
      {preview ? (
        // 截断层不能带垂直 padding：overflow 会把第 4 行裁在 padding 区里露出半行；
        // 也不能用无单位行高（预留与绘制行高不一致，同样会挤进第 4 行）。留白交给外层。
        <div className="border-t border-border px-4 py-3 text-ui-base text-foreground">
          <div className="line-clamp-3 break-words">
            {lastMessageAt ? (
              <span className="text-foreground-subtle">{relativeTime(lastMessageAt)} · </span>
            ) : null}
            {preview}
          </div>
        </div>
      ) : null}
    </>
  );
}
