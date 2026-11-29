import { useCallback, useMemo, useState } from "react";
import { ZCODE_AGENT_PROVIDER, type ModelSelection } from "@zcode/shared";
import { completeNewModelSelection } from "@zcode/provider";
import { ModelConfigSelect, type ModelSelectFooterAction } from "@/ModelConfigSelect.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  buildRegistryModelSelectGroups,
  resolveModelDisplayName,
} from "@/lib/modelSelectionGroups.js";
import { parseModelPickerValue } from "@/lib/zcodeSessionProjection.js";

const FOLLOW_CURRENT_MODEL_VALUE = "follow-current";

/**
 * 设置 → 智能体页的「提示词优化」配置（docs/ui/composer-prompt-optimize.md）：
 * 读写当前 workspace 所属 Host 的 AppSettings，保证远程 workspace 下配置与优化请求同一 Host。
 * 该区块不依赖 ACP crud 能力：ACP 不可用时仍可配置提示词优化模型。
 */
export function PromptOptimizationSetting({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
}) {
  const { intl } = useZCodeIntl();
  const [saving, setSaving] = useState(false);
  const workspaceServices = useWorkspaceServices(
    workspacePath ?? undefined,
    null,
    workspaceIdentity,
  );
  const settingsRead = useSettings({ services: workspaceServices });
  const modelRead = useModelSelectionServiceView(
    workspaceServices.modelSelectionService,
    true,
    "remote-waiting",
  );
  const modelView = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const catalogReady = modelRead.state.status === "ready";
  const configured = settingsRead.settings?.promptOptimizationModelSelection;

  const modelGroups = useMemo(() => {
    if (!modelView) return [];
    return buildRegistryModelSelectGroups(ZCODE_AGENT_PROVIDER, modelView, {
      startPlanBadgeLabel: intl.formatMessage({
        id: "settings.modelProvider.connectionMode.startPlanBadge",
      }),
      apiKeyLabel: intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
      codingPlanLabel: intl.formatMessage({
        id: "settings.modelProvider.connectionMode.codingPlan",
      }),
    });
  }, [intl, modelView]);

  const pickerValue = configured
    ? `${configured.providerId}/${configured.modelId}`
    : FOLLOW_CURRENT_MODEL_VALUE;
  const triggerLabel = configured
    ? (resolveModelDisplayName(modelGroups, pickerValue) ?? pickerValue)
    : intl.formatMessage({ id: "settings.acp.promptOptimization.followCurrent" });

  const save = useCallback(
    async (selection: ModelSelection | null) => {
      setSaving(true);
      try {
        // null 是「清除覆盖、回到跟随当前对话模型」的删除哨兵：RPC 会吞掉 undefined，
        // 服务端 normalizeSettingsPatch 负责把 null 归一成字段删除。
        await settingsRead.update({
          promptOptimizationModelSelection: selection as unknown as ModelSelection | undefined,
        });
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setSaving(false);
      }
    },
    [settingsRead],
  );

  const handleModelChange = useCallback(
    (nextValue: string) => {
      if (nextValue === FOLLOW_CURRENT_MODEL_VALUE) {
        void save(null);
        return;
      }
      if (!modelView) return;
      const parsed = parseModelPickerValue(nextValue);
      void save(completeNewModelSelection(modelView, parsed) ?? parsed);
    },
    [modelView, save],
  );

  const footerActions = useMemo<ModelSelectFooterAction[]>(
    () => [
      {
        key: "prompt-optimization:follow-current",
        label: intl.formatMessage({ id: "settings.acp.promptOptimization.followCurrent" }),
        onSelect: () => handleModelChange(FOLLOW_CURRENT_MODEL_VALUE),
        selected: pickerValue === FOLLOW_CURRENT_MODEL_VALUE,
      },
    ],
    [handleModelChange, intl, pickerValue],
  );

  return (
    <div className="space-y-2" data-testid="settings-prompt-optimization">
      <h3 className="text-ui-sm font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "settings.acp.promptOptimization.title" })}
      </h3>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-border px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.acp.promptOptimization.modelLabel" })}
          </span>
          <ModelConfigSelect
            modelGroups={modelGroups}
            normalizedValue={pickerValue}
            triggerLabel={triggerLabel}
            showManageModelsAction={false}
            lockReasonMessage=""
            isItemLocked={() => false}
            onValueChange={handleModelChange}
            footerActions={footerActions}
            manageModelsLabel=""
            contentSide="bottom"
            focusSelectorOnClose={null}
            labelVisibilityClassName="inline-flex min-w-0"
            triggerClassName="h-8 w-fit max-w-52 min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
            triggerLabelClassName="inline-flex min-w-0 truncate text-left"
            disabled={saving || !catalogReady}
          />
        </div>
        <p className="text-ui-xs text-foreground-subtlest">
          {intl.formatMessage({ id: "settings.acp.promptOptimization.description" })}
        </p>
      </div>
    </div>
  );
}
