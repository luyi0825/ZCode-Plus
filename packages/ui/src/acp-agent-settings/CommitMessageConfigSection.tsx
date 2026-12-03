import { useCallback, useMemo, useState } from "react";
import type { AcpCommitMessageConfig } from "@zcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
// acp-composer-model 经公共入口（模块 index）访问，不走深路径。
import {
  useAcpAgentModels,
  V4ComposerAcpModelSelect,
  V4ComposerAcpThoughtSelect,
} from "@/acp-composer-model/index.js";
import { V4ComposerBackendSwitch } from "@/v4/composer/V4ComposerBackendSwitch.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { V4ComposerConfigPicker } from "@/v4/composer/configPickerState.js";
import type { AcpSettingsAgentService } from "./contract.js";

// 附加提示词上限与 shared acpCommitMessageConfigSchema 的 max(4000) 同一口径。
const PROMPT_SUFFIX_MAX_CHARS = 4000;
const DETAIL_LEVELS = ["concise", "standard", "detailed"] as const;
type DetailLevel = (typeof DETAIL_LEVELS)[number];

/**
 * 提交消息生成配置（docs/git/commit-message-generation-config.md §5）：挂在设置页
 * 「智能体」分区内（docs/acp-agent-backend.md §24 同款持久化归 Host acp-agents.json）。
 * 本组件只读注册表候选、只提交整组变更；失败回滚由父级的持久化回调负责。
 * v1 后端选择仅两态：原生（跟随当前会话模型 = 现状）或 ACP 后端（模型/思考三连选）。
 */
