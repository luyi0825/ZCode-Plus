import { memo, useEffect, useState } from "react";
import { BotIcon, ChevronDownIcon } from "lucide-react";
import { ACP_AGENT_CATALOG, type AcpCustomAgent } from "@zcode/shared";
import {
  TID_CHAT_AGENT_BACKEND_SELECT_TRIGGER,
  TID_CHAT_AGENT_BACKEND_SELECT_ITEM,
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
import { useZCodeAgentService } from "@/hooks/useZCodeAgentService.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { isCoarseTouchDevice } from "@/lib/pickerFocus.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import type { IZCodeAgentService } from "@zcode/services";
import type { V4ComposerConfigPicker } from "@/v4/composer/configPickerState.js";

const NATIVE_BACKEND_VALUE = "native";

/**
 * ACP 会话后端选择（docs/acp-agent-backend.md §13.3/§14.1）：仅新任务草稿渲染。
 * 候选 = 内置目录 + 用户注册条目（Host 全局注册表，renderer 只读 id/displayName）。
 * 选择只写草稿 agentBackendId；createSession 时由 Host 门禁解析成受控启动配置，
 * renderer 不接触 command。已有会话不提供切换（后端是创建期事实）。
 */
function V4ComposerBackendSwitchImpl({
  agentBackendId,
  disabled,
  agentService: agentServiceOverride,
  returnFocusSelector = `[data-testid="${TID_V4_COMPOSER_INPUT}"]`,
  activeConfigPicker,
  onConfigPickerOpenChange,
  onSelectAgentBackend,
}: {
  agentBackendId: string | undefined;
  disabled: boolean;
  agentService?: Pick<IZCodeAgentService, "listCustomAcpAgents" | "listAcpAgentDisabledIds">;
  returnFocusSelector?: string | null;
  activeConfigPicker: V4ComposerConfigPicker | null;
  onConfigPickerOpenChange: (picker: V4ComposerConfigPicker, open: boolean) => void;
  onSelectAgentBackend: (agentBackendId: string | undefined) => void;
}) {
  const { intl } = useZCodeIntl();
  // 注册表是 Host 全局事实（~/.zcode/v2/acp-agents.json），用全局服务读取，不依赖具体 workspace。
  const routedAgentService = useZCodeAgentService();
  const agentService = agentServiceOverride ?? routedAgentService;
  const [customAgents, setCustomAgents] = useState<AcpCustomAgent[]>([]);
  const [disabledIds, setDisabledIds] = useState<string[]>([]);
  const pickerOpen = activeConfigPicker === "agentBackend";
  useEffect(() => {
    if (!agentService.listCustomAcpAgents) return;
    let disposed = false;
    // 每次展开下拉重新拉取，保证设置页新注册的条目即时出现（§14.1）。
    void agentService.listCustomAcpAgents().then(
      (agents) => {
        if (!disposed) setCustomAgents(agents);
      },
      () => {
        if (!disposed) setCustomAgents([]);
      },
    );
    // 启停名单（§21）：停用智能体不出现在新建会话候选；旧 Host 无该方法按全启用。
    if (agentService.listAcpAgentDisabledIds) {
      void agentService.listAcpAgentDisabledIds().then(
        (ids) => {
          if (!disposed) setDisabledIds(ids);
        },
        () => {
          if (!disposed) setDisabledIds([]);
        },
      );
    }
    return () => {
      disposed = true;
    };
  }, [agentService, pickerOpen]);

  const allEntries = [
    ...ACP_AGENT_CATALOG,
    ...customAgents.map((agent) => ({
      id: agent.id,
      displayName: agent.displayName,
    })),
  ];
  // 停用智能体隐藏于候选（§21）；但草稿已选中的停用项仍回显名称，避免标签退化成裸 id。
  const entries = allEntries.filter((entry) => !disabledIds.includes(entry.id));
  const nativeLabel = intl.formatMessage({
    id: "chat.toolbar.agentBackend.native",
  });
  const selectLabel = intl.formatMessage({
    id: "chat.toolbar.agentBackend.label",
  });
  const label = agentBackendId
    ? (allEntries.find((entry) => entry.id === agentBackendId)?.displayName ?? agentBackendId)
    : nativeLabel;
  return (
    <DropdownMenu
      open={pickerOpen}
      onOpenChange={(open) => onConfigPickerOpenChange("agentBackend", open)}
    >
      <ControlHintTooltip title={label} open={pickerOpen ? false : undefined}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            data-testid={TID_CHAT_AGENT_BACKEND_SELECT_TRIGGER}
            data-composer-collapse-priority="1"
            aria-label={`${selectLabel}: ${label}`}
            className="group/backend h-7 gap-1 rounded-lg px-2 text-ui-base text-foreground-subtle data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0"
          >
            <BotIcon className="size-4" />
            <span className="inline group-data-[composer-compact=true]/backend:hidden">
              {label}
            </span>
            <ChevronDownIcon className="size-3.5 group-data-[composer-compact=true]/backend:hidden" />
          </Button>
        </DropdownMenuTrigger>
      </ControlHintTooltip>
      <DropdownMenuContent
        side="top"
        sideOffset={4}
        className="w-56"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (returnFocusSelector !== null && !isCoarseTouchDevice())
            document.querySelector<HTMLElement>(returnFocusSelector)?.focus();
        }}
      >
        <DropdownMenuRadioGroup
          value={agentBackendId ?? NATIVE_BACKEND_VALUE}
          onValueChange={(value) =>
            onSelectAgentBackend(value === NATIVE_BACKEND_VALUE ? undefined : value)
          }
        >
          <DropdownMenuRadioItem
            value={NATIVE_BACKEND_VALUE}
            data-testid={testId(TID_CHAT_AGENT_BACKEND_SELECT_ITEM, NATIVE_BACKEND_VALUE)}
          >
            {nativeLabel}
          </DropdownMenuRadioItem>
          {entries.map((entry) => (
            <DropdownMenuRadioItem
              key={entry.id}
              value={entry.id}
              data-testid={testId(TID_CHAT_AGENT_BACKEND_SELECT_ITEM, entry.id)}
            >
              {entry.displayName}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const V4ComposerBackendSwitch = memo(V4ComposerBackendSwitchImpl);
