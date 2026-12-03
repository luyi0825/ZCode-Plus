import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  ScrollNumberColumn,
  TimeOfDayPicker,
  pickerTriggerClassName,
} from "@/draft-schedule/schedulePickers.js";
import {
  defaultScheduleTarget,
  formatDateTimeLocalValue,
  parseDateTimeLocalValue,
} from "@/v4/composer/draftScheduleTime.js";
import { CalendarClock } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { Button } from "@/components/ui/button.js";
import {
  TID_DRAFT_SCHEDULE_DATE_BUTTON,
  TID_DRAFT_SCHEDULE_DAY_OPTION,
  TID_DRAFT_SCHEDULE_HOUR_OPTION,
  TID_DRAFT_SCHEDULE_MINUTE_OPTION,
  TID_DRAFT_SCHEDULE_MONTH_OPTION,
  TID_DRAFT_SCHEDULE_TIME_BUTTON,
  TID_DRAFT_SCHEDULE_YEAR_OPTION,
} from "@zcode/shared/test-ids";

/** 某月天数（用闰年 2024 作参照，使 2 月可选到 29）；month 为 1-12。 */
function daysInMonth(month: number): number {
  return new Date(2024, month, 0).getDate();
}

function clampDay(year: number, month: number, day: number): number {
  const realDays = new Date(year, month, 0).getDate();
  return Math.min(day, realDays);
}

/** 年/月/日三列滚动选择（本地时区）；选中项随切月/切年收敛到该月真实天数。 */
function YmdColumns({
  year,
  month,
  day,
  onChange,
}: {
  year: number;
  month: number;
  day: number;
  onChange: (year: number, month: number, day: number) => void;
}) {
  const currentYear = new Date().getFullYear();
  const years = [currentYear, currentYear + 1, currentYear + 2];
  const months = Array.from({ length: 12 }, (_, index) => index + 1);
  const days = Array.from({ length: daysInMonth(month) }, (_, index) => index + 1);
  return (
    <>
      <ScrollNumberColumn
        values={years}
        selected={year}
        buttonTestIdPrefix={TID_DRAFT_SCHEDULE_YEAR_OPTION}
        onSelect={(value) => onChange(value, month, clampDay(value, month, day))}
      />
      <div className="w-px shrink-0 bg-border" />
      <ScrollNumberColumn
        values={months}
        selected={month}
        buttonTestIdPrefix={TID_DRAFT_SCHEDULE_MONTH_OPTION}
        onSelect={(value) => onChange(year, value, clampDay(year, value, day))}
      />
      <div className="w-px shrink-0 bg-border" />
      <ScrollNumberColumn
        values={days}
        selected={day}
        buttonTestIdPrefix={TID_DRAFT_SCHEDULE_DAY_OPTION}
        onSelect={(value) => onChange(year, month, value)}
      />
    </>
  );
}

/**
 * 一次性排期的目标时刻选择（应用内滚动列习语，替代原生 datetime-local——其系统弹层
 * 亮色主题与应用设计体系脱节，见 session-scheduled-send.md「弹层时间控件」）。
 * value 沿用 datetime-local 字符串作为唯一权威（与快捷 chips、确认校验同一来源），
 * 拆成日期 pill（年/月/日列）+ 时间 pill（时/分列，与自动化编辑页同一 TimeOfDayPicker）。
 */
export function ScheduleTargetPicker({
  value,
  onValueChange,
  locale,
  dateAriaLabel,
  timeAriaLabel,
}: {
  value: string;
  onValueChange: (value: string) => void;
  locale: string;
  dateAriaLabel: string;
  timeAriaLabel: string;
}) {
  const target = parseDateTimeLocalValue(value) ?? defaultScheduleTarget(Date.now());
  const year = target.getFullYear();
  const month = target.getMonth() + 1;
  const day = target.getDate();
  const setDate = (nextYear: number, nextMonth: number, nextDay: number) => {
    const next = new Date(nextYear, nextMonth - 1, nextDay, target.getHours(), target.getMinutes());
    onValueChange(formatDateTimeLocalValue(next));
  };
  const dateLabel = new Intl.DateTimeFormat(locale, {
    ...(year !== new Date().getFullYear() ? { year: "numeric" as const } : {}),
    month: "numeric",
    day: "numeric",
  }).format(target);
  return (
    <div className="flex items-center gap-1.5">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid={TID_DRAFT_SCHEDULE_DATE_BUTTON}
            aria-label={dateAriaLabel}
            className={pickerTriggerClassName()}
          >
            <CalendarClock aria-hidden="true" className="size-3.5 shrink-0 text-foreground-subtle" />
            {dateLabel}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" side="bottom" sideOffset={4} className="w-44 flex-row gap-0 p-0">
          <YmdColumns year={year} month={month} day={day} onChange={setDate} />
        </PopoverContent>
      </Popover>
      <TimeOfDayPicker
        hour={target.getHours()}
        minute={target.getMinutes()}
        triggerTestId={TID_DRAFT_SCHEDULE_TIME_BUTTON}
        hourOptionTestIdPrefix={TID_DRAFT_SCHEDULE_HOUR_OPTION}
        minuteOptionTestIdPrefix={TID_DRAFT_SCHEDULE_MINUTE_OPTION}
        ariaLabel={timeAriaLabel}
        onChange={(hour, minute) => {
          const next = new Date(year, month - 1, day, hour, minute);
          onValueChange(formatDateTimeLocalValue(next));
        }}
      />
    </div>
  );
}

/**
 * 存为自动化的可选结束日期（YYYY-MM-DD 或空）：日期 pill + 年/月/日列，弹层内提供清除。
 * 替代原生 date 输入（同一亮色系统弹层问题）。
 */
export function OptionalEndDatePicker({
  value,
  onValueChange,
  locale,
  ariaLabel,
}: {
  value: string;
  onValueChange: (value: string) => void;
  locale: string;
  ariaLabel: string;
}) {
  const { intl } = useZCodeIntl();
  const parsed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const year = parsed ? Number(parsed[1]) : new Date().getFullYear();
  const month = parsed ? Number(parsed[2]) : new Date().getMonth() + 1;
  const day = parsed ? Number(parsed[3]) : new Date().getDate();
  const label = parsed
    ? new Intl.DateTimeFormat(locale, { year: "numeric", month: "numeric", day: "numeric" }).format(
        new Date(year, month - 1, day),
      )
    : intl.formatMessage({ id: "automations.draftSchedule.endDateLabel" });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className={`${pickerTriggerClassName()} h-9 w-full justify-between`}
        >
          <span className={parsed ? undefined : "text-foreground-subtle"}>{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" sideOffset={4} className="p-0">
        <div className="flex-row">
          <YmdColumns
            year={year}
            month={month}
            day={day}
            onChange={(nextYear, nextMonth, nextDay) => {
              const pad = (v: number) => (v < 10 ? `0${v}` : String(v));
              onValueChange(`${nextYear}-${pad(nextMonth)}-${pad(nextDay)}`);
            }}
          />
        </div>
        <div className="border-t border-border p-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full text-foreground-subtle"
            onClick={() => onValueChange("")}
          >
            {intl.formatMessage({ id: "automations.draftSchedule.endDateClear" })}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
