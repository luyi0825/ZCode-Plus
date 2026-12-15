// 设置 › Agent 能力 › Bot（docs/agent-bot-design.md §8.3.1）：功能总开关、记忆自动进化、进化模型、
// 进化思考程度、进化频率、新建 Bot 使用的智能体、数据目录（只读）。
// Bot 的全局设置全部在这一页；设置的事实在服务端，这里只发起修改并展示服务端返回的值。
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { completeNewModelSelection } from "@zcode/provider";
import type {
  AgentBotBackendOption,
  AgentBotSettings,
  ModelSelection,
} from "@zcode/shared";
import { AGENT_BOT_EVOLUTION_FREQUENCIES, ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import {
  TID_SETTINGS_AGENT_BOT,
  TID_SETTINGS_AGENT_BOT_DATA_DIR,
  TID_SETTINGS_AGENT_BOT_ENABLED,
  TID_SETTINGS_AGENT_BOT_EVOLUTION_MODEL,
  TID_SETTINGS_AGENT_BOT_EVOLUTION_THOUGHT,
  TID_SETTINGS_AGENT_BOT_FREQUENCY,
  TID_SETTINGS_AGENT_BOT_MEMORY_EVOLUTION,
} from "@zcode/shared/test-ids";
import { agentBotBackendKey } from "@/agent-bot/index.js";
import { ModelConfigSelect, type ModelSelectFooterAction } from "@/ModelConfigSelect.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { buildRegistryModelSelectGroups, resolveModelDisplayName } from "@/lib/modelSelectionGroups.js";
import { resolveModelThoughtOption } from "@/lib/modelThoughtOption.js";
import { encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import { parseModelPickerValue } from "@/lib/zcodeSessionProjection.js";
import { thoughtLevelLabelId } from "@/chat-input-toolbar/thoughtLevelLabels.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

type AgentBotSettingsView = AgentBotSettings & { dataDir: string };

/** 进化模型选择器里表示「跟随当前模型」的值；设置里对应 null。 */
const FOLLOW_CURRENT_MODEL_VALUE = "follow-current";

/** 页面上各自发起保存的六项。 */
type SaveStage =
  | "enabled"
  | "memory"
  | "evolutionModel"
  | "evolutionThought"
  | "frequency"
  | "backend";

export function AgentBotSettingsSection() {
  const { agentBotRegistryService, modelSelectionService } = useServices();
  const { intl } = useZCodeIntl();
  const [settings, setSettings] = useState<AgentBotSettingsView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [backendOptions, setBackendOptions] = useState<AgentBotBackendOption[]>([]);
  // 保存中状态按项记录，各开关、进化模型、进化思考程度与新建 Bot 使用的智能体互不阻塞。
  const [saving, setSaving] = useState<Record<SaveStage, boolean>>({
    enabled: false,
    memory: false,
    evolutionModel: false,
    evolutionThought: false,
    frequency: false,
    backend: false,
  });
  const msg = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  // 进化模型的候选来自模型注册表；目录没读到时选择器置灰。
  const modelRead = useModelSelectionServiceView(modelSelectionService);
  const modelView = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const modelGroups = useMemo(
    () =>
      modelView
        ? buildRegistryModelSelectGroups(ZCODE_AGENT_PROVIDER, modelView, {
            startPlanBadgeLabel: intl.formatMessage({
              id: "settings.modelProvider.connectionMode.startPlanBadge",
            }),
            apiKeyLabel: intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
            codingPlanLabel: intl.formatMessage({
              id: "settings.modelProvider.connectionMode.codingPlan",
            }),
          })
        : [],
    [intl, modelView],
  );
  const evolutionModel = settings?.evolutionModelSelection ?? null;
  const pickerValue = evolutionModel
    ? encodeCustomModelValue(evolutionModel.providerId, evolutionModel.modelId)
    : FOLLOW_CURRENT_MODEL_VALUE;
  const followLabel = msg("settings.agentBot.evolutionModelFollow");
  // 跟随当前模型时把「当前是哪个模型」显示出来，不用用户自己猜。
  let triggerLabel = followLabel;
  if (evolutionModel) {
    triggerLabel = resolveModelDisplayName(modelGroups, pickerValue) ?? pickerValue;
  } else if (modelView?.preferredSelection) {
    const preferred = modelView.preferredSelection;
    const currentModel = resolveModelDisplayName(
      modelGroups,
      encodeCustomModelValue(preferred.providerId, preferred.modelId),
    );
    if (currentModel) {
      triggerLabel = msg("settings.agentBot.evolutionModelFollowCurrent", {
        model: currentModel,
      });
    }
  }
  // 进化思考程度的候选随进化模型变化，没有固定模型时随当前模型；没选过时显示最低档。
  const evolutionModelId = evolutionModel ?? modelView?.preferredSelection ?? null;
  const thoughtLevels = useMemo(() => {
    if (!evolutionModelId || !modelView) return [];
    const thought = resolveModelThoughtOption({
      modelSelectionView: modelView,
      providerId: evolutionModelId.providerId,
      modelId: evolutionModelId.modelId,
    });
    return (thought?.options ?? []).map((option) => option.value);
  }, [evolutionModelId, modelView]);
  const evolutionThought = settings?.evolutionThoughtLevel ?? null;
  const thoughtValue =
    evolutionThought && thoughtLevels.includes(evolutionThought)
      ? evolutionThought
      : (thoughtLevels[0] ?? "");
  const levelLabel = (level: string) => {
    const labelId = thoughtLevelLabelId(level);
    return labelId ? intl.formatMessage({ id: labelId }) : level;
  };

  const load = useCallback(async () => {
    try {
      const [nextSettings, nextOptions] = await Promise.all([
        agentBotRegistryService.getSettings(),
        agentBotRegistryService.listBackendOptions(),
      ]);
      setSettings(nextSettings);
      setBackendOptions(nextOptions);
      setLoadFailed(false);
    } catch (error) {
      logger.warn("[agent-bot] 读取 Bot 设置失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      setLoadFailed(true);
    }
  }, [agentBotRegistryService]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Partial<AgentBotSettings>, stage: SaveStage) => {
    setSaving((current) => ({ ...current, [stage]: true }));
    try {
      const saved = await agentBotRegistryService.updateSettings(patch);
      // dataDir 不落盘，updateSettings 不返回它，沿用读取时的值。
      setSettings((current) => (current ? { ...current, ...saved } : current));
      toast(msg("settings.agentBot.saved"));
    } catch (error) {
      logger.warn("[agent-bot] 保存 Bot 设置失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      toast(msg("settings.agentBot.saveFailed"));
    } finally {
      setSaving((current) => ({ ...current, [stage]: false }));
    }
  };

  // 换了进化模型后思考档位回到最低档：不同模型的档位不一定通用。
  const saveEvolutionModel = (selection: ModelSelection | null) =>
    void save(
      { evolutionModelSelection: selection, evolutionThoughtLevel: null },
      "evolutionModel",
    );
  const handleEvolutionModelChange = (value: string) => {
    if (!modelView) return;
    const parsed = parseModelPickerValue(value);
    // 与提示词优化的模型选择一致：保存前补齐思考档位。
    saveEvolutionModel(completeNewModelSelection(modelView, parsed) ?? parsed);
  };
  const footerActions: ModelSelectFooterAction[] = [
    {
      key: "agent-bot:evolution-model-follow",
      label: followLabel,
      onSelect: () => saveEvolutionModel(null),
      selected: pickerValue === FOLLOW_CURRENT_MODEL_VALUE,
    },
  ];

  if (loadFailed) {
    return (
      <p role="alert" className="flex items-center gap-3 text-ui-base text-foreground-subtle">
        {msg("settings.agentBot.loadFailed")}
        <Button variant="outline" size="sm" onClick={() => void load()}>
          <RotateCcw className="size-3.5" />
          {msg("common.retry")}
        </Button>
      </p>
    );
  }
  if (!settings) {
    return <p className="text-ui-base text-foreground-subtle">{msg("common.loading")}</p>;
  }

  return (
    <div className="space-y-3" data-testid={TID_SETTINGS_AGENT_BOT}>
      <SettingsGroupCard>
        <SettingsRow
          label={msg("settings.agentBot.enabled")}
          description={msg("settings.agentBot.enabledDescription")}
          control={
            <Switch
              data-testid={TID_SETTINGS_AGENT_BOT_ENABLED}
              aria-label={msg("settings.agentBot.enabled")}
              checked={settings.enabled}
              disabled={saving.enabled}
              onCheckedChange={(checked) => void save({ enabled: checked }, "enabled")}
            />
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.autoMemoryEvolution")}
          description={msg("settings.agentBot.autoMemoryEvolutionDescription")}
          control={
            <Switch
              data-testid={TID_SETTINGS_AGENT_BOT_MEMORY_EVOLUTION}
              aria-label={msg("settings.agentBot.autoMemoryEvolution")}
              checked={settings.autoMemoryEvolution}
              disabled={saving.memory}
              onCheckedChange={(checked) => void save({ autoMemoryEvolution: checked }, "memory")}
            />
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.evolutionModel")}
          description={msg("settings.agentBot.evolutionModelDescription")}
          control={
            <ModelConfigSelect
              modelGroups={modelGroups}
              normalizedValue={pickerValue}
              triggerLabel={triggerLabel}
              showManageModelsAction={false}
              lockReasonMessage=""
              isItemLocked={() => false}
              onValueChange={handleEvolutionModelChange}
              footerActions={footerActions}
              manageModelsLabel=""
              triggerTestId={TID_SETTINGS_AGENT_BOT_EVOLUTION_MODEL}
              contentSide="bottom"
              contentAlign="end"
              focusSelectorOnClose={null}
              labelVisibilityClassName="inline-flex min-w-0"
              triggerClassName="h-8 w-full min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
              triggerLabelClassName="inline-flex min-w-0 truncate text-left"
              disabled={!modelView || saving.evolutionModel}
            />
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.evolutionThought")}
          description={msg("settings.agentBot.evolutionThoughtDescription")}
          control={
            <Select
              {...(thoughtValue ? { value: thoughtValue } : {})}
              onValueChange={(value) =>
                void save({ evolutionThoughtLevel: value }, "evolutionThought")
              }
              disabled={thoughtLevels.length === 0 || saving.evolutionThought}
            >
              <SelectTrigger
                className="w-full min-w-0 justify-between"
                data-testid={TID_SETTINGS_AGENT_BOT_EVOLUTION_THOUGHT}
                aria-label={msg("settings.agentBot.evolutionThought")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {thoughtLevels.map((level) => (
                  <SelectItem key={level} value={level}>
                    {levelLabel(level)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.evolutionFrequency")}
          description={msg("settings.agentBot.evolutionFrequencyDescription")}
          control={
            <Select
              value={settings.evolutionFrequency}
              disabled={!settings.autoMemoryEvolution || saving.frequency}
              onValueChange={(value) => {
                // 选项只在枚举里产生；没开进化时整行置灰，这里只是兜底。
                if ((AGENT_BOT_EVOLUTION_FREQUENCIES as readonly string[]).includes(value)) {
                  void save(
                    { evolutionFrequency: value as (typeof AGENT_BOT_EVOLUTION_FREQUENCIES)[number] },
                    "frequency",
                  );
                }
              }}
              aria-label={msg("settings.agentBot.evolutionFrequency")}
            >
              <SelectTrigger
                className="w-full min-w-0 justify-between"
                data-testid={TID_SETTINGS_AGENT_BOT_FREQUENCY}
                aria-label={msg("settings.agentBot.evolutionFrequency")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AGENT_BOT_EVOLUTION_FREQUENCIES.map((frequency) => (
                  <SelectItem key={frequency} value={frequency}>
                    {msg(`agentBot.form.frequency.${frequency}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.defaultBackend")}
          description={msg("settings.agentBot.defaultBackendDescription")}
          control={
            <Select
              value={agentBotBackendKey(settings.defaultBackend)}
              onValueChange={(value) => {
                const backend = backendOptions.find(
                  (option) => agentBotBackendKey(option.backend) === value,
                )?.backend;
                // 选项尚未读到时不会产生新的值；只有选到真实后端才保存。
                if (backend) void save({ defaultBackend: backend }, "backend");
              }}
              disabled={saving.backend}
            >
              <SelectTrigger
                className="w-full min-w-0 justify-between"
                aria-label={msg("settings.agentBot.defaultBackend")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {backendOptions.map((option) => (
                  <SelectItem
                    key={agentBotBackendKey(option.backend)}
                    value={agentBotBackendKey(option.backend)}
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.dataDir")}
          description={msg("settings.agentBot.dataDirDescription")}
          controlLayout="wide"
          control={
            <code
              data-testid={TID_SETTINGS_AGENT_BOT_DATA_DIR}
              className="block w-full font-mono text-ui-sm text-foreground break-all"
            >
              {settings.dataDir}
            </code>
          }
        />
      </SettingsGroupCard>
    </div>
  );
}
