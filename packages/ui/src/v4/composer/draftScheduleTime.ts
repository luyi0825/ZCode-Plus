/**
 * 新建任务定时执行（一次性）的目标时刻纯函数：
 * UI 预校验、一次性日历 cron 构造与 datetime-local 值互转。
 * 见 docs/ui/draft-composer-scheduled-task.md、docs/ui/session-scheduled-send.md。
 */
import type { ZCodeTaskMode } from "@zcode/shared";
import type { SubmissionMode } from "@zcode/shared/zcode-protocol-v4";

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** SubmissionMode（composer 提交词表）→ ZCodeTaskMode（任务侧权限模式）快照映射。 */
export function submissionModeToTaskMode(mode: SubmissionMode): ZCodeTaskMode {
  // build 是提交词表的叫法，落到任务侧的 default；其余档位两侧词表一致。
  return mode === "build" ? "default" : mode;
}

/** 快捷 chips：相对延迟（relativeDelayMinutes 由服务层按真实当前时刻锚定）与固定时刻。 */
export interface QuickScheduleChip {
  id: "in-5-min" | "in-1-hour" | "tomorrow-morning";
  /** 展示/预校验用的目标时刻；相对 chip 的权威触发点以服务层换算为准。 */
  target: Date;
  /** 相对延迟 chip 携带；确认时走服务层 relativeDelayMinutes 路径，不信任 UI 换算的 cron。 */
  relativeDelayMinutes?: number;
}

/** 快捷排期 chips（每次打开弹层重算，避免陈旧默认落在过去）。 */
export function buildQuickScheduleChips(now: number): QuickScheduleChip[] {
  const tomorrow9 = new Date(now);
  tomorrow9.setDate(tomorrow9.getDate() + 1);
  tomorrow9.setHours(9, 0, 0, 0);
  return [
    {
      id: "in-5-min",
      target: new Date(now + 5 * 60_000),
      relativeDelayMinutes: 5,
    },
    {
      id: "in-1-hour",
      target: new Date(now + 60 * 60_000),
      relativeDelayMinutes: 60,
    },
    { id: "tomorrow-morning", target: tomorrow9 },
  ];
}

/** 周期预设的重复 cron（分 时 * * 周几；工作日=周一至周五）。 */
export type RecurrencePreset = "daily" | "workday" | "weekly" | "custom";

export function buildRecurrenceCronExpr(
  preset: RecurrencePreset,
  hour: number,
  minute: number,
): string {
  const weekday = preset === "workday" ? "1-5" : preset === "weekly" ? "1" : "*";
  return `${minute} ${hour} * * ${weekday}`;
}

/** 自定义间隔 carrier（每 N 小时/天）的兼容 cron：anchorAt 取所选时刻，由服务层归一化。 */
export function buildIntervalAnchorCronExpr(hour: number, minute: number): string {
  return `${minute} ${hour} * * *`;
}

/** 日末时间戳（本地时区），作 endAt 结束条件；空值=永不结束。 */
export function endOfDayTimestamp(dateStr: string): number | undefined {
  if (!dateStr) return undefined;
  const parsed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!parsed) return undefined;
  const end = new Date(Number(parsed[1]), Number(parsed[2]) - 1, Number(parsed[3]), 23, 59, 59, 999);
  return Number.isNaN(end.getTime()) ? undefined : end.getTime();
}

/** 一次性固定日历 cron（分 时 日 月 *，本地时区）；与服务层 FIXED_CALENDAR_CRON 识别格式一致。 */
export function buildOneShotCronExpr(target: Date): string {
  return `${target.getMinutes()} ${target.getHours()} ${target.getDate()} ${target.getMonth() + 1} *`;
}

/** datetime-local 的 value 格式（YYYY-MM-DDTHH:mm，本地时间）。 */
export function formatDateTimeLocalValue(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

export function parseDateTimeLocalValue(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 弹层默认目标：一小时后并清零秒，避免默认落在几分钟内被顺手确认成过去时刻。 */
export function defaultScheduleTarget(now: number): Date {
  const target = new Date(now + 60 * 60 * 1_000);
  target.setSeconds(0, 0);
  return target;
}

/** toast 中的目标时刻展示；跟随界面语言。 */
export function formatScheduleTargetTime(
  target: Date,
  localeTag: string,
): string {
  return new Intl.DateTimeFormat(localeTag, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(target);
}

/** 列表标题截断长度（字符）。 */
const TITLE_MAX_LENGTH = 40;

/** 列表标题取正文首行前若干字；正文为空时入口已禁用，不会产生空标题。 */
export function deriveDraftScheduleTitle(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/, 1)[0] ?? "";
  const clipped = firstLine.trim().slice(0, TITLE_MAX_LENGTH);
  return firstLine.trim().length > TITLE_MAX_LENGTH ? `${clipped}…` : clipped;
}
