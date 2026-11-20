// 生命周期状态徽标：语义色 + 可读文本（DESIGN.md：不得仅靠颜色表达状态）。
import { memo } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { TaskLifecycleStatus } from "../contract.js";

const STATUS_CLASS: Record<TaskLifecycleStatus, string> = {
  pending_confirm: "bg-tag text-foreground-subtle",
  in_progress: "bg-progress-surface text-progress-surface-foreground",
  blocked: "bg-warning-surface text-warning-surface-foreground",
  in_review: "bg-interaction-confirmation-surface text-interaction-confirmation-foreground",
  completed: "bg-success-surface text-success-surface-foreground",
  cancelled: "bg-tag text-foreground-subtle",
  archived: "bg-tag text-foreground-subtlest",
};

export const TaskLifecycleBadge = memo(function TaskLifecycleBadge({
  status,
}: {
  status: TaskLifecycleStatus;
}) {
  const { intl } = useZCodeIntl();
  return (
    <span
      data-testid="task-lifecycle-badge"
      data-status={status}
      className={`shrink-0 rounded-md px-1.5 py-0.5 text-ui-xs font-medium ${STATUS_CLASS[status]}`}
    >
      {intl.formatMessage({ id: `taskLifecycle.status.${status}` })}
    </span>
  );
});
