// 「工作流plus」的单个分组（全局或一个项目），只列声明式档
// （docs/declarative-workflows.md「独立菜单」）。加载 / 目录监听 / 启动 / 删除沿用原中枢
// 的既有 hook 与命令，但数据走 selectDeclarativeWorkflowState 投影，与原「工作流」中枢隔离。
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Eye, Pencil, Play, Trash2 } from "lucide-react";
import {
  TID_WORKFLOW_PLUS_CARD,
  TID_WORKFLOW_PLUS_CARD_DELETE,
  TID_WORKFLOW_PLUS_CARD_EDIT,
  TID_WORKFLOW_PLUS_CARD_PREVIEW,
  TID_WORKFLOW_PLUS_CARD_PREVIEW_DIALOG,
  TID_WORKFLOW_PLUS_CARD_RUN,
  TID_WORKFLOW_PLUS_CARD_STEPS,
  TID_WORKFLOW_PLUS_GROUP,
  resolveWorkspaceKey,
  type ZCodeSavedWorkflowEntry,
  type ZCodeSavedWorkflowRun,
  type ZCodeSavedWorkflowStepSummary,
} from "@zcode/shared";
import { testId } from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Spinner } from "@/components/ui/spinner.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type { AutomationWorkspaceOption } from "@/settings/automationWorkspaceOptions.js";
import {
  findProjectByCwd,
  GLOBAL_SAVED_WORKFLOW_TARGET,
} from "@/settings/saved-workflows/globalWorkflowGroupHelpers.js";
import { SavedWorkflowLaunchDialog } from "@/settings/saved-workflows/SavedWorkflowLaunchDialog.js";
import { activeRunByWorkflowName } from "@/settings/saved-workflows/savedWorkflowRunHistory.js";
import type {
  SavedWorkflowGroupState,
  SavedWorkflowsOpenRunParams,
} from "@/settings/saved-workflows/savedWorkflowContract.js";
import { useSavedWorkflowsDirectoryWatch } from "@/settings/saved-workflows/useSavedWorkflowsDirectoryWatch.js";
import { useSavedWorkflowLauncher } from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";
import { useSavedWorkflowProjectTargets } from "@/settings/saved-workflows/useSavedWorkflowProjectTargets.js";
import type { SavedWorkflowEditTarget } from "@/settings/saved-workflows/workflowPlusContract.js";
import { WorkflowPlusProgress } from "@/settings/saved-workflows/WorkflowPlusProgress.js";
import { editorStepBlocks } from "@/settings/saved-workflows/savedWorkflowEditorDraft.js";
import {
  selectDeclarativeWorkflowState,
  useSavedWorkflowStore,
} from "@/store/savedWorkflowStore.js";

/**
 * 预览弹窗里的步骤流程：块自上而下排列、以数字轨道连接（与编辑器同构）；并行组画虚线框、
 * 组内成员上下堆叠并以 `∥` 分隔——只有组内是上下关系，其余均为先后关系
 * （docs/declarative-workflows.md「独立菜单」）。数据取自 workflows/list 的轻量步骤摘要；
 * 缺席（老 CLI）不渲染，卡片不提供预览入口。运行态点亮需要 progress 的逐步骤状态
 * （journal 聚合扩展），尚未接入。
 */
function stepSummaryBadge(
  step: ZCodeSavedWorkflowStepSummary,
  intl: ReturnType<typeof useZCodeIntl>["intl"],
): string {
  if (step.execution === "session") {
    return intl.formatMessage({ id: "workflows.plus.steps.follow" });
  }
  if (step.backend === "acp") {
    const backendId = step.acp?.backendId ?? "";
    return step.acp?.modelId === undefined
      ? backendId
      : `${backendId}/${step.acp.modelId}`;
  }
  if (step.backend === "native" && step.model !== undefined) return step.model;
  return intl.formatMessage({ id: "workflows.plus.steps.inherit" });
}

