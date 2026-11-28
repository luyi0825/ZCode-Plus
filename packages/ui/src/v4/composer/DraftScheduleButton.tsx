import {
  AUTOMATION_CREATE_LIMIT,
  isAutomationCreateLimitError,
} from "@zcode/shared";
import {
  TID_DRAFT_SCHEDULE_BUTTON,
  TID_DRAFT_SCHEDULE_CONFIRM,
  TID_DRAFT_SCHEDULE_DATETIME_INPUT,
} from "@zcode/shared/test-ids";
import { Clock } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.js";
import { toast as showToast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  buildOneShotCronExpr,
  defaultScheduleTarget,
  deriveDraftScheduleTitle,
  formatDateTimeLocalValue,
  formatScheduleTargetTime,
  parseDateTimeLocalValue,
} from "@/v4/composer/draftScheduleTime.js";
import { useComposerDraftSchedule } from "@/v4/composer/composerDraftScheduleContext.js";

/**
 * 新建任务草稿顶栏的「定时执行一次」入口：把当前草稿正文注册为一次性自动化任务
 * （recurring=false + maxRuns=1 + 固定日历 cron），到点由桌面调度器创建任务执行。
 * 仅桌面草稿态渲染；server 模式无调度器，调用方负责隐藏。见 docs/ui/draft-composer-scheduled-task.md。
 */
export function DraftScheduleButton({
  workspacePath,
  workspaceIdentity,
  projectId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  projectId?: string | null;
}) {
  const { intl, locale } = useZCodeIntl();
  const { zcodeAgentService } = useServices();
  const scheduleApi = useComposerDraftSchedule();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [targetValue, setTargetValue] = useState(() =>
    formatDateTimeLocalValue(defaultScheduleTarget(Date.now())),
  );
  const hasDraftText = scheduleApi?.hasDraftText ?? false;
  const scheduleReady = hasDraftText && Boolean(zcodeAgentService);
  if (!scheduleApi) return null;

  const handleConfirm = async () => {
    const target = parseDateTimeLocalValue(targetValue);
    if (!target || !zcodeAgentService || submitting) return;
    // 陈旧目标在 UI 拒绝；服务层 StaleOneShot 校验只作并发兜底。
    if (target.getTime() <= Date.now()) {
      showToast(
        intl.formatMessage({ id: "automations.draftSchedule.pastToast" }),
      );
      return;
    }
    const prompt = scheduleApi.getDraftText().trim();
    setSubmitting(true);
    try {
      await zcodeAgentService.createAutomation({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        projectId,
        title: deriveDraftScheduleTitle(prompt),
        cronExpr: buildOneShotCronExpr(target),
        prompt,
        recurring: false,
        maxRuns: 1,
      });
      scheduleApi.clearDraftText();
      setOpen(false);
      showToast(
        intl.formatMessage(
          { id: "automations.draftSchedule.successToast" },
          {
            time: formatScheduleTargetTime(target, locale),
          },
        ),
      );
    } catch (error) {
      showToast(
        intl.formatMessage(
          {
            id: isAutomationCreateLimitError(error)
              ? "automations.error.createLimit"
              : "automations.error.create",
          },
          { limit: String(AUTOMATION_CREATE_LIMIT) },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const buttonLabel = intl.formatMessage({
    id: "automations.draftSchedule.open",
  });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // 打开时重算默认目标：上次打开留下的默认值可能已经过去。
        if (next)
          setTargetValue(
            formatDateTimeLocalValue(defaultScheduleTarget(Date.now())),
          );
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="rounded-full text-foreground-subtle"
          disabled={!scheduleReady}
          aria-label={buttonLabel}
          data-testid={TID_DRAFT_SCHEDULE_BUTTON}
        >
          <Clock className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-72 p-3 [app-region:no-drag]"
      >
        <div className="mb-1 text-ui-sm font-medium text-foreground">
          {intl.formatMessage({ id: "automations.draftSchedule.title" })}
        </div>
        <div className="mb-3 text-ui-xs text-foreground-subtlest">
          {intl.formatMessage({ id: "automations.draftSchedule.hint" })}
        </div>
        <input
          type="datetime-local"
          value={targetValue}
          onChange={(event) => setTargetValue(event.target.value)}
          data-testid={TID_DRAFT_SCHEDULE_DATETIME_INPUT}
          className="h-9 w-full rounded-lg border border-input-border bg-input px-3 text-ui-base text-foreground outline-hidden transition-colors hover:border-input-border-hover focus:border-input-border-hover"
        />
        <Button
          type="button"
          className="mt-3 w-full"
          disabled={!scheduleReady || submitting}
          onClick={() => void handleConfirm()}
          data-testid={TID_DRAFT_SCHEDULE_CONFIRM}
        >
          {intl.formatMessage({ id: "automations.draftSchedule.confirm" })}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
