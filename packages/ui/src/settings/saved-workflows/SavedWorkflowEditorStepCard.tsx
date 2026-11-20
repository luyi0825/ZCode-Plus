// 声明式编辑器里的一步：步骤名、prompt、技能多选、模型选择与排序 / 删除。
// 模型清单与「配置」弹层同源（useWorkflowSettingsModelChoices）；技能来自 workspace 扫描
// （useSkills 的 draft 态）。缺省模型 = 跟随主 agent，落盘时省略 model 键。

import { useCallback, useMemo } from "react";
import { ChevronDown, ChevronUp, Trash2, X } from "lucide-react";
import {
  TID_WORKFLOW_EDITOR_STEP,
  TID_WORKFLOW_EDITOR_STEP_DOWN,
  TID_WORKFLOW_EDITOR_STEP_MODEL,
  TID_WORKFLOW_EDITOR_STEP_NAME,
  TID_WORKFLOW_EDITOR_STEP_PROMPT,
  TID_WORKFLOW_EDITOR_STEP_REMOVE,
  TID_WORKFLOW_EDITOR_STEP_SKILLS,
  TID_WORKFLOW_EDITOR_STEP_UP,
} from "@zcode/shared";
import { testId } from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { cn } from "@/components/lib/utils.js";
import type { ConversationSkillCatalogState } from "@/hooks/useSkills.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  MODEL_CONFIG_SELECT_BADGE_CLASS_NAME,
  ModelConfigSelect,
  type ModelSelectGroupItem,
} from "@/ModelConfigSelect.js";
import type { useWorkflowSettingsModelChoices } from "@/components/workflow-timeline/useWorkflowSettingsModelChoices.js";
import type { WorkflowRunSettingsModel } from "@/components/workflow-timeline/workflowRunSettings.js";
import { SettingsFormTextarea } from "@/settings/SettingsFormTextarea.js";
import type {
  SavedWorkflowEditorStep,
  SavedWorkflowEditorStepErrors,
} from "@/settings/saved-workflows/savedWorkflowEditorDraft.js";

/** 「默认（跟随主 agent）」项的菜单值：落在真实模型值域之外。 */
const DEFAULT_MODEL_VALUE = "workflow-editor:default-model";
const MODEL_ITEM_NEVER_LOCKED = () => false;

export type SavedWorkflowEditorModelChoices = ReturnType<typeof useWorkflowSettingsModelChoices>;

interface SavedWorkflowEditorStepCardProps {
  step: SavedWorkflowEditorStep;
  index: number;
  total: number;
  errors: SavedWorkflowEditorStepErrors | undefined;
  choices: SavedWorkflowEditorModelChoices;
  skills: ConversationSkillCatalogState;
  /** 没有可读取清单的 workspace（全局档且无本地项目）：模型退成静态文字，技能只有空态。 */
  catalogAvailable: boolean;
  onChange: (key: string, patch: Partial<Omit<SavedWorkflowEditorStep, "key">>) => void;
  onMove: (key: string, delta: -1 | 1) => void;
  onRemove: (key: string) => void;
}

