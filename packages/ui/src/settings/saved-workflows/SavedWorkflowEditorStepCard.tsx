/* oxlint-disable eslint(max-lines) -- 步骤卡集中承载折叠摘要与展开表单；摘要徽章与原生/ACP 模型列后续按子组件边界拆分（本目录未登记受管模块，暂不新增文件）。 */
// 声明式编辑器里的一步：折叠为单行摘要，展开后是 执行方式 → 智能体 → 模型 → 思考程度 → 指令 → 技能 → 并行关系。
// “跟主 Agent 一致”是子 Agent 的默认后端；ZCode 原生与显式 ACP 是独立选项。
// 默认会话步骤智能体/模型/思考程度全部跟随主 Agent（spec「GUI」），三个字段不渲染而非置灰。

import { useCallback, useMemo } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  Plus,
  Trash2,
  TriangleAlertIcon,
  X,
} from "lucide-react";
import {
  TID_WORKFLOW_EDITOR_STEP,
  TID_WORKFLOW_EDITOR_STEP_ACP,
  TID_WORKFLOW_EDITOR_STEP_ACP_MODEL,
  TID_WORKFLOW_EDITOR_STEP_DOWN,
  TID_WORKFLOW_EDITOR_STEP_EXECUTION,
  TID_WORKFLOW_EDITOR_STEP_MODEL,
  TID_WORKFLOW_EDITOR_STEP_NAME,
  TID_WORKFLOW_EDITOR_STEP_PARALLEL,
  TID_WORKFLOW_EDITOR_STEP_PROMPT,
  TID_WORKFLOW_EDITOR_STEP_REMOVE,
  TID_WORKFLOW_EDITOR_STEP_SKILLS,
  TID_WORKFLOW_EDITOR_STEP_SUMMARY,
  TID_WORKFLOW_EDITOR_STEP_THOUGHT,
  TID_WORKFLOW_EDITOR_STEP_UP,
} from "@zcode/shared";
import { testId } from "@zcode/shared/test-ids";
import type { IZCodeAgentService } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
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
import { useAcpAgentModels } from "@/acp-composer-model/useAcpAgentModels.js";
import { SettingsFormTextarea } from "@/settings/SettingsFormTextarea.js";
import type {
  SavedWorkflowEditorStep,
  SavedWorkflowEditorStepErrors,
} from "@/settings/saved-workflows/savedWorkflowEditorDraft.js";
import type { useWorkflowAcpChoices } from "@/settings/saved-workflows/useWorkflowAcpChoices.js";

const DEFAULT_MODEL_VALUE = "workflow-editor:default-model";
const INHERIT_BACKEND_VALUE = "workflow-editor:inherit-backend";
const NATIVE_BACKEND_VALUE = "workflow-editor:native-backend";
const DEFAULT_ACP_MODEL_VALUE = "workflow-editor:default-acp-model";
const DEFAULT_THOUGHT_VALUE = "workflow-editor:default-thought";
const MODEL_ITEM_NEVER_LOCKED = () => false;

export type SavedWorkflowEditorModelChoices = ReturnType<
  typeof useWorkflowSettingsModelChoices
>;
export type SavedWorkflowEditorAcpChoices = ReturnType<
  typeof useWorkflowAcpChoices
>;

interface SavedWorkflowEditorStepCardProps {
  step: SavedWorkflowEditorStep;
  index: number;
  total: number;
  errors: SavedWorkflowEditorStepErrors | undefined;
  /** 并行组内成员：未命名的回退名用「并行步骤」而非「未命名步骤」。 */
  inGroup: boolean;
  expanded: boolean;
  onToggle: () => void;
  choices: SavedWorkflowEditorModelChoices;
  acpChoices: SavedWorkflowEditorAcpChoices;
  acpService: IZCodeAgentService;
  workspacePath: string;
  workspaceIdentity?: string;
  skills: ConversationSkillCatalogState;
  onChange: (
    key: string,
    patch: Partial<Omit<SavedWorkflowEditorStep, "key">>,
  ) => void;
  onMove: (key: string, delta: -1 | 1) => void;
  onRemove: (key: string) => void;
}

