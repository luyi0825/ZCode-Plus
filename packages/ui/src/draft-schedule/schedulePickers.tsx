import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { cn } from "@/components/lib/utils.js";

export function padScheduleValue(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function PickerChevronDownIcon() {
  return <ChevronDown className="size-4" strokeWidth={2} />;
}

/**
 * 时间选择的单列滚动列表（小时或分钟），选中项打开时自动滚动到可见位置。
 * 时间选项属于常用交互控件，不应沿用仅用于徽标和紧凑标签的最小字号 token。
 * 已选时间属于菜单选中态，不是主操作按钮；使用菜单 hover 语义避免 Light 主题下出现突兀黑块
 * （scheduled-tasks-main-view.md 的时间浮层交互语义）。自 AutomationEditView 抽出共享，
 * 供自动化编辑页与 composer 定时弹层复用。
 */
export function TimeUnitColumn({
  count,
  selected,
  onSelect,
  buttonTestIdPrefix,
}: {
  count: number;
  selected: number;
  onSelect: (value: number) => void;
  /** 提供时每个数字按钮带 `${prefix}-${value}` 的 data-testid（e2e 用），与 ScrollNumberColumn 一致。 */
  buttonTestIdPrefix?: string;
}) {
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <ScrollArea className="h-52 w-14 shrink-0">
      <div className="flex flex-col gap-0.5 p-1">
        {Array.from({ length: count }, (_, value) => value).map((value) => (
          <button
            key={value}
            ref={value === selected ? selectedRef : undefined}
            type="button"
            data-testid={buttonTestIdPrefix ? `${buttonTestIdPrefix}-${value}` : undefined}
            onClick={() => onSelect(value)}
            className={cn(
              "rounded-md px-2 py-1 text-center text-ui-base tabular-nums transition-colors",
              value === selected
                ? "bg-menu-hover text-foreground"
                : "text-foreground-subtle hover:bg-menu-hover hover:text-foreground",
            )}
          >
            {padScheduleValue(value)}
          </button>
        ))}
      </div>
    </ScrollArea>
  );
}

/**
 * 数值单列滚动列表（1-based 或任意离散值），样式对齐 TimeUnitColumn，供月/日/年等列复用。
 * 自 AutomationEditView 抽出共享；提供 testIdPrefix 时每个按钮带 `${prefix}-${value}`。
 */
export function ScrollNumberColumn({
  values,
  selected,
  onSelect,
  buttonTestIdPrefix,
}: {
  values: number[];
  selected: number;
  onSelect: (value: number) => void;
  /** 提供时每个数字按钮带 `${prefix}-${value}` 的 data-testid（e2e 用）。 */
  buttonTestIdPrefix?: string;
}) {
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <ScrollArea className="h-52 w-14 shrink-0">
      <div className="flex flex-col gap-0.5 p-1">
        {values.map((value) => (
          <button
            key={value}
            ref={value === selected ? selectedRef : undefined}
            type="button"
            data-testid={buttonTestIdPrefix ? `${buttonTestIdPrefix}-${value}` : undefined}
            onClick={() => onSelect(value)}
            className={cn(
              "rounded-md px-2 py-1 text-center text-ui-sm tabular-nums transition-colors",
              value === selected
                ? "bg-menu-hover text-foreground"
                : "text-foreground-subtle hover:bg-menu-hover hover:text-foreground",
            )}
          >
            {padScheduleValue(value)}
          </button>
        ))}
      </div>
    </ScrollArea>
  );
}

/** pill 触发器通用样式：与自动化编辑页频率/时间 tag 同一外观，避免同层控件亮度不一致。 */
export function pickerTriggerClassName(): string {
  return "inline-flex h-auto items-center gap-1 rounded-full bg-hover py-px pl-2 pr-1.5 text-ui-base leading-5 tabular-nums text-foreground transition-colors hover:bg-selected focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-input-border-focused";
}

/**
 * HH:MM 时间选择器：一个 pill 触发器 + 弹层内小时/分钟两列滚动选择。
 * 时间选择触发器属于常用交互控件，应使用正文基准字号 text-ui-base。
 * 自 AutomationEditView 抽出共享；triggerTestId 供 composer 定时弹层 e2e 驱动。
 */
export function TimeOfDayPicker({
  hour,
  minute,
  onChange,
  ariaLabel,
  triggerTestId,
  hourOptionTestIdPrefix,
  minuteOptionTestIdPrefix,
}: {
  hour: number;
  minute: number;
  onChange: (hour: number, minute: number) => void;
  ariaLabel?: string;
  triggerTestId?: string;
  /** 时/分列选项的 testid 前缀（composer 定时弹层 e2e 驱动用）。 */
  hourOptionTestIdPrefix?: string;
  minuteOptionTestIdPrefix?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={triggerTestId}
          aria-label={ariaLabel}
          className={pickerTriggerClassName()}
        >
          {padScheduleValue(hour)}:{padScheduleValue(minute)}
          <span className="shrink-0 text-foreground-subtle">
            <PickerChevronDownIcon />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={4}
        className="w-29 flex-row gap-0 p-0"
      >
        <TimeUnitColumn
          count={24}
          selected={hour}
          buttonTestIdPrefix={hourOptionTestIdPrefix}
          onSelect={(value) => onChange(value, minute)}
        />
        <div className="w-px shrink-0 bg-border" />
        <TimeUnitColumn
          count={60}
          selected={minute}
          buttonTestIdPrefix={minuteOptionTestIdPrefix}
          onSelect={(value) => onChange(hour, value)}
        />
      </PopoverContent>
    </Popover>
  );
}
