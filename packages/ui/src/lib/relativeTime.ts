import { useMemo } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["minute", 60_000],
  ["hour", 3_600_000],
  ["day", 86_400_000],
  ["month", 30 * 86_400_000],
  ["year", 365 * 86_400_000],
];

/** 「2 分钟前 / 昨天 / 6 个月前」：按最大可用单位取整，跟随当前语言。 */
export function useRelativeTime() {
  const { locale } = useZCodeIntl();
  return useMemo(() => {
    const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    return (timestamp: number, now = Date.now()) => {
      const diff = Math.max(0, now - timestamp);
      let unit = UNITS[0]!;
      for (const candidate of UNITS) if (diff >= candidate[1]) unit = candidate;
      return format.format(-Math.floor(diff / unit[1]), unit[0]);
    };
  }, [locale]);
}
