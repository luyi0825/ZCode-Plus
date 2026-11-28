/**
 * 新建任务定时执行（一次性）的目标时刻纯函数：
 * UI 预校验、一次性日历 cron 构造与 datetime-local 值互转。
 * 见 docs/ui/draft-composer-scheduled-task.md。
 */

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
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
