// 声明式工作流编辑器（docs/declarative-workflows.md「GUI」）：垂直流程编排。
// 全步骤纵向一屏：轨道点按块编号（连续 parallelWithPrevious 段聚合并行组，组内共享编号、
// 上下并列），每步默认折叠为单行摘要、点击展开编辑；右侧可开只读 YAML 预览（随表单同步）。
// 新建时作用域 / 所属项目可切换；编辑已有档时两者固定（改名 / 搬档不是编辑，走既有动作）。
// 保存 = workflows/put：先不带 overwrite，target_exists 时把冲突落点摆给用户——同名脚本档
// 不可覆盖（跨格式遮蔽），同名声明式档经确认后才带 overwrite 重试。

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Braces, Plus } from "lucide-react";
import {
  TID_WORKFLOW_EDITOR,
  TID_WORKFLOW_EDITOR_ADD_STEP,
  TID_WORKFLOW_EDITOR_DESCRIPTION,
  TID_WORKFLOW_EDITOR_ERROR,
  TID_WORKFLOW_EDITOR_NAME,
  TID_WORKFLOW_EDITOR_PROJECT,
  TID_WORKFLOW_EDITOR_SAVE,
  TID_WORKFLOW_EDITOR_SCOPE,
  TID_WORKFLOW_EDITOR_YAML,
  resolveWorkspaceKey,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Spinner } from "@/components/ui/spinner.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useServices } from "@/hooks/useServices.js";
import { useSkills } from "@/hooks/useSkills.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsBreadcrumbReporter } from "@/settings/SettingsHeaderBreadcrumb.js";
import { SETTINGS_FRAME_CONTENT_CLASSNAME } from "@/settings/SettingsPageParts.js";
import type { AutomationWorkspaceOption } from "@/settings/automationWorkspaceOptions.js";
import { useWorkflowSettingsModelChoices } from "@/components/workflow-timeline/useWorkflowSettingsModelChoices.js";
import { GLOBAL_SAVED_WORKFLOW_TARGET } from "@/settings/saved-workflows/globalWorkflowGroupHelpers.js";
import { SavedWorkflowEditorStepCard } from "@/settings/saved-workflows/SavedWorkflowEditorStepCard.js";
import {
  createEditorDraft,
  createEditorStep,
  editorDraftFromDefinition,
  editorDraftToDefinition,
  editorStepBlocks,
  moveEditorStep,
  serializeDeclarativeYaml,
  validateEditorDraft,
  type SavedWorkflowEditorDraft,
  type SavedWorkflowEditorErrors,
  type SavedWorkflowEditorStep,
} from "@/settings/saved-workflows/savedWorkflowEditorDraft.js";
import type { SavedWorkflowEditTarget } from "@/settings/saved-workflows/workflowPlusContract.js";
import { useSavedWorkflowProjectTargets } from "@/settings/saved-workflows/useSavedWorkflowProjectTargets.js";
import { useWorkflowAcpChoices } from "@/settings/saved-workflows/useWorkflowAcpChoices.js";

interface SavedWorkflowEditorProps {
  projects: readonly AutomationWorkspaceOption[];
  activeProjectKey: string | null;
  target: SavedWorkflowEditTarget;
  onBack: () => void;
  /** 保存成功：页刷新两组并回列表。 */
  onSaved: () => void;
}

type EditorLoad =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "failed"; reason: string };

interface EditorSaveError {
  reason: string;
  detail?: string;
}

/** 全局档时项目坐标缺席，给目标 hook 一个空壳（产出的 target 不会被用到）。 */
const NO_PROJECT = { workspacePath: "", projectId: null } as const;

function optionKey(option: AutomationWorkspaceOption): string {
  return resolveWorkspaceKey({
    workspacePath: option.workspacePath,
    ...(option.workspaceIdentity
      ? { workspaceIdentity: option.workspaceIdentity }
      : {}),
  });
}

