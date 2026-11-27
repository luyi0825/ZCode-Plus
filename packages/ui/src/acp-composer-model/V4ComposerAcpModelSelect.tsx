import { memo } from "react";
import { ChevronDownIcon, LoaderCircle, SparklesIcon } from "lucide-react";
import {
  TID_CHAT_ACP_MODEL_SELECT_TRIGGER,
  TID_CHAT_ACP_MODEL_SELECT_ITEM,
  TID_V4_COMPOSER_INPUT,
  testId,
} from "@zcode/shared/test-ids";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { isCoarseTouchDevice } from "@/lib/pickerFocus.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useAcpAgentModels } from "./useAcpAgentModels.js";
import type { V4ComposerAcpModelSelectProps } from "./contract.js";

// 「Agent 默认模型」哨兵：不携带 modelId，由 agent 自身决定默认模型（docs/acp-agent-backend.md §15.5）。
const DEFAULT_MODEL_VALUE = "__acp_default__";

/**
 * ACP 草稿模型选择（docs/acp-agent-backend.md §15.5）：仅当草稿选了 ACP 后端时渲染，
 * 替换原生模型控制簇。选项 = 「Agent 默认模型」+ 探测到的 agent 模型；
 * loading / 错误+重试 / 空清单（仅默认项）三态。选择只写草稿 agentBackendModelId，
 * createSession 时随 agentBackend 透传给 Host，renderer 不接触 command。
 */
function V4ComposerAcpModelSelectImpl({
  workspacePath,
  workspaceIdentity,
  agentBackendId,
  agentBackendModelId,
  disabled,
  agentService,
  activeConfigPicker,
  onConfigPickerOpenChange,
  onSelectAgentBackendModel,
  allowDefault = true,
}: V4ComposerAcpModelSelectProps) {
  const { intl } = useZCodeIntl();
  const { models, loading, error, retry } = useAcpAgentModels(
    workspacePath,
    workspaceIdentity,
    agentBackendId,
    agentService,
  );
  const pickerOpen = activeConfigPicker === "model";
  const defaultLabel = intl.formatMessage({
    id: "chat.toolbar.acpModel.default",
  });
  const selectedModel = agentBackendModelId
    ? models.find((model) => model.modelId === agentBackendModelId)
    : undefined;
  const label = agentBackendModelId ? (selectedModel?.name ?? agentBackendModelId) : defaultLabel;
  return (
    <DropdownMenu
      open={pickerOpen}
      onOpenChange={(open) => onConfigPickerOpenChange("model", open)}
    >
      <ControlHintTooltip
        title={intl.formatMessage({ id: "chat.toolbar.acpModel.label" })}
        open={pickerOpen ? false : undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            data-testid={TID_CHAT_ACP_MODEL_SELECT_TRIGGER}
            data-composer-collapse-priority="2"
            aria-label={intl.formatMessage({
              id: "chat.toolbar.acpModel.label",
            })}
            className="group/acp-model h-7 gap-1 rounded-lg px-2 text-ui-base text-foreground-subtle data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0"
          >
            <SparklesIcon className="size-4" />
            <span className="inline max-w-40 truncate group-data-[composer-compact=true]/acp-model:hidden">
              {label}
            </span>
            <ChevronDownIcon className="size-3.5 group-data-[composer-compact=true]/acp-model:hidden" />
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
        {loading ? (
          <DropdownMenuItem
            disabled
            data-testid={testId(TID_CHAT_ACP_MODEL_SELECT_ITEM, "loading")}
          >
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />
            {intl.formatMessage({ id: "chat.toolbar.acpModel.loading" })}
          </DropdownMenuItem>
        ) : error ? (
          <div className="flex flex-col gap-1.5 px-2 py-1.5">
            <span
              className="text-ui-caption text-foreground-subtle"
              title={error}
              data-testid={testId(TID_CHAT_ACP_MODEL_SELECT_ITEM, "error")}
            >
              {intl.formatMessage({ id: "chat.toolbar.acpModel.error" })}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-7 self-start"
              onClick={() => retry()}
              data-testid={testId(TID_CHAT_ACP_MODEL_SELECT_ITEM, "retry")}
            >
              {intl.formatMessage({ id: "chat.toolbar.acpModel.retry" })}
            </Button>
          </div>
        ) : (
          <DropdownMenuRadioGroup
            value={agentBackendModelId ?? DEFAULT_MODEL_VALUE}
            onValueChange={(value) =>
              onSelectAgentBackendModel(value === DEFAULT_MODEL_VALUE ? undefined : value)
            }
          >
            {allowDefault ? (
              <DropdownMenuRadioItem
                value={DEFAULT_MODEL_VALUE}
                data-testid={testId(TID_CHAT_ACP_MODEL_SELECT_ITEM, DEFAULT_MODEL_VALUE)}
              >
                {defaultLabel}
              </DropdownMenuRadioItem>
            ) : null}
            {models.map((model) => (
              <DropdownMenuRadioItem
                key={model.modelId}
                value={model.modelId}
                data-testid={testId(TID_CHAT_ACP_MODEL_SELECT_ITEM, model.modelId)}
              >
                {model.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const V4ComposerAcpModelSelect = memo(V4ComposerAcpModelSelectImpl);