export function SavedWorkflowEditorStepCard({
  step,
  index,
  total,
  errors,
  choices,
  skills,
  catalogAvailable,
  onChange,
  onMove,
  onRemove,
}: SavedWorkflowEditorStepCardProps) {
  const { intl } = useZCodeIntl();
  const defaultModelLabel = intl.formatMessage({
    id: "workflows.hub.detail.steps.modelDefault",
  });
  // ModelConfigSelect 是 memo 组件：leading 项与回调不能是每次渲染的新引用。
  const leadingItems = useMemo<readonly ModelSelectGroupItem[]>(
    () => [
      {
        key: "workflow-editor:default-model",
        value: DEFAULT_MODEL_VALUE,
        name: defaultModelLabel,
      },
    ],
    [defaultModelLabel],
  );
  const { pick } = choices;
  const stepKey = step.key;
  const stepModel = step.model;
  const handleModelChange = useCallback(
    (value: string) => {
      const model: WorkflowRunSettingsModel =
        value === DEFAULT_MODEL_VALUE ? { kind: "session" } : pick(value, stepModel);
      onChange(stepKey, { model });
    },
    [onChange, pick, stepKey, stepModel],
  );

  const face = choices.describe(step.model);
  const isDefaultModel = step.model.kind === "session";
  const skillCount = step.skills.length;
  const toggleSkill = (name: string) => {
    onChange(step.key, {
      skills: step.skills.includes(name)
        ? step.skills.filter((skill) => skill !== name)
        : [...step.skills, name],
    });
  };

  return (
    <li
      data-testid={testId(TID_WORKFLOW_EDITOR_STEP, step.key)}
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3"
    >
      <div className="flex items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border text-ui-sm text-foreground-subtle">
          {index + 1}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            data-testid={testId(TID_WORKFLOW_EDITOR_STEP_NAME, step.key)}
            className="h-8 font-mono"
            value={step.name}
            placeholder={intl.formatMessage({ id: "workflows.editor.step.name.placeholder" })}
            aria-invalid={errors?.name !== undefined}
            onChange={(event) => onChange(step.key, { name: event.target.value })}
          />
          {errors?.name === "duplicate" ? (
            <p className="text-ui-sm text-destructive">
              {intl.formatMessage({ id: "workflows.editor.error.stepNameDuplicate" })}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={intl.formatMessage({ id: "workflows.editor.step.up" })}
            data-testid={testId(TID_WORKFLOW_EDITOR_STEP_UP, step.key)}
            disabled={index === 0}
            onClick={() => onMove(step.key, -1)}
          >
            <ChevronUp className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={intl.formatMessage({ id: "workflows.editor.step.down" })}
            data-testid={testId(TID_WORKFLOW_EDITOR_STEP_DOWN, step.key)}
            disabled={index === total - 1}
            onClick={() => onMove(step.key, 1)}
          >
            <ChevronDown className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={intl.formatMessage({ id: "workflows.editor.step.remove" })}
            data-testid={testId(TID_WORKFLOW_EDITOR_STEP_REMOVE, step.key)}
            className="text-destructive hover:text-destructive"
            onClick={() => onRemove(step.key)}
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <SettingsFormTextarea
          data-testid={testId(TID_WORKFLOW_EDITOR_STEP_PROMPT, step.key)}
          className="min-h-20"
          value={step.prompt}
          placeholder={intl.formatMessage({ id: "workflows.editor.step.prompt.placeholder" })}
          aria-invalid={errors?.prompt !== undefined}
          onChange={(event) => onChange(step.key, { prompt: event.target.value })}
        />
        {errors?.prompt === "required" ? (
          <p className="text-ui-sm text-destructive">
            {intl.formatMessage({ id: "workflows.editor.error.promptRequired" })}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={testId(TID_WORKFLOW_EDITOR_STEP_SKILLS, step.key)}
            >
              {intl.formatMessage({ id: "workflows.editor.step.skills" })}
              {skillCount > 0 ? (
                <span className={MODEL_CONFIG_SELECT_BADGE_CLASS_NAME}>{skillCount}</span>
              ) : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 p-2">
            {skillCount > 0 ? (
              <div className="mb-2 flex flex-wrap gap-1.5 border-b border-border pb-2">
                {step.skills.map((skill) => (
                  <span
                    key={skill}
                    className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-ui-sm text-foreground-subtle"
                  >
                    {skill}
                    <button
                      type="button"
                      aria-label={intl.formatMessage({
                        id: "workflows.editor.step.skills.remove",
                      })}
                      className="text-foreground-subtlest hover:text-foreground"
                      onClick={() => toggleSkill(skill)}
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <div className="max-h-60 overflow-y-auto">
              {skills.loading ? (
                <p className="px-2 py-1.5 text-ui-sm text-foreground-subtlest">
                  {intl.formatMessage({ id: "workflows.editor.step.skills.loading" })}
                </p>
              ) : skills.skills.length === 0 ? (
                <p className="px-2 py-1.5 text-ui-sm text-foreground-subtlest">
                  {intl.formatMessage({ id: "workflows.editor.step.skills.empty" })}
                </p>
              ) : (
                skills.skills.map((skill) => {
                  const checked = step.skills.includes(skill.name);
                  return (
                    <button
                      key={skill.id}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                      onClick={() => toggleSkill(skill.name)}
                    >
                      <Checkbox checked={checked} tabIndex={-1} className="pointer-events-none mt-0.5" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui-base text-foreground">
                          {skill.name}
                        </span>
                        {skill.description ? (
                          <span className="block truncate text-ui-sm text-foreground-subtle">
                            {skill.description}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </PopoverContent>
        </Popover>

        {catalogAvailable ? (
          <ModelConfigSelect
            contentAlign="start"
            contentSide="bottom"
            disabled={choices.loading}
            focusSelectorOnClose={null}
            isItemLocked={MODEL_ITEM_NEVER_LOCKED}
            labelVisibilityClassName="inline-flex min-w-0"
            leadingItems={leadingItems}
            lockReasonMessage=""
            modelGroups={choices.groups}
            normalizedValue={isDefaultModel ? DEFAULT_MODEL_VALUE : face.value}
            onValueChange={handleModelChange}
            showManageModelsAction={false}
            triggerLabel={isDefaultModel ? defaultModelLabel : face.triggerLabel}
            triggerTestId={testId(TID_WORKFLOW_EDITOR_STEP_MODEL, step.key)}
            {...(!isDefaultModel && face.unavailable
              ? {
                  triggerBadge: (
                    <span className={cn(MODEL_CONFIG_SELECT_BADGE_CLASS_NAME, "text-warning")}>
                      {intl.formatMessage({
                        id: "chat.toolCall.workflow.run.settings.model.unavailable",
                      })}
                    </span>
                  ),
                }
              : {})}
          />
        ) : (
          <span className="rounded-full border border-border px-2 py-0.5 text-ui-sm text-foreground-subtle">
            {isDefaultModel ? defaultModelLabel : face.triggerLabel}
          </span>
        )}
      </div>
    </li>
  );
}