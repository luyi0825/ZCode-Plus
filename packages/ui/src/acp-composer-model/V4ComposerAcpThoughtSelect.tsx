import { memo } from "react";
import { BrainIcon, ChevronDownIcon } from "lucide-react";
import {
  TID_CHAT_ACP_THOUGHT_SELECT_TRIGGER,
  TID_CHAT_ACP_THOUGHT_SELECT_ITEM,
  TID_V4_COMPOSER_INPUT,
  testId,
} from "@zcode/shared/test-ids";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { isCoarseTouchDevice } from "@/lib/pickerFocus.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import type { V4ComposerAcpThoughtSelectProps } from "./contract.js";

/**
 * ACP 思考程度选择（docs/acp-agent-backend.md §18/§19）：选项来自 thought_level
 * configOption（Kimi）或登记 agent 的启动 effort 取值（Qoder）；两者皆无时不渲染。
 * 当前值唯一来源是草稿字段或投影 config.agentBackend，不在本组件持有第二份事实。
 */
function V4ComposerAcpThoughtSelectImpl({
  thoughtOptions,
  effortLevels,
  currentValue,
  disabled,
  activeConfigPicker,
  onConfigPickerOpenChange,
  onSelect,
}: V4ComposerAcpThoughtSelectProps) {
  const { intl } = useZCodeIntl();
  const options = thoughtOptions.length
    ? thoughtOptions
    : effortLevels.map((level) => ({ value: level, name: level }));
  const pickerOpen = activeConfigPicker === "thought";
  if (options.length === 0) return null;
  const selected = options.find((option) => option.value === currentValue);
  const label =
    selected?.name ?? intl.formatMessage({ id: "chat.toolbar.acpThought.default" });
  return (
    <DropdownMenu
      open={pickerOpen}
      onOpenChange={(open) => onConfigPickerOpenChange("thought", open)}
    >
      <ControlHintTooltip
        title={intl.formatMessage({ id: "chat.toolbar.acpThought.label" })}
        open={pickerOpen ? false : undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            data-testid={TID_CHAT_ACP_THOUGHT_SELECT_TRIGGER}
            data-composer-collapse-priority="2"
            aria-label={intl.formatMessage({ id: "chat.toolbar.acpThought.label" })}
            className="group/acp-thought h-7 gap-1 rounded-lg px-2 text-ui-base text-foreground-subtle data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0"
          >
            <BrainIcon className="size-4" />
            <span className="inline max-w-40 truncate group-data-[composer-compact=true]/acp-thought:hidden">
              {label}
            </span>
            <ChevronDownIcon className="size-3.5 group-data-[composer-compact=true]/acp-thought:hidden" />
          </Button>
        </DropdownMenuTrigger>
      </ControlHintTooltip>
      <DropdownMenuContent
        side="top"
        sideOffset={4}
        className="w-64"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!isCoarseTouchDevice())
            document
              .querySelector<HTMLElement>(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`)
              ?.focus();
        }}
      >
        <DropdownMenuRadioGroup value={currentValue ?? ""} onValueChange={onSelect}>
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              data-testid={testId(TID_CHAT_ACP_THOUGHT_SELECT_ITEM, option.value)}
            >
              {option.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const V4ComposerAcpThoughtSelect = memo(V4ComposerAcpThoughtSelectImpl);