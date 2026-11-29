import { useCallback, useMemo, useState } from "react";
import {
  ZCODE_AGENT_PROVIDER,
  type AcpDefaultAgentSelection,
  type ModelSelection,
} from "@zcode/shared";
import { completeNewModelSelection } from "@zcode/provider";
import { LoaderCircle, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
// acp-composer-model 经公共入口（模块 index）访问，不走深路径。
import {
  useAcpAgentModels,
  V4ComposerAcpModelSelect,
  V4ComposerAcpThoughtSelect,
} from "@/acp-composer-model/index.js";
import { V4ComposerBackendSwitch } from "@/v4/composer/V4ComposerBackendSwitch.js";
import { ModelConfigSelect, type ModelSelectFooterAction } from "@/ModelConfigSelect.js";
import { SubagentReasoningField } from "@/settings/SubagentReasoningField.js";
import {
  isSubagentModelAvailable,
  resolveSubagentThoughtOptionState,
  resolvedSubagentThoughtLevel,
  type SubagentModelCatalogStatus,
} from "@/settings/SubagentsSection.js";
import {
  buildRegistryModelSelectGroups,
  resolveModelDisplayName,
} from "@/lib/modelSelectionGroups.js";
import { parseModelPickerValue } from "@/lib/zcodeSessionProjection.js";
import { encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useServices } from "@/hooks/useServices.js";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { V4ComposerConfigPicker } from "@/v4/composer/configPickerState.js";
import type { AcpSettingsAgentService } from "./contract.js";

// 默认智能体原生分支（§24）：模型候选值「inherit」= 不覆盖新会话模型（保持 Recent/首可用）。
const DEFAULT_NATIVE_INHERIT_MODEL_VALUE = "inherit";
const defaultNativeItemNeverLocked = () => false;

/**
 * 默认智能体一栏配置（docs/acp-agent-backend.md §24）：智能体/模型/思考程度三连选，
 * 每个字段悬停显示提示；配置持久化归 Host（acp-agents.json defaultAgent），本组件
 * 只读注册表候选、只提交整组变更，失败回滚由父级的持久化回调负责。
 */
export function AcpDefaultAgentConfig({
  workspacePath,
  workspaceIdentity,
  agentService,
  defaultAgent,
  onChange,
}: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  agentService: AcpSettingsAgentService;
  defaultAgent: AcpDefaultAgentSelection | null;
  onChange: (next: AcpDefaultAgentSelection | null) => void;
}) {
  const { intl } = useZCodeIntl();
  const { providerSettingsService, fileService } = useServices();
  const [picker, setPicker] = useState<V4ComposerConfigPicker | null>(null);
  const [nativeModelTestPending, setNativeModelTestPending] = useState(false);
  const handlePickerOpenChange = useCallback(
    (candidate: V4ComposerConfigPicker, open: boolean) => setPicker(open ? candidate : null),
    [],
  );
  // ACP 分支的模型/思考候选（§15/§18）：探测走 workspace 路由服务；
  // 无 workspace 不探测（模型/思考入口隐藏，仅配置后端）。
  const acpProbe = useAcpAgentModels(
    workspacePath ?? "",
    workspaceIdentity,
    defaultAgent?.kind === "acp" && workspacePath ? defaultAgent.agentBackendId : undefined,
    agentService,
  );
  const acpThoughtOptions = useMemo(
    () =>
      acpProbe.configOptions.find(
        (option) => option.category === "thought_level" && option.type === "select",
      )?.options ?? [],
    [acpProbe.configOptions],
  );
  // 原生分支（§24）：模型候选与 reasoning 能力来自 workspace 路由的 ModelSelectionView。
  const workspaceServices = useWorkspaceServices(
    workspacePath ?? undefined,
    null,
    workspaceIdentity,
  );
  const nativeModelRead = useModelSelectionServiceView(
    workspaceServices.modelSelectionService,
    true,
    "remote-waiting",
  );
  const nativeModelState = nativeModelRead.state;
  const nativeModelView = nativeModelState.status === "ready" ? nativeModelState.view : null;
  // 非 Ready 生命周期沿用子智能体目录口径：首读/等待远端算 loading，读取失败算不可用。
  const nativeCatalogStatus: SubagentModelCatalogStatus =
    nativeModelState.status === "ready"
      ? "ready"
      : nativeModelState.status === "loading" ||
          (nativeModelState.status === "unavailable" &&
            nativeModelState.reason === "remote-waiting")
        ? "loading"
        : "unavailable";
  const nativeModelGroups = useMemo(() => {
    if (!nativeModelView) return [];
    return buildRegistryModelSelectGroups(ZCODE_AGENT_PROVIDER, nativeModelView, {
      startPlanBadgeLabel: intl.formatMessage({
        id: "settings.modelProvider.connectionMode.startPlanBadge",
      }),
      apiKeyLabel: intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
      codingPlanLabel: intl.formatMessage({
        id: "settings.modelProvider.connectionMode.codingPlan",
      }),
    });
  }, [intl, nativeModelView]);
  const nativeDefault = defaultAgent?.kind === "native" ? defaultAgent : null;
  // 候选 item.value 由 encodeCustomModelValue 编码；这里必须用同一编码，
  // 否则选择后回读会匹配不上候选，触发器退回显示 providerId 并隐藏思考程度。
  const nativeModelValue = nativeDefault?.modelSelection
    ? encodeCustomModelValue(
        nativeDefault.modelSelection.providerId,
        nativeDefault.modelSelection.modelId,
      )
    : DEFAULT_NATIVE_INHERIT_MODEL_VALUE;
  const nativeModelAvailable = isSubagentModelAvailable(
    nativeModelGroups,
    nativeModelValue,
    nativeCatalogStatus,
  );
  const nativeThoughtState = resolveSubagentThoughtOptionState({
    model: nativeModelValue,
    modelAvailable: nativeModelAvailable,
    modelSelectionView: nativeModelView,
    modelCatalogStatus: nativeCatalogStatus,
    thoughtLevel: nativeDefault?.modelSelection?.options?.reasoningLevel,
  });
  let nativeModelTriggerLabel: string;
  if (nativeModelValue === DEFAULT_NATIVE_INHERIT_MODEL_VALUE) {
    nativeModelTriggerLabel = intl.formatMessage({ id: "settings.acp.defaultModelInherit" });
  } else {
    const displayName = resolveModelDisplayName(nativeModelGroups, nativeModelValue);
    const persistedSelection = nativeDefault?.modelSelection;
    nativeModelTriggerLabel =
      displayName ??
      // 候选里已不存在（provider 被删或停用）时退回可读身份，不能展示编码串。
      (persistedSelection
        ? `${persistedSelection.providerId} / ${persistedSelection.modelId}`
        : nativeModelValue);
  }
  // 原生分支选模型（§24）：落盘保存控件展示的正常默认档位，避免界面有值而持久化缺少 reasoningLevel。
  const handleNativeModelChange = useCallback(
    (nextValue: string) => {
      if (nextValue === DEFAULT_NATIVE_INHERIT_MODEL_VALUE) {
        void onChange({ kind: "native" });
        return;
      }
      if (!nativeModelView) return;
      const parsed = parseModelPickerValue(nextValue);
      const completed = completeNewModelSelection(nativeModelView, parsed) ?? parsed;
      const thoughtState = resolveSubagentThoughtOptionState({
        model: nextValue,
        modelAvailable: true,
        modelSelectionView: nativeModelView,
        modelCatalogStatus: "ready",
        thoughtLevel: completed.options?.reasoningLevel,
      });
      const reasoningLevel = resolvedSubagentThoughtLevel(thoughtState);
      const modelSelection: ModelSelection = reasoningLevel
        ? { ...completed, options: { ...completed.options, reasoningLevel } }
        : completed;
      void onChange({ kind: "native", modelSelection });
    },
    [nativeModelView, onChange],
  );
  const handleNativeThoughtCommit = useCallback(
    (thoughtLevel: string) => {
      const base = nativeDefault?.modelSelection;
      if (!base) return;
      const reasoningLevel = thoughtLevel.trim() || undefined;
      void onChange({
        kind: "native",
        modelSelection: reasoningLevel
          ? { ...base, options: { ...base.options, reasoningLevel } }
          : { providerId: base.providerId, modelId: base.modelId },
      });
    },
    [nativeDefault, onChange],
  );
  const handleTestNativeModel = useCallback(async () => {
    const selection = nativeDefault?.modelSelection;
    if (!selection || nativeModelTestPending) {
      return;
    }

    const modelLabel =
      resolveModelDisplayName(nativeModelGroups, nativeModelValue) ?? selection.modelId;
    const unknownReason = intl.formatMessage({
      id: "settings.modelProvider.testModel.error.unknown",
    });
    const feedbackKey = `acp-default-native-test:${selection.providerId}:${selection.modelId}`;
    const showResult = (message: string, success: boolean) =>
      toast(message, {
        variant: success ? "success" : "warning",
        dedupeKey: feedbackKey,
        durationMs: success ? 3_500 : 8_000,
        dismissible: true,
        dismissLabel: intl.formatMessage({ id: "common.close" }),
      });

    setNativeModelTestPending(true);
    try {
      // Provider 配置与连通性测试属于本机 Host；远程 workspace 的路径不能交给本机，
      // 改用 Host 解析的本机对话目录作为 cwd（与模型供应商设置同一条链路）。
      let testWorkspacePath = workspaceIdentity?.trim() ? "" : (workspacePath?.trim() ?? "");
      if (!testWorkspacePath) {
        testWorkspacePath = (await fileService.ensureConversationWorkspace()).path;
      }
      const result = await providerSettingsService.testModelConnectivity({
        workspacePath: testWorkspacePath,
        providerId: selection.providerId,
        modelId: selection.modelId,
      });
      if (result.success) {
        showResult(
          intl.formatMessage({ id: "settings.acp.testModel.success" }, { model: modelLabel }),
          true,
        );
      } else {
        // 与模型供应商设置同一口径：资格失败用本地化原因，其他执行错误保留原消息。
        const reason =
          result.error.code === "provider-unavailable"
            ? intl.formatMessage({ id: "settings.modelProvider.testModel.providerUnavailable" })
            : result.error.code === "model-unavailable"
              ? intl.formatMessage({ id: "settings.modelProvider.testModel.modelUnavailable" })
              : result.error.message.trim() || unknownReason;
        showResult(
          intl.formatMessage(
            { id: "settings.acp.testModel.failed" },
            { model: modelLabel, reason },
          ),
          false,
        );
      }
    } catch (error) {
      showResult(
        intl.formatMessage(
          { id: "settings.acp.testModel.failed" },
          {
            model: modelLabel,
            reason: error instanceof Error ? error.message : unknownReason,
          },
        ),
        false,
      );
    } finally {
      setNativeModelTestPending(false);
    }
  }, [
    fileService,
    intl,
    nativeDefault,
    nativeModelGroups,
    nativeModelTestPending,
    nativeModelValue,
    providerSettingsService,
    workspaceIdentity,
    workspacePath,
  ]);
  const nativeFooterActions = useMemo<ModelSelectFooterAction[]>(
    () => [
      {
        key: "acp-default:native-inherit",
        label: intl.formatMessage({ id: "settings.acp.defaultModelInherit" }),
        onSelect: () => handleNativeModelChange(DEFAULT_NATIVE_INHERIT_MODEL_VALUE),
        selected: nativeModelValue === DEFAULT_NATIVE_INHERIT_MODEL_VALUE,
      },
    ],
    [handleNativeModelChange, intl, nativeModelValue],
  );
  return (
    <div className="space-y-2" data-testid="acp-default-agent-section">
      <h3 className="text-ui-sm font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "settings.acp.defaultGroup" })}
      </h3>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-border px-3 py-2.5">
        <div className="flex items-center gap-2">
          <ControlHintTooltip title={intl.formatMessage({ id: "settings.acp.defaultAgentHint" })}>
            <span className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.acp.defaultAgentLabel" })}
            </span>
          </ControlHintTooltip>
          <V4ComposerBackendSwitch
            agentBackendId={defaultAgent?.kind === "acp" ? defaultAgent.agentBackendId : undefined}
            disabled={false}
            agentService={agentService}
            returnFocusSelector={null}
            activeConfigPicker={picker}
            onConfigPickerOpenChange={handlePickerOpenChange}
            onSelectAgentBackend={(backendId) =>
              // 切回原生保留已配置的原生模型/思考；首次切原生落空配置（不覆盖新会话）。
              void onChange(
                backendId
                  ? { kind: "acp", agentBackendId: backendId }
                  : defaultAgent?.kind === "native"
                    ? defaultAgent
                    : { kind: "native" },
              )
            }
          />
        </div>
        {defaultAgent && workspacePath && defaultAgent.kind === "acp" ? (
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
                agentBackendId={defaultAgent.agentBackendId}
                agentBackendModelId={defaultAgent.modelId}
                disabled={false}
                agentService={agentService}
                activeConfigPicker={picker}
                onConfigPickerOpenChange={handlePickerOpenChange}
                onSelectAgentBackendModel={(modelId) => {
                  const { modelId: _omit, ...rest } = defaultAgent;
                  void onChange(modelId ? { ...rest, modelId } : rest);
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
                  currentValue={defaultAgent.thoughtLevel}
                  disabled={false}
                  activeConfigPicker={picker}
                  onConfigPickerOpenChange={handlePickerOpenChange}
                  onSelect={(value) => void onChange({ ...defaultAgent, thoughtLevel: value })}
                />
              </div>
            ) : null}
          </>
        ) : null}
        {defaultAgent?.kind === "native" ? (
          <>
            <div className="flex items-center gap-2">
              <ControlHintTooltip
                title={intl.formatMessage({ id: "settings.acp.defaultModelHint" })}
              >
                <span className="text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.acp.defaultModelLabel" })}
                </span>
              </ControlHintTooltip>
              <ModelConfigSelect
                modelGroups={nativeModelGroups}
                normalizedValue={nativeModelValue}
                triggerLabel={nativeModelTriggerLabel}
                showManageModelsAction={false}
                lockReasonMessage=""
                isItemLocked={defaultNativeItemNeverLocked}
                onValueChange={handleNativeModelChange}
                footerActions={nativeFooterActions}
                manageModelsLabel=""
                contentSide="top"
                contentAlign="end"
                focusSelectorOnClose={null}
                labelVisibilityClassName="inline-flex min-w-0"
                triggerClassName="h-8 w-fit max-w-52 min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
                triggerLabelClassName="inline-flex min-w-0 truncate text-left"
                disabled={nativeCatalogStatus !== "ready"}
              />
              {nativeDefault?.modelSelection ? (
                <ControlHintTooltip
                  title={intl.formatMessage({ id: "settings.acp.testModel.hint" })}
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={nativeModelTestPending}
                    onClick={() => void handleTestNativeModel()}
                  >
                    {nativeModelTestPending ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <Unplug className="size-3.5" />
                    )}
                    {intl.formatMessage({ id: "settings.acp.testModel" })}
                  </Button>
                </ControlHintTooltip>
              ) : null}
            </div>
            {nativeThoughtState.kind !== "not-applicable" ? (
              <div className="flex items-center gap-2">
                <ControlHintTooltip
                  title={intl.formatMessage({ id: "settings.acp.defaultThoughtHint" })}
                >
                  <span className="text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.acp.defaultThoughtLabel" })}
                  </span>
                </ControlHintTooltip>
                <SubagentReasoningField
                  intl={intl}
                  state={nativeThoughtState}
                  disabled={nativeCatalogStatus !== "ready"}
                  labelVisibilityClassName="hidden sm:inline-flex"
                  onValueCommit={handleNativeThoughtCommit}
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