export function SavedWorkflowEditorStepCard({
  step,
  index,
  total,
  errors,
  inGroup,
  expanded,
  onToggle,
  choices,
  acpChoices,
  acpService,
  workspacePath,
  workspaceIdentity,
  skills,
  onChange,
  onMove,
  onRemove,
}: SavedWorkflowEditorStepCardProps) {
  const { intl } = useZCodeIntl();
  const session = step.execution === "session";
  const inherit = step.backend === "inherit";
  const native = step.backend === "native";
  const defaultModelLabel = intl.formatMessage({
    id: "workflows.hub.detail.steps.modelDefault",
  });
  const inheritLabel = intl.formatMessage({
    id: "workflows.editor.step.acp.inherit",
  });
  const defaultAcpModelLabel = intl.formatMessage({
    id: "workflows.editor.step.acp.model.default",
  });
  const acpModels = useAcpAgentModels(
    workspacePath,
    workspaceIdentity,
    step.backend === "acp" ? step.acp?.backendId : undefined,
    acpService,
  );
  const acpThoughtOption = acpModels.configOptions.find(
    (option) =>
      option.category === "thought_level" && option.options !== undefined,
  );
  const acpThoughtOptions =
    acpThoughtOption?.options ??
    acpModels.effortLevels.map((level) => ({ value: level, name: level }));
  const acpThoughtValue = step.acp?.thoughtLevel ?? step.acp?.reasoningEffort;
  const leadingItems = useMemo<readonly ModelSelectGroupItem[]>(
    () => [
      {
        key: DEFAULT_MODEL_VALUE,
        value: DEFAULT_MODEL_VALUE,
        name: defaultModelLabel,
      },
    ],
    [defaultModelLabel],
  );
  const acpOptions = useMemo(() => {
    const selected = step.acp?.backendId;
    if (
      selected === undefined ||
      acpChoices.entries.some((entry) => entry.id === selected)
    ) {
      return acpChoices.entries;
    }
    const missing = acpChoices.all.find((entry) => entry.id === selected);
    return missing === undefined
      ? acpChoices.entries
      : [...acpChoices.entries, { ...missing, disabled: true }];
  }, [acpChoices.all, acpChoices.entries, step.acp?.backendId]);
  const acpModelOptions = useMemo(() => {
    const selected = step.acp?.modelId;
    if (
      selected === undefined ||
      acpModels.models.some((model) => model.modelId === selected)
    ) {
      return acpModels.models;
    }
    return [...acpModels.models, { modelId: selected, name: selected }];
  }, [acpModels.models, step.acp?.modelId]);
  const { pick } = choices;
  const stepKey = step.key;
  const stepModel = step.model;
  const handleModelChange = useCallback(
    (value: string) => {
      const model: WorkflowRunSettingsModel =
        value === DEFAULT_MODEL_VALUE
          ? { kind: "session" }
          : pick(value, stepModel);
      onChange(stepKey, { backend: "native", acp: undefined, model });
    },
    [onChange, pick, stepKey, stepModel],
  );
  const handleBackendChange = (value: string) => {
    if (value === INHERIT_BACKEND_VALUE) {
      onChange(stepKey, {
        backend: "inherit",
        acp: undefined,
        model: { kind: "session" },
      });
      return;
    }
    if (value === NATIVE_BACKEND_VALUE) {
      onChange(stepKey, {
        backend: "native",
        acp: undefined,
        model: { kind: "session" },
      });
      return;
    }
    onChange(stepKey, {
      backend: "acp",
      acp: { backendId: value },
      model: { kind: "session" },
    });
  };
  const handleAcpModelChange = (value: string) => {
    if (step.acp === undefined) return;
    onChange(stepKey, {
      acp: {
        backendId: step.acp.backendId,
        ...(value === DEFAULT_ACP_MODEL_VALUE ? {} : { modelId: value }),
      },
    });
  };
  const handleNativeThoughtChange = (value: string) => {
    if (step.model.kind !== "model") return;
    const level = value === DEFAULT_THOUGHT_VALUE ? "" : value;
    const { level: _level, ...model } = step.model;
    void _level;
    onChange(stepKey, {
      model: level.length === 0 ? model : { ...model, level },
    });
  };
  const handleAcpThoughtChange = (value: string) => {
    if (step.acp === undefined) return;
    const level = value === DEFAULT_THOUGHT_VALUE ? "" : value;
    const {
      thoughtLevel: _thoughtLevel,
      reasoningEffort: _reasoningEffort,
      ...acp
    } = step.acp;
    void _thoughtLevel;
    void _reasoningEffort;
    onChange(stepKey, {
      acp:
        acpThoughtOption !== undefined
          ? { ...acp, ...(level.length === 0 ? {} : { thoughtLevel: level }) }
          : {
              ...acp,
              ...(level.length === 0 ? {} : { reasoningEffort: level }),
            },
    });
  };
  const face = choices.describe(step.model);
  const nativeThoughtOptions = face.thoughtOption?.options ?? [];
  const isDefaultModel = step.model.kind === "session";
  const skillCount = step.skills.length;
  const toggleSkill = (name: string) => {
    onChange(step.key, {
      skills: step.skills.includes(name)
        ? step.skills.filter((skill) => skill !== name)
        : [...step.skills, name],
    });
  };
  const backendValue = inherit
    ? INHERIT_BACKEND_VALUE
    : native
      ? NATIVE_BACKEND_VALUE
      : (step.acp?.backendId ?? INHERIT_BACKEND_VALUE);

  // 摘要徽章：默认会话一步概括；子 Agent 展开后端/模型/思考程度，让全流程不必展开即可读。
  const acpBackendLabel =
    acpOptions.find((entry) => entry.id === step.acp?.backendId)?.label ??
    step.acp?.backendId;
  const modelText = isDefaultModel
    ? defaultModelLabel
    : (face.triggerLabel ?? defaultModelLabel);
  const backendBadge = session
    ? intl.formatMessage({ id: "workflows.editor.step.summary.sessionFollow" })
    : inherit
      ? inheritLabel
      : native
        ? `${intl.formatMessage({ id: "workflows.editor.step.backend.nativeShort" })} / ${modelText}${
            step.model.kind === "model" && step.model.level
              ? ` · ${step.model.level}`
              : ""
          }`
        : `${acpBackendLabel} / ${step.acp?.modelId ?? defaultAcpModelLabel}${
            acpThoughtValue ? ` · ${acpThoughtValue}` : ""
          }`;
  const displayName = step.name.trim()
    ? step.name
    : intl.formatMessage({
        id: inGroup
          ? "workflows.editor.step.summary.parallelStep"
          : "workflows.editor.step.summary.unnamed",
      });
  const firstPromptLine = step.prompt.trim().split("\n")[0] ?? "";
  const hasErrors = errors !== undefined;

  return (
    <div
      data-testid={testId(TID_WORKFLOW_EDITOR_STEP, step.key)}
      className={cn(
        "overflow-hidden rounded-xl border bg-surface",
        step.parallelWithPrevious ? "border-primary/40" : "border-border",
        hasErrors ? "border-destructive/50" : null,
      )}
    >
      <div className="flex items-start gap-2 border-b border-border bg-muted/20 px-3 py-2.5">
        <button
          type="button"
          data-testid={testId(TID_WORKFLOW_EDITOR_STEP_SUMMARY, step.key)}
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex min-w-0 flex-1 flex-col gap-1 text-left"
        >
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-ui-base font-medium text-foreground">
              {displayName}
            </span>
            {session ? null : (
              <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-ui-sm text-foreground-subtle">
                {intl.formatMessage({
                  id: "workflows.editor.step.execution.subagent",
                })}
              </span>
            )}
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-ui-sm",
                !session && step.backend === "acp"
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border bg-surface text-foreground-subtle",
              )}
            >
              {backendBadge}
            </span>
            {skillCount > 0 ? (
              <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "workflows.editor.step.skills" })}×
                {skillCount}
              </span>
            ) : null}
            {step.parallelWithPrevious ? (
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-ui-sm text-primary">
                {intl.formatMessage({
                  id: "workflows.editor.step.parallel.badge",
                })}
              </span>
            ) : null}
            {hasErrors ? (
              <TriangleAlertIcon
                className="size-4 shrink-0 text-destructive"
                aria-hidden="true"
              />
            ) : null}
          </span>
          {firstPromptLine.length > 0 ? (
            <span className="block truncate text-ui-sm text-foreground-subtlest">
              {firstPromptLine}
            </span>
          ) : null}
        </button>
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
            aria-label={intl.formatMessage({
              id: "workflows.editor.step.down",
            })}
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
            aria-label={intl.formatMessage({
              id: "workflows.editor.step.remove",
            })}
            data-testid={testId(TID_WORKFLOW_EDITOR_STEP_REMOVE, step.key)}
            className="text-destructive hover:text-destructive"
            onClick={() => onRemove(step.key)}
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-foreground-subtlest",
              expanded && "rotate-180",
            )}
            aria-hidden="true"
          />
        </div>
      </div>

      {expanded ? (
        <div className="flex flex-col gap-5 p-4 sm:p-5">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label
              htmlFor={`workflow-step-name-${step.key}`}
              className="text-ui-sm font-medium text-foreground-subtle"
            >
              {intl.formatMessage({ id: "workflows.editor.step.name.label" })}
            </label>
            <Input
              id={`workflow-step-name-${step.key}`}
              data-testid={testId(TID_WORKFLOW_EDITOR_STEP_NAME, step.key)}
              className="font-mono"
              value={step.name}
              placeholder={intl.formatMessage({
                id: "workflows.editor.step.name.placeholder",
              })}
              aria-invalid={errors?.name !== undefined}
              onChange={(event) =>
                onChange(step.key, { name: event.target.value })
              }
            />
            {errors?.name === "duplicate" ? (
              <p className="text-ui-sm text-destructive">
                {intl.formatMessage({
                  id: "workflows.editor.error.stepNameDuplicate",
                })}
              </p>
            ) : null}
          </div>

          <div
            className={cn(
              "grid gap-4",
              !session &&
                "lg:grid-cols-[minmax(9rem,0.8fr)_minmax(13rem,1fr)_minmax(15rem,1.3fr)]",
            )}
          >
            <div className="flex min-w-0 flex-col gap-1.5">
              <label
                htmlFor={`workflow-step-execution-${step.key}`}
                className="text-ui-sm font-medium text-foreground-subtle"
              >
                {intl.formatMessage({
                  id: "workflows.editor.step.execution.label",
                })}
              </label>
              <Select
                value={step.execution}
                onValueChange={(value) =>
                  onChange(stepKey, {
                    execution: value === "session" ? "session" : "subagent",
                    ...(value === "session"
                      ? {
                          backend: "inherit" as const,
                          acp: undefined,
                          model: { kind: "session" as const },
                        }
                      : {}),
                  })
                }
              >
                <SelectTrigger
                  id={`workflow-step-execution-${step.key}`}
                  data-testid={testId(
                    TID_WORKFLOW_EDITOR_STEP_EXECUTION,
                    step.key,
                  )}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="subagent">
                    {intl.formatMessage({
                      id: "workflows.editor.step.execution.subagent",
                    })}
                  </SelectItem>
                  <SelectItem value="session">
                    {intl.formatMessage({
                      id: "workflows.editor.step.execution.session",
                    })}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {session ? null : (
              <>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label
                    htmlFor={`workflow-step-backend-${step.key}`}
                    className="text-ui-sm font-medium text-foreground-subtle"
                  >
                    {intl.formatMessage({
                      id: "workflows.editor.step.acp.label",
                    })}
                  </label>
                  <Select
                    value={backendValue}
                    onValueChange={handleBackendChange}
                  >
                    <SelectTrigger
                      id={`workflow-step-backend-${step.key}`}
                      data-testid={testId(
                        TID_WORKFLOW_EDITOR_STEP_ACP,
                        step.key,
                      )}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={INHERIT_BACKEND_VALUE}>
                        {inheritLabel}
                      </SelectItem>
                      <SelectItem value={NATIVE_BACKEND_VALUE}>
                        {intl.formatMessage({
                          id: "workflows.editor.step.acp.native",
                        })}
                      </SelectItem>
                      {acpOptions.map((entry) => (
                        <SelectItem
                          key={entry.id}
                          value={entry.id}
                          disabled={"disabled" in entry && entry.disabled}
                        >
                          {entry.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-ui-sm font-medium text-foreground-subtle">
                    {intl.formatMessage({
                      id: "settings.subagents.form.model.label",
                    })}
                  </span>
                  {inherit ? (
                    <span className="flex h-9 items-center rounded-md border border-border bg-muted/30 px-3 text-ui-sm text-foreground-subtle">
                      {inheritLabel}
                    </span>
                  ) : native ? (
                    <>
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
                        normalizedValue={
                          isDefaultModel ? DEFAULT_MODEL_VALUE : face.value
                        }
                        onValueChange={handleModelChange}
                        showManageModelsAction={false}
                        triggerLabel={
                          isDefaultModel ? defaultModelLabel : face.triggerLabel
                        }
                        triggerTestId={testId(
                          TID_WORKFLOW_EDITOR_STEP_MODEL,
                          step.key,
                        )}
                        {...(!isDefaultModel && face.unavailable
                          ? {
                              triggerBadge: (
                                <span
                                  className={cn(
                                    MODEL_CONFIG_SELECT_BADGE_CLASS_NAME,
                                    "text-warning",
                                  )}
                                >
                                  {intl.formatMessage({
                                    id: "chat.toolCall.workflow.run.settings.model.unavailable",
                                  })}
                                </span>
                              ),
                            }
                          : {})}
                      />
                      {nativeThoughtOptions.length > 0 ? (
                        <label className="mt-1 flex flex-col gap-1.5">
                          <span className="text-ui-sm font-medium text-foreground-subtle">
                            {intl.formatMessage({
                              id: "workflows.editor.step.thought.label",
                            })}
                          </span>
                          <Select
                            value={
                              step.model.kind === "model"
                                ? (step.model.level ?? DEFAULT_THOUGHT_VALUE)
                                : DEFAULT_THOUGHT_VALUE
                            }
                            onValueChange={handleNativeThoughtChange}
                          >
                            <SelectTrigger
                              data-testid={testId(
                                TID_WORKFLOW_EDITOR_STEP_THOUGHT,
                                step.key,
                              )}
                            >
                              <SelectValue
                                placeholder={intl.formatMessage({
                                  id: "workflows.editor.step.thought.default",
                                })}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={DEFAULT_THOUGHT_VALUE}>
                                {intl.formatMessage({
                                  id: "workflows.editor.step.thought.default",
                                })}
                              </SelectItem>
                              {nativeThoughtOptions.map((option) => (
                                <SelectItem
                                  key={option.value}
                                  value={option.value}
                                >
                                  {option.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </label>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <Select
                        value={step.acp?.modelId ?? DEFAULT_ACP_MODEL_VALUE}
                        disabled={acpModels.loading}
                        onValueChange={handleAcpModelChange}
                      >
                        <SelectTrigger
                          data-testid={testId(
                            TID_WORKFLOW_EDITOR_STEP_ACP_MODEL,
                            step.key,
                          )}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={DEFAULT_ACP_MODEL_VALUE}>
                            {defaultAcpModelLabel}
                          </SelectItem>
                          {acpModelOptions.map((model) => (
                            <SelectItem
                              key={model.modelId}
                              value={model.modelId}
                            >
                              {model.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {acpThoughtOptions.length > 0 ? (
                        <label className="mt-1 flex flex-col gap-1.5">
                          <span className="text-ui-sm font-medium text-foreground-subtle">
                            {intl.formatMessage({
                              id: "workflows.editor.step.thought.label",
                            })}
                          </span>
                          <Select
                            value={acpThoughtValue ?? DEFAULT_THOUGHT_VALUE}
                            onValueChange={handleAcpThoughtChange}
                          >
                            <SelectTrigger
                              data-testid={testId(
                                TID_WORKFLOW_EDITOR_STEP_THOUGHT,
                                step.key,
                              )}
                            >
                              <SelectValue
                                placeholder={intl.formatMessage({
                                  id: "workflows.editor.step.thought.default",
                                })}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={DEFAULT_THOUGHT_VALUE}>
                                {intl.formatMessage({
                                  id: "workflows.editor.step.thought.default",
                                })}
                              </SelectItem>
                              {acpThoughtOptions.map((option) => (
                                <SelectItem
                                  key={option.value}
                                  value={option.value}
                                >
                                  {option.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </label>
                      ) : null}
                      {acpModels.loading ? (
                        <p className="text-ui-sm text-foreground-subtlest">
                          {intl.formatMessage({
                            id: "workflows.editor.step.acp.model.loading",
                          })}
                        </p>
                      ) : acpModels.error ? (
                        <div className="flex items-center gap-2 text-ui-sm text-destructive">
                          <span>
                            {intl.formatMessage({
                              id: "workflows.editor.step.acp.model.error",
                            })}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={acpModels.retry}
                          >
                            {intl.formatMessage({
                              id: "workflows.editor.step.acp.model.retry",
                            })}
                          </Button>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </>
            )}
          </div>

          {session ? (
            <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-ui-sm text-foreground-subtle">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {intl.formatMessage({
                id: "workflows.editor.step.execution.session.help",
              })}
            </p>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <span className="text-ui-sm font-medium text-foreground-subtle">
              {intl.formatMessage({ id: "workflows.editor.step.prompt" })}
            </span>
            <SettingsFormTextarea
              data-testid={testId(TID_WORKFLOW_EDITOR_STEP_PROMPT, step.key)}
              className="min-h-20"
              value={step.prompt}
              placeholder={intl.formatMessage({
                id: "workflows.editor.step.prompt.placeholder",
              })}
              aria-invalid={errors?.prompt !== undefined}
              onChange={(event) =>
                onChange(step.key, { prompt: event.target.value })
              }
            />
            <p className="text-ui-sm text-foreground-subtlest">
              {intl.formatMessage({
                id: "workflows.editor.step.prompt.prevResult",
              })}
            </p>
            {errors?.prompt === "required" ? (
              <p className="text-ui-sm text-destructive">
                {intl.formatMessage({
                  id: "workflows.editor.error.promptRequired",
                })}
              </p>
            ) : null}
          </div>

          <div className="rounded-lg border border-border bg-muted/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-ui-sm font-medium text-foreground-subtle">
                  {intl.formatMessage({ id: "workflows.editor.step.skills" })}
                </span>
                {step.skills.map((skill) => (
                  <span
                    key={skill}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-ui-sm text-foreground-subtle"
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
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid={testId(
                      TID_WORKFLOW_EDITOR_STEP_SKILLS,
                      step.key,
                    )}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {intl.formatMessage({ id: "workflows.editor.step.skills" })}
                    {skillCount > 0 ? (
                      <span className={MODEL_CONFIG_SELECT_BADGE_CLASS_NAME}>
                        {skillCount}
                      </span>
                    ) : null}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 p-2">
                  <div className="max-h-60 overflow-y-auto">
                    {skills.loading ? (
                      <p className="px-2 py-1.5 text-ui-sm text-foreground-subtlest">
                        {intl.formatMessage({
                          id: "workflows.editor.step.skills.loading",
                        })}
                      </p>
                    ) : skills.skills.length === 0 ? (
                      <p className="px-2 py-1.5 text-ui-sm text-foreground-subtlest">
                        {intl.formatMessage({
                          id: "workflows.editor.step.skills.empty",
                        })}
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
                            <span
                              className={cn(
                                "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border",
                                checked
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-input-border bg-input",
                              )}
                              aria-hidden="true"
                            >
                              {checked ? <Check className="size-3" /> : null}
                            </span>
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
            </div>
          </div>

          <div className="flex flex-col gap-1 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Checkbox
                id={`workflow-step-parallel-${step.key}`}
                checked={step.parallelWithPrevious}
                disabled={index === 0}
                onCheckedChange={(checked) =>
                  onChange(step.key, { parallelWithPrevious: checked === true })
                }
                data-testid={testId(
                  TID_WORKFLOW_EDITOR_STEP_PARALLEL,
                  step.key,
                )}
              />
              <label
                htmlFor={`workflow-step-parallel-${step.key}`}
                className="text-ui-sm text-foreground-subtle"
              >
                {intl.formatMessage({
                  id: "workflows.editor.step.parallel.label",
                })}
              </label>
              {errors?.parallel === "first" ? (
                <span className="text-ui-sm text-destructive">
                  {intl.formatMessage({
                    id: "workflows.editor.error.stepParallelFirst",
                  })}
                </span>
              ) : null}
            </div>
            <p className="text-ui-sm text-foreground-subtlest">
              {intl.formatMessage({
                id: "workflows.editor.step.parallel.help",
              })}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