function stepChainName(
  step: ZCodeSavedWorkflowStepSummary,
  inGroup: boolean,
  intl: ReturnType<typeof useZCodeIntl>["intl"],
): string {
  if (step.name !== undefined && step.name.trim().length > 0) return step.name;
  return intl.formatMessage({
    id: inGroup
      ? "workflows.editor.step.summary.parallelStep"
      : "workflows.editor.step.summary.unnamed",
  });
}

function StepChainRow({
  step,
  inGroup,
}: {
  step: ZCodeSavedWorkflowStepSummary;
  inGroup: boolean;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="min-w-0 text-ui-sm font-medium text-foreground">
        {stepChainName(step, inGroup, intl)}
      </span>
      <span className="min-w-0 break-words font-mono text-ui-sm text-foreground-subtlest">
        {stepSummaryBadge(step, intl)}
      </span>
    </div>
  );
}

function SavedWorkflowStepChain({
  steps,
}: {
  steps: readonly ZCodeSavedWorkflowStepSummary[] | undefined;
}) {
  const { intl } = useZCodeIntl();
  if (steps === undefined || steps.length === 0) return null;
  const blocks = editorStepBlocks(steps);
  return (
    <ol
      data-testid={TID_WORKFLOW_PLUS_CARD_STEPS}
      className="flex flex-col"
    >
      {blocks.map((block, blockIndex) => (
        <li
          key={blockIndex}
          className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3"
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
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-ui-sm tabular-nums",
                block.length > 1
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
            {block.length === 1 ? (
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <StepChainRow step={block[0]!} inGroup={false} />
              </div>
            ) : (
              <div className="flex flex-col gap-2 rounded-xl border border-dashed border-primary/40 bg-primary/5 p-2.5">
                <p className="px-1 text-ui-sm font-medium text-primary">
                  {intl.formatMessage({
                    id: "workflows.editor.step.parallel.badge",
                  })}
                </p>
                {block.map((step, stepIndex) => (
                  <Fragment key={stepIndex}>
                    {stepIndex > 0 ? (
                      <span
                        aria-hidden="true"
                        className="text-center text-ui-sm font-medium text-primary"
                      >
                        ∥
                      </span>
                    ) : null}
                    <StepChainRow step={step} inGroup={true} />
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

interface WorkflowPlusPreviewDialogProps {
  entry: ZCodeSavedWorkflowEntry | null;
  onOpenChange: (open: boolean) => void;
}

/** 卡片默认不内联步骤预览；「预览」按钮在这里展开纵向步骤流程，卡片保持名称 + 描述的高度。 */
function WorkflowPlusPreviewDialog({
  entry,
  onOpenChange,
}: WorkflowPlusPreviewDialogProps) {
  return (
    <Dialog open={entry !== null} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-3xl"
        data-testid={TID_WORKFLOW_PLUS_CARD_PREVIEW_DIALOG}
      >
        <DialogHeader>
          <DialogTitle className="truncate font-mono">
            {entry?.name}
          </DialogTitle>
          <DialogDescription>{entry?.description}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto pr-1">
          <SavedWorkflowStepChain steps={entry?.steps} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface WorkflowPlusGroupProps {
  scope: "project" | "global";
  /** 全局组传 null；项目组传所属项目（所有动作都带本项目 target）。 */
  project: AutomationWorkspaceOption | null;
  isCurrent: boolean;
  refreshSeq: number;
  onStateChange: (key: string, state: SavedWorkflowGroupState) => void;
  onOpenEdit: (target: SavedWorkflowEditTarget) => void;
  projects: readonly AutomationWorkspaceOption[];
  activeProjectKey: string | null;
  onOpenWorkflowRun?: (params: SavedWorkflowsOpenRunParams) => void;
}

/** 全局组没有项目坐标，给目标 hook 一个空壳（产出的 project target 不会被用到）。 */
const NO_PROJECT = { workspacePath: "", projectId: null } as const;

export function WorkflowPlusGroup({
  scope,
  project,
  isCurrent,
  refreshSeq,
  onStateChange,
  onOpenEdit,
  projects,
  activeProjectKey,
  onOpenWorkflowRun,
}: WorkflowPlusGroupProps) {
  const { intl } = useZCodeIntl();
  const requestConfirmation = useConfirmDialog();
  const resolution = useWorkspaceServicesResolution(
    project?.workspacePath ?? null,
    project?.remoteSessionId ?? null,
    project?.workspaceIdentity,
    project?.remoteTarget,
  );
  const { services, rpcReady } = resolution;
  const agentService = services.zcodeAgentService;
  const fileWatcherService = services.fileWatcherService;

  const workspaceKey = useMemo(
    () =>
      scope === "global"
        ? "global"
        : resolveWorkspaceKey({
            workspacePath: project?.workspacePath ?? "",
            ...(project?.workspaceIdentity
              ? { workspaceIdentity: project.workspaceIdentity }
              : {}),
          }),
    [project?.workspaceIdentity, project?.workspacePath, scope],
  );

  const { target: projectRpcTarget, launchTarget: projectLaunchTarget } =
    useSavedWorkflowProjectTargets(
      project ?? NO_PROJECT,
      resolution.remoteSessionId,
    );
  const target =
    scope === "global" ? GLOBAL_SAVED_WORKFLOW_TARGET : projectRpcTarget;

  const state = useSavedWorkflowStore((store) =>
    selectDeclarativeWorkflowState(store, target),
  );
  const load = useSavedWorkflowStore((store) => store.load);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [launchEntry, setLaunchEntry] =
    useState<ZCodeSavedWorkflowEntry | null>(null);
  const [previewEntry, setPreviewEntry] =
    useState<ZCodeSavedWorkflowEntry | null>(null);

  const refresh = useCallback(
    async (options: { bypassCache?: boolean } = {}) => {
      if (!rpcReady) return;
      await load(target, agentService, options);
    },
    [agentService, load, rpcReady, target],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const lastRefreshSeq = useRef(refreshSeq);
  useEffect(() => {
    if (lastRefreshSeq.current === refreshSeq) return;
    lastRefreshSeq.current = refreshSeq;
    void refresh({ bypassCache: true });
  }, [refresh, refreshSeq]);

  useSavedWorkflowsDirectoryWatch({
    fileWatcherService,
    workspacePath: project?.workspacePath,
    directory: scope === "global" ? state.dir : null,
    enabled: rpcReady,
    refresh,
  });

  const empty =
    state.loaded && state.entries.length === 0 && state.invalid.length === 0;
  const count = state.loaded ? state.entries.length : 0;
  useEffect(() => {
    onStateChange(workspaceKey, { loaded: state.loaded, empty, count });
  }, [count, empty, onStateChange, state.loaded, workspaceKey]);

  const launcher = useSavedWorkflowLauncher({ agentService });
  const activeRuns = useMemo(
    () => activeRunByWorkflowName(state.runs),
    [state.runs],
  );
  const hasLiveRuns = state.runs.some(
    (run) => run.status === "pending" || run.status === "running",
  );

  useEffect(() => {
    if (!hasLiveRuns) return;
    const timer = window.setInterval(() => void refresh(), 1_000);
    return () => window.clearInterval(timer);
  }, [hasLiveRuns, refresh]);

  const launchWorkflow = useCallback(
    async (
      entry: ZCodeSavedWorkflowEntry,
      target?: AutomationWorkspaceOption,
    ) => {
      const resolvedTarget =
        target ?? (scope === "project" ? projectLaunchTarget : undefined);
      if (!resolvedTarget?.workspacePath) return false;
      const result = await launcher.launch(
        {
          projectId: resolvedTarget.projectId,
          hostId: resolvedTarget.hostId,
          workspacePath: resolvedTarget.workspacePath,
          ...(resolvedTarget.workspaceIdentity
            ? { workspaceIdentity: resolvedTarget.workspaceIdentity }
            : {}),
          ...(resolvedTarget.remoteSessionId
            ? { remoteSessionId: resolvedTarget.remoteSessionId }
            : {}),
        },
        { name: entry.name, scope, args: {} },
      );
      if (!result.ok) {
        if (scope === "project") {
          toast(
            intl.formatMessage({
              id: `workflows.hub.launch.error.${result.error.reason}`,
            }),
          );
        }
        return false;
      }
      setLaunchEntry(null);
      await refresh({ bypassCache: true });
      return true;
    },
    [intl, launcher, projectLaunchTarget, refresh, scope],
  );

  const handleRun = useCallback(
    (entry: ZCodeSavedWorkflowEntry) => {
      if (scope === "global") {
        launcher.clearError();
        setLaunchEntry(entry);
        return;
      }
      void launchWorkflow(entry);
    },
    [launcher, launchWorkflow, scope],
  );

  const handleOpenProgress = useCallback(
    (run: ZCodeSavedWorkflowRun) => {
      if (!onOpenWorkflowRun || !run.parentSessionId || !run.toolCallId) return;
      const runProject =
        scope === "project" ? project : findProjectByCwd(projects, run.cwd);
      if (!runProject?.workspacePath) return;
      onOpenWorkflowRun({
        sessionId: run.parentSessionId,
        runId: run.runId,
        toolCallId: run.toolCallId,
        workflowName: run.name ?? "",
        workspacePath: runProject.workspacePath,
        ...(runProject.workspaceIdentity
          ? { workspaceIdentity: runProject.workspaceIdentity }
          : {}),
      });
    },
    [onOpenWorkflowRun, project, projects, scope],
  );

  const handleDelete = useCallback(
    async (entry: ZCodeSavedWorkflowEntry) => {
      const confirmed = await requestConfirmation({
        title: intl.formatMessage(
          { id: "workflows.hub.delete.title" },
          { name: entry.name },
        ),
        description: intl.formatMessage(
          { id: "workflows.hub.delete.description" },
          { path: entry.path },
        ),
        confirmLabel: intl.formatMessage({
          id: "workflows.hub.delete.confirm",
        }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      setBusyName(entry.name);
      try {
        const result = await agentService.deleteSavedWorkflow({
          ...target,
          name: entry.name,
        });
        if (!result.ok) {
          toast(
            intl.formatMessage(
              { id: "workflows.hub.deleteFailed" },
              {
                reason: intl.formatMessage({
                  id: `workflows.hub.reason.${result.reason}`,
                }),
              },
            ),
          );
          return;
        }
        toast(
          intl.formatMessage(
            { id: "workflows.hub.deleted" },
            { name: entry.name },
          ),
        );
        await refresh({ bypassCache: true });
      } catch (error) {
        logger.warn("[WorkflowPlus] 删除声明式工作流失败", {
          name: entry.name,
          error: error instanceof Error ? error.message : String(error),
        });
        toast(
          intl.formatMessage(
            { id: "workflows.hub.deleteFailed" },
            { reason: error instanceof Error ? error.message : String(error) },
          ),
        );
      } finally {
        setBusyName(null);
      }
    },
    [agentService, intl, refresh, requestConfirmation, target],
  );

  const handleEdit = useCallback(
    (entry: ZCodeSavedWorkflowEntry) => {
      onOpenEdit(
        scope === "global"
          ? { scope: "global", name: entry.name }
          : { scope: "project", workspaceKey, name: entry.name },
      );
    },
    [onOpenEdit, scope, workspaceKey],
  );

  // 未就绪 / 空组不渲染（全局组空也隐藏，由页级空态兜底）；加载态由页级 spinner 覆盖。
  if (!state.loaded || state.entries.length === 0) return null;

  const groupLabel =
    scope === "global"
      ? intl.formatMessage({ id: "workflows.plus.globalGroup" })
      : (project?.label ?? workspaceKey);
  const launchDialog =
    scope === "global" ? (
      <SavedWorkflowLaunchDialog
        entry={launchEntry}
        scope="global"
        projectLabel={intl.formatMessage({ id: "workflows.hub.global.title" })}
        targets={projects}
        defaultTargetKey={activeProjectKey}
        pending={launcher.pending}
        error={launcher.error}
        onOpenChange={(open) => {
          if (!open) setLaunchEntry(null);
        }}
        onSubmit={(entry, _args, target) => void launchWorkflow(entry, target)}
      />
    ) : null;

  return (
    <>
      {launchDialog}
      <WorkflowPlusPreviewDialog
        entry={previewEntry}
        onOpenChange={(open) => {
          if (!open) setPreviewEntry(null);
        }}
      />
      <section
        data-testid={testId(TID_WORKFLOW_PLUS_GROUP, workspaceKey)}
        className="flex flex-col gap-3"
      >
        <div className="flex items-center gap-2">
          <h3 className="text-ui-base font-medium leading-5 text-foreground-subtle">
            {groupLabel}
          </h3>
          {isCurrent ? (
            <span className="rounded-sm border border-border px-1.5 py-0.5 text-ui-sm leading-none text-foreground-subtlest">
              {intl.formatMessage({ id: "workflows.plus.current" })}
            </span>
          ) : null}
          <span className="font-normal text-foreground-subtlest">{count}</span>
        </div>
        <div className="flex flex-col gap-2">
          {state.entries.map((entry) => {
            const run = activeRuns.get(entry.name);
            const runProject =
              run === undefined
                ? null
                : scope === "project"
                  ? project
                  : findProjectByCwd(projects, run.cwd);
            const canOpenProgress = Boolean(
              onOpenWorkflowRun &&
              run?.parentSessionId &&
              run.toolCallId &&
              runProject?.workspacePath,
            );
            return (
              <div
                key={entry.name}
                data-testid={testId(TID_WORKFLOW_PLUS_CARD, entry.name)}
                className="flex flex-col items-stretch justify-between gap-3 rounded-xl border border-card-border bg-background px-4 py-3 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="truncate font-mono text-ui-base text-foreground">
                    {entry.name}
                  </span>
                  <span className="truncate text-ui-sm text-foreground-subtlest">
                    {entry.description}
                  </span>
                  {run ? (
                    <WorkflowPlusProgress
                      entryName={entry.name}
                      run={run}
                      canOpen={canOpenProgress}
                      onOpen={() => handleOpenProgress(run)}
                    />
                  ) : null}
                </div>
                <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1 self-end sm:self-auto">
                  {entry.steps !== undefined && entry.steps.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid={testId(
                        TID_WORKFLOW_PLUS_CARD_PREVIEW,
                        entry.name,
                      )}
                      onClick={() => setPreviewEntry(entry)}
                    >
                      <Eye className="size-3.5" aria-hidden="true" />
                      {intl.formatMessage({ id: "workflows.hub.card.preview" })}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid={testId(
                      TID_WORKFLOW_PLUS_CARD_EDIT,
                      entry.name,
                    )}
                    onClick={() => handleEdit(entry)}
                  >
                    <Pencil className="size-3.5" aria-hidden="true" />
                    {intl.formatMessage({ id: "workflows.hub.card.edit" })}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid={testId(TID_WORKFLOW_PLUS_CARD_RUN, entry.name)}
                    disabled={launcher.pending}
                    onClick={() => handleRun(entry)}
                  >
                    <Play className="size-3.5" aria-hidden="true" />
                    {intl.formatMessage({ id: "workflows.hub.card.run" })}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={cn("text-destructive hover:text-destructive")}
                    data-testid={testId(
                      TID_WORKFLOW_PLUS_CARD_DELETE,
                      entry.name,
                    )}
                    disabled={busyName === entry.name}
                    onClick={() => void handleDelete(entry)}
                  >
                    {busyName === entry.name ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    {intl.formatMessage({ id: "workflows.hub.card.delete" })}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
