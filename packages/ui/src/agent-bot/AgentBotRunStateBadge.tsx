// Bot 运行状态标签：停用 / 空闲 / 运行中。状态色只用于真实状态，并且始终带可读文字。
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { AgentBotRunState } from "@/agent-bot/agentBotPresentation.js";

const STATE_CLASS: Record<AgentBotRunState, string> = {
  disabled: "bg-warning-surface text-warning-surface-foreground",
  idle: "bg-tag text-foreground-subtle",
  running: "bg-progress-surface text-progress-surface-foreground",
};

export function AgentBotRunStateBadge({
  state,
  className,
}: {
  state: AgentBotRunState;
  className?: string;
}) {
  const { intl } = useZCodeIntl();
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-md px-2 text-ui-xs font-medium",
        STATE_CLASS[state],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full",
          state === "idle" ? "bg-foreground-subtlest" : "bg-current",
        )}
      />
      {intl.formatMessage({ id: `agentBot.status.${state}` })}
    </span>
  );
}