export function SavedWorkflowEditor({
  projects,
  activeProjectKey,
  target,
  onBack,
  onSaved,
}: SavedWorkflowEditorProps) {
  const { intl } = useZCodeIntl();
  const requestConfirmation = useConfirmDialog();
  const editing = target.name !== undefined;

  const [scope, setScope] = useState<"project" | "global">(target.scope);
  const [projectKey, setProjectKey] = useState<string | null>(() => {
    if (target.scope === "project") return target.workspaceKey;
    const active = projects.find(
      (project) => optionKey(project) === activeProjectKey,
    );
    const first = active ?? projects[0];
    return first ? optionKey(first) : null;
  });
  const [draft, setDraft] = useState<SavedWorkflowEditorDraft | null>(() =>
    editing ? null : createEditorDraft(),
  );
  const [loadState, setLoadState] = useState<EditorLoad>(() =>
    editing ? { status: "loading" } : { status: "ready" },
  );
  const [errors, setErrors] = useState<SavedWorkflowEditorErrors | undefined>(
    undefined,
  );
  const [saveError, setSaveError] = useState<EditorSaveError | null>(null);
  const [saving, setSaving] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>(
    {},
  );
  const [yamlOpen, setYamlOpen] = useState(false);

  // 新建档默认展开第一步，让首屏同时呈现「摘要 + 一张已展开的表单」；编辑已有档保持全折叠。
  useEffect(() => {
    if (editing || !draft || draft.steps.length === 0) return;
    setExpandedSteps((current) => {
      if (Object.keys(current).length > 0) return current;
      const firstKey = draft.steps[0]?.key;
      return firstKey === undefined ? current : { [firstKey]: true };
    });
  }, [draft, editing]);

  const selectedProject =
    scope === "project"
      ? projects.find((project) => optionKey(project) === projectKey)
      : undefined;
  // 全局档的清单取自「修订 / 创建」同一个落点规则：活动本地项目，否则第一个本地项目。
  const localProjects = useMemo(
    () => projects.filter((project) => !project.workspaceIdentity),
    [projects],
  );
  const catalogProject =
    scope === "project"
      ? selectedProject
      : (localProjects.find(
          (project) => optionKey(project) === activeProjectKey,
        ) ?? localProjects[0]);

  const resolution = useWorkspaceServicesResolution(
    selectedProject?.workspacePath ?? null,
    selectedProject?.remoteSessionId ?? null,
    selectedProject?.workspaceIdentity,
    selectedProject?.remoteTarget,
  );
  const baseServices = useServices();
  const saveService =
    scope === "project"
      ? resolution.services.zcodeAgentService
      : baseServices.zcodeAgentService;
  const acpChoices = useWorkflowAcpChoices(saveService);
  const { target: projectRpcTarget } = useSavedWorkflowProjectTargets(
    selectedProject ?? NO_PROJECT,
    resolution.remoteSessionId,
  );
  const saveTarget = useMemo(
    () =>
      scope === "project" ? projectRpcTarget : GLOBAL_SAVED_WORKFLOW_TARGET,
    [projectRpcTarget, scope],
  );

  const skills = useSkills({
    workspacePath: catalogProject?.workspacePath ?? "",
    ...(catalogProject?.workspaceIdentity
      ? { workspaceIdentity: catalogProject.workspaceIdentity }
      : {}),
    sessionId: null,
    enabled: catalogProject !== undefined,
    ...(catalogProject?.remoteSessionId
      ? { preferredRemoteSessionId: catalogProject.remoteSessionId }
      : {}),
  });
  const choices = useWorkflowSettingsModelChoices({
    workspacePath: catalogProject?.workspacePath ?? "",
    ...(catalogProject?.workspaceIdentity
      ? { workspaceIdentity: catalogProject.workspaceIdentity }
      : {}),
    ...(catalogProject?.remoteSessionId
      ? { remoteSessionId: catalogProject.remoteSessionId }
      : {}),
  });

  const name = target.name;
  const rpcReady = resolution.rpcReady;
  useEffect(() => {
    if (name === undefined) return;
    // 项目档要等连接就绪再读：远程项目的 services 在 attachment 建好前还是本机兜底，
    // 提前读会落到错误的机器上（与项目组列表加载同一条门）。
    if (scope === "project" && !rpcReady) return;
    let cancelled = false;
    setLoadState({ status: "loading" });
    saveService
      .getSavedWorkflow({ ...saveTarget, name })
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setLoadState({ status: "failed", reason: result.reason });
          return;
        }
        if ("script" in result) {
          setLoadState({ status: "failed", reason: "not_declarative" });
          return;
        }
        setDraft(editorDraftFromDefinition(name, result.definition));
        setLoadState({ status: "ready" });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[SavedWorkflows] 读取声明式工作流失败", {
          name,
          error: message,
        });
        setLoadState({ status: "failed", reason: message });
      });
    return () => {
      cancelled = true;
    };
  }, [name, rpcReady, saveService, saveTarget, scope]);

  const updateMeta = useCallback(
    (
      patch: Partial<
        Pick<SavedWorkflowEditorDraft, "name" | "description" | "whenToUse">
      >,
    ) => {
      setDraft((current) => (current ? { ...current, ...patch } : current));
      setErrors(undefined);
    },
    [],
  );
  const updateStep = useCallback(
    (key: string, patch: Partial<Omit<SavedWorkflowEditorStep, "key">>) => {
      setDraft((current) =>
        current
          ? {
              ...current,
              steps: current.steps.map((step) =>
                step.key === key ? { ...step, ...patch } : step,
              ),
            }
          : current,
      );
      setErrors(undefined);
    },
    [],
  );
  const moveStep = useCallback((key: string, delta: -1 | 1) => {
    setDraft((current) =>
      current
        ? { ...current, steps: moveEditorStep(current.steps, key, delta) }
        : current,
    );
  }, []);
  const removeStep = useCallback((key: string) => {
    setDraft((current) => {
      if (!current) return current;
      const steps = current.steps.filter((step) => step.key !== key);
      const first = steps[0];
      if (first?.parallelWithPrevious)
        steps[0] = { ...first, parallelWithPrevious: false };
      return { ...current, steps };
    });
    setExpandedSteps((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    setErrors(undefined);
  }, []);
  const addStep = useCallback(() => {
    const step = createEditorStep();
    setDraft((current) =>
      current ? { ...current, steps: [...current.steps, step] } : current,
    );
    setExpandedSteps((current) => ({ ...current, [step.key]: true }));
    setErrors(undefined);
  }, []);
  const toggleStepExpanded = useCallback((key: string) => {
    setExpandedSteps((current) => ({ ...current, [key]: !current[key] }));
  }, []);

  const handleScopeChange = useCallback(
    (value: string) => {
      const next = value === "global" ? "global" : "project";
      setScope(next);
      setSaveError(null);
      if (next === "project") {
        setProjectKey((current) => {
          if (
            current &&
            projects.some((project) => optionKey(project) === current)
          )
            return current;
          const active = projects.find(
            (project) => optionKey(project) === activeProjectKey,
          );
          const first = active ?? projects[0];
          return first ? optionKey(first) : null;
        });
      }
    },
    [activeProjectKey, projects],
  );

  const save = useCallback(async () => {
    if (!draft || saving) return;
    const validation = validateEditorDraft(draft);
    setErrors(validation);
    if (validation) return;
    const workflowName = draft.name.trim();
    const definition = editorDraftToDefinition(draft);
    setSaving(true);
    setSaveError(null);
    try {
      let result = await saveService.putSavedWorkflow({
        ...saveTarget,
        name: workflowName,
        definition,
      });
      if (!result.ok && result.reason === "target_exists") {
        const path = result.path ?? "";
        // 跨格式遮蔽：同名脚本档不允许被声明式覆盖，overwrite 也救不了（agent 侧同一条守卫）。
        if (path.endsWith(".dwf.ts")) {
          setSaveError({ reason: "script_conflict", detail: path });
          return;
        }
        const confirmed = await requestConfirmation({
          title: intl.formatMessage({ id: "workflows.editor.overwrite.title" }),
          description: intl.formatMessage(
            { id: "workflows.editor.overwrite.description" },
            { path },
          ),
          confirmLabel: intl.formatMessage({
            id: "workflows.editor.overwrite.confirm",
          }),
        });
        if (!confirmed) return;
        result = await saveService.putSavedWorkflow({
          ...saveTarget,
          name: workflowName,
          definition,
          overwrite: true,
        });
      }
      if (!result.ok) {
        setSaveError({
          reason: result.reason,
          ...(result.detail === undefined ? {} : { detail: result.detail }),
        });
        return;
      }
      toast(
        intl.formatMessage(
          { id: "workflows.editor.saved" },
          { name: workflowName },
        ),
      );
      onSaved();
    } catch (error) {
      setSaveError({
        reason: "generic",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  }, [
    draft,
    intl,
    onSaved,
    requestConfirmation,
    saveService,
    saveTarget,
    saving,
  ]);

  const title = intl.formatMessage({
    id: editing ? "workflows.editor.title.edit" : "workflows.editor.title.new",
  });
  const saveDisabled =
    saving ||
    loadState.status !== "ready" ||
    (scope === "project" && !resolution.rpcReady);

  const blocks = useMemo(
    () => (draft ? editorStepBlocks(draft.steps) : []),
    [draft],
  );
  const yamlText = useMemo(
    () =>
      draft ? serializeDeclarativeYaml(editorDraftToDefinition(draft)) : "",
    [draft],
  );
  const yamlFileName = `${draft?.name.trim() || "workflow"}.workflow.yaml`;

  const renderStepCard = (step: SavedWorkflowEditorStep, inGroup: boolean) => {
    if (!draft) return null;
    const index = draft.steps.findIndex(
      (candidate) => candidate.key === step.key,
    );
    return (
      <SavedWorkflowEditorStepCard
        key={step.key}
        step={step}
        index={index}
        total={draft.steps.length}
        errors={errors?.stepErrors[step.key]}
        inGroup={inGroup}
        expanded={expandedSteps[step.key] === true}
        onToggle={() => toggleStepExpanded(step.key)}
        choices={choices}
        acpChoices={acpChoices}
        acpService={saveService}
        workspacePath={catalogProject?.workspacePath ?? ""}
        {...(catalogProject?.workspaceIdentity
          ? { workspaceIdentity: catalogProject.workspaceIdentity }
          : {})}
        skills={skills}
        onChange={updateStep}
        onMove={moveStep}
        onRemove={removeStep}
      />
    );
  };

  return (
    <div
      data-testid={TID_WORKFLOW_EDITOR}
      className={cn(
        SETTINGS_FRAME_CONTENT_CLASSNAME,
        "flex max-w-7xl flex-col gap-5",
      )}
    >
      <SettingsBreadcrumbReporter
        items={[{ label: title }]}
        onSectionSelect={onBack}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="text-ui-lg font-medium leading-6 text-foreground">
            {title}
          </h1>
          {editing ? (
            <span className="min-w-0 truncate font-mono text-ui-base text-foreground-subtle">
              {target.name}
            </span>
          ) : null}
          <span className="text-ui-sm text-foreground-subtlest">
            {intl.formatMessage({ id: "workflows.editor.intro" })}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-icon="inline-start"
            aria-pressed={yamlOpen}
            onClick={() => setYamlOpen((open) => !open)}
          >
            <Braces className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "workflows.editor.yaml.toggle" })}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={onBack}
          >
            {intl.formatMessage({ id: "workflows.hub.launch.cancel" })}
          </Button>
          <Button
            type="button"
            size="sm"
            data-icon="inline-start"
            data-testid={TID_WORKFLOW_EDITOR_SAVE}
            disabled={saveDisabled}
            onClick={() => void save()}
          >
            {saving ? <Spinner className="size-4" /> : null}
            {intl.formatMessage({ id: "workflows.editor.save" })}
          </Button>
        </div>
      </div>

      {loadState.status === "loading" ? (
        <div className="flex h-40 items-center justify-center">
          <Spinner className="size-5" />
        </div>
      ) : loadState.status === "failed" ? (
        <p className="text-ui-base text-destructive">
          {loadState.reason === "not_found"
            ? intl.formatMessage({ id: "workflows.hub.detail.notFound" })
            : loadState.reason === "not_declarative"
              ? intl.formatMessage({
                  id: "workflows.editor.error.notDeclarative",
                })
              : intl.formatMessage(
                  { id: "workflows.hub.detail.loadError" },
                  { reason: loadState.reason },
                )}
        </p>
      ) : draft ? (
        <>
          <section className="rounded-xl border border-border bg-surface p-3 sm:p-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex min-w-40 flex-1 flex-col gap-1.5">
                <label
                  htmlFor="workflow-editor-name"
                  className="text-ui-sm font-medium text-foreground"
                >
                  {intl.formatMessage({ id: "workflows.editor.name" })}
                </label>
                <Input
                  id="workflow-editor-name"
                  data-testid={TID_WORKFLOW_EDITOR_NAME}
                  className="font-mono"
                  value={draft.name}
                  disabled={editing}
                  aria-invalid={errors?.name !== undefined}
                  onChange={(event) => updateMeta({ name: event.target.value })}
                />
                {errors?.name === "required" ? (
                  <p className="text-ui-sm text-destructive">
                    {intl.formatMessage({
                      id: "workflows.editor.error.nameRequired",
                    })}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-48 flex-[1.4] flex-col gap-1.5">
                <label
                  htmlFor="workflow-editor-description"
                  className="text-ui-sm font-medium text-foreground"
                >
                  {intl.formatMessage({
                    id: "workflows.hub.detail.description",
                  })}
                </label>
                <Input
                  id="workflow-editor-description"
                  data-testid={TID_WORKFLOW_EDITOR_DESCRIPTION}
                  value={draft.description}
                  aria-invalid={errors?.description !== undefined}
                  onChange={(event) =>
                    updateMeta({ description: event.target.value })
                  }
                />
                {errors?.description === "required" ? (
                  <p className="text-ui-sm text-destructive">
                    {intl.formatMessage({
                      id: "workflows.hub.detail.meta.descriptionRequired",
                    })}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-48 flex-[1.4] flex-col gap-1.5">
                <label
                  htmlFor="workflow-editor-when-to-use"
                  className="text-ui-sm font-medium text-foreground"
                >
                  {intl.formatMessage({ id: "workflows.hub.detail.whenToUse" })}
                </label>
                <Input
                  id="workflow-editor-when-to-use"
                  value={draft.whenToUse}
                  onChange={(event) =>
                    updateMeta({ whenToUse: event.target.value })
                  }
                />
              </div>

              <div className="flex min-w-36 flex-col gap-1.5">
                <span className="text-ui-sm font-medium text-foreground">
                  {intl.formatMessage({ id: "workflows.editor.scope" })}
                </span>
                {editing ? (
                  <span className="flex h-9 items-center rounded-md border border-border px-3 text-ui-sm text-foreground-subtlest">
                    {intl.formatMessage({
                      id:
                        scope === "global"
                          ? "workflows.hub.launch.scope.global"
                          : "workflows.hub.launch.scope.project",
                    })}
                  </span>
                ) : (
                  <Select value={scope} onValueChange={handleScopeChange}>
                    <SelectTrigger data-testid={TID_WORKFLOW_EDITOR_SCOPE}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="project">
                        {intl.formatMessage({
                          id: "workflows.hub.launch.scope.project",
                        })}
                      </SelectItem>
                      <SelectItem value="global">
                        {intl.formatMessage({
                          id: "workflows.hub.launch.scope.global",
                        })}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>

              {scope === "project" ? (
                <div className="flex min-w-36 flex-col gap-1.5">
                  <span className="text-ui-sm font-medium text-foreground">
                    {intl.formatMessage({ id: "workflows.editor.project" })}
                  </span>
                  {editing || projects.length <= 1 ? (
                    <span className="flex h-9 items-center truncate rounded-md border border-border px-3 text-ui-sm text-foreground-subtlest">
                      {selectedProject?.label ?? projectKey ?? ""}
                    </span>
                  ) : (
                    <Select
                      value={projectKey ?? undefined}
                      onValueChange={(value) => {
                        setProjectKey(value);
                        setSaveError(null);
                      }}
                    >
                      <SelectTrigger data-testid={TID_WORKFLOW_EDITOR_PROJECT}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {projects.map((project) => (
                          <SelectItem
                            key={optionKey(project)}
                            value={optionKey(project)}
                          >
                            {project.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              ) : null}
            </div>
          </section>

          <div
            className={cn(
              "grid items-start gap-4",
              yamlOpen && "xl:grid-cols-[minmax(0,1fr)_24rem]",
            )}
          >
            <section className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 className="text-ui-base font-medium text-foreground-subtle">
                  {intl.formatMessage({ id: "workflows.editor.section.steps" })}
                  <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-ui-sm text-foreground-subtlest">
                    {draft.steps.length}
                  </span>
                </h2>
                <p className="text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({
                    id: "workflows.hub.detail.steps.note",
                  })}
                </p>
              </div>

              <ol className="flex flex-col gap-2">
                {blocks.map((block, blockIndex) => {
                  const firstStep = block[0];
                  const acpBlock = block.some(
                    (step) =>
                      step.execution !== "session" && step.backend === "acp",
                  );
                  return (
                    <li
                      key={firstStep?.key ?? blockIndex}
                      className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2.5"
                    >
                      <div className="flex flex-col items-center">
                        <span
                          className={cn(
                            "w-px flex-1",
                            blockIndex === 0 ? "bg-transparent" : "bg-border",
                          )}
                        />
                        <span
                          className={cn(
                            "flex size-6 shrink-0 items-center justify-center rounded-full border bg-surface text-ui-sm tabular-nums",
                            acpBlock
                              ? "border-primary/50 text-primary"
                              : "border-border text-foreground-subtle",
                          )}
                        >
                          {blockIndex + 1}
                        </span>
                        <span
                          className={cn(
                            "w-px flex-1",
                            blockIndex === blocks.length - 1
                              ? "bg-transparent"
                              : "bg-border",
                          )}
                        />
                      </div>
                      <div className="min-w-0 py-1">
                        {firstStep === undefined ? null : block.length === 1 ? (
                          renderStepCard(firstStep, false)
                        ) : (
                          <div className="flex flex-col gap-2 rounded-xl border border-dashed border-primary/40 bg-primary/5 p-2.5">
                            <p className="px-1 text-ui-sm font-medium text-primary">
                              {intl.formatMessage({
                                id: "workflows.editor.block.parallel.title",
                              })}
                            </p>
                            {block.map((step, stepIndex) => (
                              <Fragment key={step.key}>
                                {stepIndex > 0 ? (
                                  <span
                                    aria-hidden="true"
                                    className="text-center text-ui-sm font-medium text-primary"
                                  >
                                    ∥
                                  </span>
                                ) : null}
                                {renderStepCard(step, true)}
                              </Fragment>
                            ))}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>

              <Button
                type="button"
                variant="outline"
                size="sm"
                data-icon="inline-start"
                data-testid={TID_WORKFLOW_EDITOR_ADD_STEP}
                className="border-dashed"
                onClick={addStep}
              >
                <Plus className="size-4" aria-hidden="true" />
                {intl.formatMessage({ id: "workflows.editor.step.add" })}
              </Button>
            </section>

            {yamlOpen ? (
              <aside
                data-testid={TID_WORKFLOW_EDITOR_YAML}
                className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface xl:sticky xl:top-4"
              >
                <div className="flex items-center gap-2 border-b border-border px-3 py-2 font-mono text-ui-sm text-foreground-subtle">
                  <span className="min-w-0 truncate">{yamlFileName}</span>
                  <span className="ml-auto shrink-0 text-foreground-subtlest">
                    {intl.formatMessage({
                      id: "workflows.editor.yaml.readonly",
                    })}
                  </span>
                </div>
                <pre className="max-h-[28rem] overflow-auto whitespace-pre p-3 font-mono text-ui-sm leading-relaxed text-foreground-subtle">
                  {yamlText}
                </pre>
              </aside>
            ) : null}
          </div>

          {saveError ? (
            <div
              data-testid={TID_WORKFLOW_EDITOR_ERROR}
              className="flex flex-col gap-1.5 rounded-lg border border-destructive/40 px-3 py-2.5"
            >
              <p className="text-ui-sm font-medium text-destructive">
                {saveError.reason === "script_conflict"
                  ? intl.formatMessage(
                      { id: "workflows.editor.conflict.script" },
                      { path: saveError.detail ?? "" },
                    )
                  : saveError.reason === "generic"
                    ? (saveError.detail ?? "")
                    : intl.formatMessage({
                        id: `workflows.hub.reason.${saveError.reason}`,
                      })}
              </p>
              {saveError.reason !== "script_conflict" && saveError.detail ? (
                <pre className="max-h-40 min-w-0 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-sm text-foreground-subtle">
                  {saveError.detail}
                </pre>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