export function CommitMessageConfigSection({
  workspacePath,
  workspaceIdentity,
  agentService,
  config,
  onChange,
}: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  agentService: AcpSettingsAgentService;
  config: AcpCommitMessageConfig | null;
  onChange: (next: AcpCommitMessageConfig | null) => void;
}) {
  const { intl } = useZCodeIntl();
  const [picker, setPicker] = useState<V4ComposerConfigPicker | null>(null);
  const handlePickerOpenChange = useCallback(
    (candidate: V4ComposerConfigPicker, open: boolean) => setPicker(open ? candidate : null),
    [],
  );
  const selection = config?.selection;
  const acpSelection = selection?.kind === "acp" ? selection : null;

  // ACP 分支的模型/思考候选（§15/§18）：与默认智能体同一探测链路；
  // 无 workspace 不探测（模型/思考入口隐藏，仅配置后端）。
  const acpProbe = useAcpAgentModels(
    workspacePath ?? "",
    workspaceIdentity,
    acpSelection && workspacePath ? acpSelection.agentBackendId : undefined,
    agentService,
  );
  const acpThoughtOptions = useMemo(
    () =>
      acpProbe.configOptions.find(
        (option) => option.category === "thought_level" && option.type === "select",
      )?.options ?? [],
    [acpProbe.configOptions],
  );

  const commit = useCallback(
    (patch: {
      selection?: AcpCommitMessageConfig["selection"];
      detailLevel?: DetailLevel;
      promptSuffix?: string;
    }) => {
      // 「字段在 patch 中出现」才视为本次改动：后端切回原生会显式传 selection: undefined，
      // 不能用 !== undefined 判断，否则「清空」与「未改」混淆，选了 ACP 后切不回原生。
      const nextSelection = "selection" in patch ? patch.selection : selection;
      const nextDetailLevel = "detailLevel" in patch ? patch.detailLevel : config?.detailLevel;
      const nextPromptSuffix =
        "promptSuffix" in patch ? (patch.promptSuffix ?? "") : (config?.promptSuffix ?? "");
      const trimmedSuffix = nextPromptSuffix.trim();
      const hasContent = Boolean(nextSelection || trimmedSuffix || nextDetailLevel);
      void onChange(
        hasContent
          ? {
              ...(nextSelection ? { selection: nextSelection } : {}),
              ...(trimmedSuffix ? { promptSuffix: trimmedSuffix } : {}),
              ...(nextDetailLevel ? { detailLevel: nextDetailLevel } : {}),
            }
          : null,
      );
    },
    [config, onChange, selection],
  );

  const detailLevel = config?.detailLevel ?? "standard";
  const promptValue = config?.promptSuffix ?? "";
  // 附加提示词用本地草稿：键盘输入不写盘，失焦时整组提交一次（避免逐键持久化）。
  const [promptDraft, setPromptDraft] = useState<string | null>(null);
  const handlePromptBlur = useCallback(() => {
    if (promptDraft === null) return;
    setPromptDraft(null);
    if (promptDraft.trim() !== promptValue.trim()) {
      commit({ promptSuffix: promptDraft });
    }
  }, [commit, promptDraft, promptValue]);

  return (
    <div className="space-y-2" data-testid="acp-commit-message-config-section">
      <h3 className="text-ui-sm font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "settings.acp.commit.group" })}
      </h3>
      <div className="space-y-3 rounded-lg border border-border px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex items-center gap-2">
            <ControlHintTooltip
              title={intl.formatMessage({ id: "settings.acp.commit.backendHint" })}
            >
              <span className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.acp.commit.backendLabel" })}
              </span>
            </ControlHintTooltip>
            <V4ComposerBackendSwitch
              agentBackendId={acpSelection?.agentBackendId}
              disabled={false}
              agentService={agentService}
              returnFocusSelector={null}
              activeConfigPicker={picker}
              onConfigPickerOpenChange={handlePickerOpenChange}
              onSelectAgentBackend={(backendId) =>
                // 切回原生 = 跟随当前会话模型（现状）；selection 缺席即整组仅剩其余字段。
                commit({
                  selection: backendId ? { kind: "acp", agentBackendId: backendId } : undefined,
                })
              }
            />
          </div>
          {acpSelection && workspacePath ? (
            <>
              <div className="flex items-center gap-2">
                <ControlHintTooltip
                  title={intl.formatMessage({ id: "settings.acp.defaultModelHint" })}
                >
                  <span className="text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.acp.defaultModelLabel" })}
                  </span>
                </ControlHintTooltip>
                <V4ComposerAcpModelSelect
                  workspacePath={workspacePath}
                  workspaceIdentity={workspaceIdentity}
                  agentBackendId={acpSelection.agentBackendId}
                  agentBackendModelId={acpSelection.modelId}
                  disabled={false}
                  agentService={agentService}
                  activeConfigPicker={picker}
                  onConfigPickerOpenChange={handlePickerOpenChange}
                  onSelectAgentBackendModel={(modelId) => {
                    const { modelId: _omit, ...rest } = acpSelection;
                    commit({ selection: modelId ? { ...rest, modelId } : rest });
                  }}
                />
              </div>
              {acpThoughtOptions.length > 0 || acpProbe.effortLevels.length > 0 ? (
                <div className="flex items-center gap-2">
                  <ControlHintTooltip
                    title={intl.formatMessage({ id: "settings.acp.defaultThoughtHint" })}
                  >
                    <span className="text-ui-sm text-foreground-subtle">
                      {intl.formatMessage({ id: "settings.acp.defaultThoughtLabel" })}
                    </span>
                  </ControlHintTooltip>
                  <V4ComposerAcpThoughtSelect
                    thoughtOptions={acpThoughtOptions}
                    effortLevels={acpProbe.effortLevels}
                    currentValue={acpSelection.thoughtLevel}
                    disabled={false}
                    activeConfigPicker={picker}
                    onConfigPickerOpenChange={handlePickerOpenChange}
                    onSelect={(value) =>
                      commit({
                        selection: value
                          ? { ...acpSelection, thoughtLevel: value }
                          : (() => {
                              const { thoughtLevel: _omit, ...rest } = acpSelection;
                              return rest;
                            })(),
                      })
                    }
                  />
                </div>
              ) : null}
            </>
          ) : null}
          <div className="flex items-center gap-2">
            <ControlHintTooltip
              title={intl.formatMessage({ id: "settings.acp.commit.detailHint" })}
            >
              <span className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.acp.commit.detailLabel" })}
              </span>
            </ControlHintTooltip>
            <Select
              value={detailLevel}
              onValueChange={(value) => {
                if ((DETAIL_LEVELS as readonly string[]).includes(value)) {
                  commit({ detailLevel: value as DetailLevel });
                }
              }}
            >
              <SelectTrigger
                className="h-8 w-fit min-w-28 gap-1 rounded-lg border border-input-border bg-input px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input"
                data-testid="acp-commit-detail-select"
                aria-label={intl.formatMessage({ id: "settings.acp.commit.detailLabel" })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DETAIL_LEVELS.map((level) => (
                  <SelectItem key={level} value={level} data-testid={`acp-commit-detail-${level}`}>
                    {intl.formatMessage({ id: `settings.acp.commit.detail.${level}` })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <ControlHintTooltip
              title={intl.formatMessage({ id: "settings.acp.commit.promptHint" })}
            >
              <span className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.acp.commit.promptLabel" })}
              </span>
            </ControlHintTooltip>
            <span className="text-ui-sm text-foreground-subtle">
              {(promptDraft ?? promptValue).length}/{PROMPT_SUFFIX_MAX_CHARS}
            </span>
          </div>
          <Textarea
            data-testid="acp-commit-prompt-suffix"
            value={promptDraft ?? promptValue}
            rows={3}
            maxLength={PROMPT_SUFFIX_MAX_CHARS}
            placeholder={intl.formatMessage({ id: "settings.acp.commit.promptPlaceholder" })}
            onChange={(event) =>
              setPromptDraft(event.target.value.slice(0, PROMPT_SUFFIX_MAX_CHARS))
            }
            onBlur={handlePromptBlur}
          />
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.acp.commit.promptFootnote" })}
          </p>
        </div>
      </div>
    </div>
  );
}
