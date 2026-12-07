import type { ZCodeSavedWorkflowRun } from "@zcode/shared";
import { TID_WORKFLOW_PLUS_CARD_PROGRESS } from "@zcode/shared";
import { testId } from "@zcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

interface WorkflowPlusProgressProps {
  entryName: string;
  run: ZCodeSavedWorkflowRun;
  canOpen: boolean;
  onOpen: () => void;
}

/** 卡片内的活动 run 摘要；执行事实来自 workflows/runs，本组件只展示与转发打开动作。 */
export function WorkflowPlusProgress({
  entryName,
  run,
  canOpen,
  onOpen,
}: WorkflowPlusProgressProps) {
  const { intl } = useZCodeIntl();
  const progress = run.progress;
  if (!progress) return null;

  return (
    <button
      type="button"
      disabled={!canOpen}
      data-testid={testId(TID_WORKFLOW_PLUS_CARD_PROGRESS, entryName)}
      data-workflow-run-id={run.runId}
      className={cn(
        "mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-left text-ui-xs",
        canOpen && "hover:text-foreground",
      )}
      onClick={onOpen}
    >
      <span className="text-foreground-subtle">
        {intl.formatMessage({ id: `chat.toolCall.workflow.run.status.${run.status}` })}
      </span>
      {progress.currentPhase ? (
        <span className="min-w-0 truncate text-foreground-subtle" title={progress.currentPhase}>
          {progress.currentPhase}
        </span>
      ) : null}
      <span className="font-mono tabular-nums text-foreground-subtlest">
        {intl.formatMessage(
          { id: "chat.toolCall.workflow.card.steps" },
          { done: progress.settledSteps, total: progress.totalSteps },
        )}
      </span>
      {progress.runningSteps > 0 ? (
        <span className="text-foreground-subtlest">
          {intl.formatMessage(
            { id: "chat.toolCall.workflow.getRun.runningNodes" },
            { count: progress.runningSteps },
          )}
        </span>
      ) : null}
      {progress.failedSteps > 0 ? (
        <span className="text-destructive">
          {intl.formatMessage(
            { id: "chat.toolCall.workflow.timeline.roster.failed" },
            { count: progress.failedSteps },
          )}
        </span>
      ) : null}
    </button>
  );
}
