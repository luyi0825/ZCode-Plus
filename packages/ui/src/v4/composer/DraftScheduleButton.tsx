import {
  AUTOMATION_CREATE_LIMIT,
  isAutomationCreateLimitError,
  type ModelSelection,
  type ZCodeAutomation,
  type ZCodeTaskMode,
} from "@zcode/shared";
import { submissionModeSchema } from "@zcode/shared/zcode-protocol-v4";
import {
  TID_DRAFT_SCHEDULE_BUTTON,
  TID_DRAFT_SCHEDULE_CONFIRM,
  TID_DRAFT_SCHEDULE_CHIP,
  TID_DRAFT_SCHEDULE_AUTOMATION_ENTRY,
  TID_SESSION_SCHEDULE_BUTTON,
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
import { TimeOfDayPicker, padScheduleValue } from "@/draft-schedule/schedulePickers.js";
import {
  OptionalEndDatePicker,
  ScheduleTargetPicker,
} from "@/draft-schedule/scheduleTargetPicker.js";
import {
  buildIntervalAnchorCronExpr,
  buildOneShotCronExpr,
  buildQuickScheduleChips,
  buildRecurrenceCronExpr,
  defaultScheduleTarget,
  deriveDraftScheduleTitle,
  endOfDayTimestamp,
  formatDateTimeLocalValue,
  formatScheduleTargetTime,
  parseDateTimeLocalValue,
  submissionModeToTaskMode,
  type RecurrencePreset,
} from "@/v4/composer/draftScheduleTime.js";
import { useComposerDraftSchedule } from "@/v4/composer/composerDraftScheduleContext.js";

/**
 * 新建任务草稿顶栏的定时入口（docs/ui/session-scheduled-send.md）：两层语义。
 * 默认「会话延迟发送」＝一次性排期（tier=session-delayed），快捷 chips + 自定义时刻；
 * 次级「存为自动化…」＝周期任务（recurring + 周期规则 + 可选结束条件），进自动化体系。
 * 到点由桌面调度器执行；仅桌面草稿态渲染，server 模式无调度器，调用方负责隐藏。
 * 排期快照携带模型选型与权限模式（composer 同源），执行时不回退 workspace 默认。
 */
export function DraftScheduleButton({
  workspacePath,
  workspaceIdentity,
  projectId,
  onScheduled,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  projectId?: string | null;
  /** 排期成功回调：把创建响应（含 nextRunAt）交给 shell 渲染反馈胶囊。 */
  onScheduled?: (automation: ZCodeAutomation) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { zcodeAgentService } = useServices();
  const scheduleApi = useComposerDraftSchedule();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [targetValue, setTargetValue] = useState(() =>
    formatDateTimeLocalValue(defaultScheduleTarget(Date.now())),
  );
  /** 快捷 chip 选中的相对延迟；手动改时刻即清空，改走 datetime 权威。 */
  const [relativeDelayMinutes, setRelativeDelayMinutes] = useState<number | undefined>();
  /** 弹层两层语义：默认一次性排期；「存为自动化…」切换到周期配置。 */
  const [automationMode, setAutomationMode] = useState(false);
  const [recurrence, setRecurrence] = useState<RecurrencePreset>("daily");
  const [recurrenceTime, setRecurrenceTime] = useState("09:00");
  const [customInterval, setCustomInterval] = useState("1");
  const [customUnit, setCustomUnit] = useState<"hourly" | "daily">("daily");
  const [endDate, setEndDate] = useState("");
  const hasDraftText = scheduleApi?.hasDraftText ?? false;
  const scheduleReady = hasDraftText && Boolean(zcodeAgentService);
  if (!scheduleApi) return null;

  const chips = buildQuickScheduleChips(Date.now());

  const handleConfirmOneShot = async () => {
    const target = parseDateTimeLocalValue(targetValue);
    if (!zcodeAgentService || submitting) return;
    // 陈旧目标在 UI 拒绝；服务层 StaleOneShot 校验只作并发兜底。
    // 相对延迟 chip 的权威锚点在服务层，UI 只拦截明显过期输入。
    if (!relativeDelayMinutes) {
      if (!target || target.getTime() <= Date.now()) {
        showToast(intl.formatMessage({ id: "automations.draftSchedule.pastToast" }));
        return;
      }
    }
    const prompt = scheduleApi.getDraftText().trim();
    const config = scheduleApi.getScheduleConfig();
    // cronExpr 是协议必填；相对 chip 路径下服务层会用真实时刻换算覆盖它，仅作占位。
    const effectiveTarget = target ?? defaultScheduleTarget(Date.now());
    const taskMode = config.mode
      ? (submissionModeSchema.safeParse(config.mode).data ?? undefined)
      : undefined;
    setSubmitting(true);
    try {
      const created = await zcodeAgentService.createAutomation({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        projectId,
        title: deriveDraftScheduleTitle(prompt),
        cronExpr: buildOneShotCronExpr(effectiveTarget),
        // 相对 chip 走服务层真实时刻换算；自定义时刻用一次性日历 cron。
        ...(relativeDelayMinutes ? { relativeDelayMinutes } : {}),
        prompt,
        recurring: false,
        // Bug 原因（用户实测「创建失败，请重试」）：相对延迟 chip 由服务层真实时钟固定只跑
        // 一次，带 maxRuns 会被 InvalidAutomationRelativeDelayError 拒绝（automationService.ts
        // 「相对延迟任务固定只运行一次，不能设置 maxRuns」）；仅自定义时刻路径带 maxRuns: 1。
        ...(relativeDelayMinutes ? {} : { maxRuns: 1 }),
        // 会话延迟发送分型 + 配置快照：执行时按排期快照，不回退 workspace 默认。
        tier: "session-delayed",
        ...(config.modelSelection ? { modelSelection: config.modelSelection } : {}),
        ...(taskMode ? { mode: submissionModeToTaskMode(taskMode) } : {}),
      });
      // 反馈胶囊指针 + 首帧投影；展示内容后续由胶囊回源刷新。
      onScheduled?.(created);
      scheduleApi.clearDraftText();
      setOpen(false);
      showToast(
        intl.formatMessage(
          { id: "automations.draftSchedule.successToast" },
          {
            // Bug 原因：一次性 cron 不含年份，用户所选时刻可能与实际下次触发点不一致
            // （如跨年目标回卷到下一年）；toast 与反馈胶囊统一展示创建响应的权威 nextRunAt。
            time: formatScheduleTargetTime(
              created.nextRunAt !== undefined ? new Date(created.nextRunAt) : effectiveTarget,
              locale,
            ),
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

  const handleConfirmAutomation = async () => {
    const [hour = NaN, minute = NaN] = recurrenceTime.split(":").map(Number);
    if (!zcodeAgentService || submitting) return;
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return;
    const interval = Number(customInterval);
    const prompt = scheduleApi.getDraftText().trim();
    const config = scheduleApi.getScheduleConfig();
    const taskMode = config.mode
      ? (submissionModeSchema.safeParse(config.mode).data ?? undefined)
      : undefined;
    setSubmitting(true);
    try {
      const created = await zcodeAgentService.createAutomation({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        projectId,
        title: deriveDraftScheduleTitle(prompt),
        // 预设走重复 cron；自定义走 intervalUnit+interval carrier，服务层归一化为权威 scheduleRule。
        ...(recurrence === "custom" && Number.isInteger(interval) && interval >= 1
          ? {
              intervalUnit: customUnit,
              interval,
              cronExpr: buildIntervalAnchorCronExpr(hour, minute),
            }
          : { cronExpr: buildRecurrenceCronExpr(recurrence, hour, minute) }),
        prompt,
        recurring: true,
        ...(endOfDayTimestamp(endDate) ? { endAt: endOfDayTimestamp(endDate) } : {}),
        ...(config.modelSelection ? { modelSelection: config.modelSelection } : {}),
        ...(taskMode ? { mode: submissionModeToTaskMode(taskMode) } : {}),
      });
      onScheduled?.(created);
      scheduleApi.clearDraftText();
      setOpen(false);
      showToast(
        intl.formatMessage(
          { id: "automations.draftSchedule.automationToast" },
          {
            time: formatScheduleTargetTime(
              created.nextRunAt !== undefined ? new Date(created.nextRunAt) : new Date(),
              locale,
            ),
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
        // 打开时重算默认目标与 chips：上次打开留下的默认值可能已经过去。
        if (next) {
          setTargetValue(formatDateTimeLocalValue(defaultScheduleTarget(Date.now())));
          setRelativeDelayMinutes(undefined);
        }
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
          {intl.formatMessage({
            id: automationMode
              ? "automations.draftSchedule.automationTitle"
              : "automations.draftSchedule.title",
          })}
        </div>
        <div className="mb-3 text-ui-xs text-foreground-subtlest">
          {intl.formatMessage({
            id: automationMode
              ? "automations.draftSchedule.automationHint"
              : "automations.draftSchedule.hint",
          })}
        </div>
        {automationMode ? (
          <div className="space-y-2">
            <div className="flex gap-1">
              {(["daily", "workday", "weekly", "custom"] as const).map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  variant={recurrence === preset ? "default" : "outline"}
                  size="sm"
                  className="h-7 flex-1 px-2 text-ui-xs"
                  onClick={() => setRecurrence(preset)}
                >
                  {intl.formatMessage({
                    id: `automations.draftSchedule.recurrence.${preset}`,
                  })}
                </Button>
              ))}
            </div>
            {recurrence === "custom" ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={customInterval}
                  onChange={(event) => setCustomInterval(event.target.value)}
                  className="h-9 w-16 rounded-lg border border-input-border bg-input px-2 text-ui-base text-foreground outline-hidden"
                  aria-label={intl.formatMessage({
                    id: "automations.draftSchedule.customInterval",
                  })}
                />
                <select
                  value={customUnit}
                  onChange={(event) =>
                    setCustomUnit(event.target.value === "hourly" ? "hourly" : "daily")
                  }
                  className="h-9 flex-1 rounded-lg border border-input-border bg-input px-2 text-ui-base text-foreground outline-hidden"
                  aria-label={intl.formatMessage({
                    id: "automations.draftSchedule.customUnit",
                  })}
                >
                  <option value="daily">
                    {intl.formatMessage({ id: "automations.draftSchedule.customDays" })}
                  </option>
                  <option value="hourly">
                    {intl.formatMessage({ id: "automations.draftSchedule.customHours" })}
                  </option>
                </select>
              </div>
            ) : null}
            {/* 应用内时/分滚动列（与自动化编辑页同一 TimeOfDayPicker），替代亮色原生 time 弹层。 */}
            <div className="flex justify-center">
              <TimeOfDayPicker
                hour={Number(recurrenceTime.slice(0, 2))}
                minute={Number(recurrenceTime.slice(3, 5))}
                ariaLabel={intl.formatMessage({ id: "automations.draftSchedule.timeLabel" })}
                onChange={(hour, minute) =>
                  setRecurrenceTime(`${padScheduleValue(hour)}:${padScheduleValue(minute)}`)
                }
              />
            </div>
            <OptionalEndDatePicker
              value={endDate}
              onValueChange={setEndDate}
              locale={locale}
              ariaLabel={intl.formatMessage({ id: "automations.draftSchedule.endDateLabel" })}
            />
            <Button
              type="button"
              className="w-full"
              disabled={!scheduleReady || submitting}
              onClick={() => void handleConfirmAutomation()}
              data-testid={TID_DRAFT_SCHEDULE_CONFIRM}
            >
              {intl.formatMessage({ id: "automations.draftSchedule.confirmAutomation" })}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-foreground-subtle"
              onClick={() => setAutomationMode(false)}
            >
              {intl.formatMessage({ id: "automations.draftSchedule.backToOneShot" })}
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex gap-1">
              {chips.map((chip) => (
                <Button
                  key={chip.id}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 flex-1 px-2 text-ui-xs"
                  title={formatScheduleTargetTime(chip.target, locale)}
                  data-testid={`${TID_DRAFT_SCHEDULE_CHIP}-${chip.id}`}
                  onClick={() => {
                    setRelativeDelayMinutes(chip.relativeDelayMinutes);
                    setTargetValue(formatDateTimeLocalValue(chip.target));
                  }}
                >
                  {intl.formatMessage({
                    id: `automations.draftSchedule.chip.${chip.id}`,
                  })}
                </Button>
              ))}
            </div>
            {/* 应用内日期/时刻选择（session-scheduled-send.md「弹层时间控件」）：替代原生
                datetime-local——其系统弹层为亮色主题，与应用设计体系脱节。 */}
            <ScheduleTargetPicker
              value={targetValue}
              onValueChange={(value) => {
                // 手动改日期/时刻即放弃相对 chip 语义，picker 成为权威输入。
                setRelativeDelayMinutes(undefined);
                setTargetValue(value);
              }}
              locale={locale}
              dateAriaLabel={intl.formatMessage({ id: "automations.draftSchedule.dateLabel" })}
              timeAriaLabel={intl.formatMessage({ id: "automations.draftSchedule.timeLabel" })}
            />
            <div className="text-ui-xs text-foreground-subtlest">
              {intl.formatMessage({ id: "automations.draftSchedule.richContextHint" })}
            </div>
            <Button
              type="button"
              className="w-full"
              disabled={!scheduleReady || submitting}
              onClick={() => void handleConfirmOneShot()}
              data-testid={TID_DRAFT_SCHEDULE_CONFIRM}
            >
              {intl.formatMessage({ id: "automations.draftSchedule.confirm" })}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-foreground-subtle"
              onClick={() => setAutomationMode(true)}
              data-testid={TID_DRAFT_SCHEDULE_AUTOMATION_ENTRY}
            >
              {intl.formatMessage({ id: "automations.draftSchedule.automationEntry" })}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * 进行中会话 composer 的定时发送入口（docs/ui/session-scheduled-send.md，tier=A）。
 * 把当前草稿正文排期为一次性会话延迟发送：创建时携带 targetTaskId 绑定当前会话，
 * 到点经既有绑定投递链路（resumeTask + sendPrompt）送回本会话；busy 输入由 CLI/runtime
 * CommandInbox 串行 admission，不经 UI 旁路。仅桌面渲染，调用方负责门控。
 * 配置快照（模型/权限模式）取当前会话投影，执行时不回退 workspace 默认。
 */
export function SessionScheduleButton({
  sessionId,
  workspacePath,
  workspaceIdentity,
  getPrompt,
  clearPrompt,
  getScheduleConfig,
  onScheduled,
  disabled,
}: {
  /** 当前会话的 task id；到点投递回该会话。 */
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  /** 编辑器正文实时纯文本（ref 读取，含未持久化输入）。 */
  getPrompt(): string;
  /** 排期成功后清空编辑器正文，与提交结算后的清空同一路径。 */
  clearPrompt(): void;
  /** 会话配置快照：模型选型与提交模式（当前投影）。 */
  getScheduleConfig(): { modelSelection?: ModelSelection; mode?: string };
  /**
   * 排期成功回调：把创建响应交给 shell 记录胶囊指针（surface=本会话 id），
   * 在会话 composer 上方渲染持久横幅胶囊；不传则仅 toast（旧行为）。
   */
  onScheduled?: (automation: ZCodeAutomation) => void;
  disabled?: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const { zcodeAgentService } = useServices();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [targetValue, setTargetValue] = useState(() =>
    formatDateTimeLocalValue(defaultScheduleTarget(Date.now())),
  );
  /** 快捷 chip 选中的相对延迟；手动改时刻即清空，改走 datetime 权威。 */
  const [relativeDelayMinutes, setRelativeDelayMinutes] = useState<number | undefined>();

  const buttonLabel = intl.formatMessage({ id: "automations.sessionSchedule.open" });

  const handleConfirm = async () => {
    const target = parseDateTimeLocalValue(targetValue);
    if (!zcodeAgentService || submitting) return;
    if (!relativeDelayMinutes) {
      if (!target || target.getTime() <= Date.now()) {
        showToast(intl.formatMessage({ id: "automations.draftSchedule.pastToast" }));
        return;
      }
    }
    const prompt = getPrompt().trim();
    if (!prompt) return;
    const config = getScheduleConfig();
    // 会话模式经提交词表校验后映射为任务侧权限模式；未知值不带快照（回退默认）。
    const parsedMode = submissionModeSchema.safeParse(config.mode).data;
    const taskMode: ZCodeTaskMode | undefined = parsedMode
      ? submissionModeToTaskMode(parsedMode)
      : undefined;
    // cronExpr 是协议必填；相对 chip 路径下服务层会用真实时刻换算覆盖它，仅作占位。
    const effectiveTarget = target ?? defaultScheduleTarget(Date.now());
    setSubmitting(true);
    try {
      const created = await zcodeAgentService.createAutomation({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        title: deriveDraftScheduleTitle(prompt),
        cronExpr: buildOneShotCronExpr(effectiveTarget),
        ...(relativeDelayMinutes ? { relativeDelayMinutes } : {}),
        prompt,
        recurring: false,
        // Bug 原因同草稿 chip 路径：相对延迟任务不能带 maxRuns（服务层固定只跑一次）。
        ...(relativeDelayMinutes ? {} : { maxRuns: 1 }),
        // 会话延迟发送：绑定当前会话，到点送回本会话而非新建任务。
        tier: "session-delayed",
        targetTaskId: sessionId,
        ...(config.modelSelection ? { modelSelection: config.modelSelection } : {}),
        ...(taskMode ? { mode: taskMode } : {}),
      });
      // 胶囊指针 + 首帧投影（surface 由调用方标注为会话 id）；展示内容由胶囊回源刷新。
      onScheduled?.(created);
      clearPrompt();
      setOpen(false);
      showToast(
        intl.formatMessage(
          { id: "automations.sessionSchedule.successToast" },
          {
            time: formatScheduleTargetTime(
              created.nextRunAt !== undefined ? new Date(created.nextRunAt) : effectiveTarget,
              locale,
            ),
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

  const chips = buildQuickScheduleChips(Date.now());
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setTargetValue(formatDateTimeLocalValue(defaultScheduleTarget(Date.now())));
          setRelativeDelayMinutes(undefined);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="rounded-full text-foreground-subtle"
          disabled={disabled}
          aria-label={buttonLabel}
          title={buttonLabel}
          data-testid={TID_SESSION_SCHEDULE_BUTTON}
        >
          <Clock className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-72 p-3 [app-region:no-drag]">
        {/* 弹层精简：标题已表达「发送本条到本会话」语义，不再重复说明段；富上下文缺口
            按 spec 只保留一行短语披露（session-scheduled-send.md「排期内容完整性」）。 */}
        <div className="mb-3 text-ui-sm font-medium text-foreground">
          {intl.formatMessage({ id: "automations.sessionSchedule.title" })}
        </div>
        <div className="space-y-2">
          <div className="flex gap-1">
            {chips.map((chip) => (
              <Button
                key={chip.id}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 flex-1 px-2 text-ui-xs"
                title={formatScheduleTargetTime(chip.target, locale)}
                data-testid={`${TID_DRAFT_SCHEDULE_CHIP}-${chip.id}`}
                onClick={() => {
                  setRelativeDelayMinutes(chip.relativeDelayMinutes);
                  setTargetValue(formatDateTimeLocalValue(chip.target));
                }}
              >
                {intl.formatMessage({ id: `automations.draftSchedule.chip.${chip.id}` })}
              </Button>
            ))}
          </div>
          <ScheduleTargetPicker
            value={targetValue}
            onValueChange={(value) => {
              setRelativeDelayMinutes(undefined);
              setTargetValue(value);
            }}
            locale={locale}
            dateAriaLabel={intl.formatMessage({ id: "automations.draftSchedule.dateLabel" })}
            timeAriaLabel={intl.formatMessage({ id: "automations.draftSchedule.timeLabel" })}
          />
          <div className="text-ui-xs text-foreground-subtlest">
            {intl.formatMessage({ id: "automations.draftSchedule.richContextHint" })}
          </div>
          <Button
            type="button"
            className="w-full"
            disabled={disabled || submitting}
            onClick={() => void handleConfirm()}
            data-testid={TID_DRAFT_SCHEDULE_CONFIRM}
          >
            {intl.formatMessage({ id: "automations.sessionSchedule.confirm" })}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
