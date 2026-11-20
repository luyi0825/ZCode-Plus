// 「工作流plus」的单个分组（全局或一个项目），只列声明式档
// （docs/declarative-workflows.md「独立菜单」）。加载 / 目录监听 / 启动 / 删除沿用原中枢
// 的既有 hook 与命令，但数据走 selectDeclarativeWorkflowState 投影，与原「工作流」中枢隔离。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pencil, Play, Trash2 } from "lucide-react";
import {
  TID_WORKFLOW_PLUS_CARD,
  TID_WORKFLOW_PLUS_CARD_DELETE,
  TID_WORKFLOW_PLUS_CARD_EDIT,
  TID_WORKFLOW_PLUS_CARD_RUN,
  TID_WORKFLOW_PLUS_GROUP,
  resolveWorkspaceKey,
  type ZCodeSavedWorkflowEntry,
} from "@zcode/shared";
import { testId } from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type { AutomationWorkspaceOption } from "@/settings/automationWorkspaceOptions.js";
import { GLOBAL_SAVED_WORKFLOW_TARGET } from "@/settings/saved-workflows/globalWorkflowGroupHelpers.js";
import type { SavedWorkflowGroupState } from "@/settings/saved-workflows/savedWorkflowContract.js";
import { useSavedWorkflowsDirectoryWatch } from "@/settings/saved-workflows/useSavedWorkflowsDirectoryWatch.js";
import {
  useSavedWorkflowLauncher,
  type SavedWorkflowLaunchTarget,
} from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";
import { useSavedWorkflowProjectTargets } from "@/settings/saved-workflows/useSavedWorkflowProjectTargets.js";
import type { SavedWorkflowEditTarget } from "@/settings/saved-workflows/workflowPlusContract.js";
import { selectDeclarativeWorkflowState, useSavedWorkflowStore } from "@/store/savedWorkflowStore.js";

interface WorkflowPlusGroupProps {
  scope: "project" | "global";
  /** 全局组传 null；项目组传所属项目（所有动作都带本项目 target）。 */
  project: AutomationWorkspaceOption | null;
  isCurrent: boolean;
  refreshSeq: number;
  onStateChange: (key: string, state: SavedWorkflowGroupState) => void;
  onOpenEdit: (target: SavedWorkflowEditTarget) => void;
  onNavigateToLaunchedRun?: (target: SavedWorkflowLaunchTarget, sessionId: string) => void;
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
  onNavigateToLaunchedRun,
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
            ...(project?.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
          }),
    [project?.workspaceIdentity, project?.workspacePath, scope],
  );

  const { target: projectRpcTarget, launchTarget } = useSavedWorkflowProjectTargets(
    project ?? NO_PROJECT,
    resolution.remoteSessionId,
  );
  const target = scope === "global" ? GLOBAL_SAVED_WORKFLOW_TARGET : projectRpcTarget;

  const state = useSavedWorkflowStore((store) => selectDeclarativeWorkflowState(store, target));
  const load = useSavedWorkflowStore((store) => store.load);
  const [busyName, setBusyName] = useState<string | null>(null);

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

  const empty = state.loaded && state.entries.length === 0 && state.invalid.length === 0;
  const count = state.loaded ? state.entries.length : 0;
  useEffect(() => {
    onStateChange(workspaceKey, { loaded: state.loaded, empty, count });
  }, [count, empty, onStateChange, state.loaded, workspaceKey]);

  const launcher = useSavedWorkflowLauncher({ agentService, onNavigate: onNavigateToLaunchedRun });

  // 声明式档没有 args：跳过实参窗直接启动；失败以 toast 提示。
  const handleRun = useCallback(
    (entry: ZCodeSavedWorkflowEntry) => {
      void launcher.launch(launchTarget, { name: entry.name, scope, args: {} }).then((result) => {
        if (!result.ok) {
          toast(intl.formatMessage({ id: `workflows.hub.launch.error.${result.error.reason}` }));
        }
      });
    },
    [intl, launchTarget, launcher, scope],
  );

  const handleDelete = useCallback(
    async (entry: ZCodeSavedWorkflowEntry) => {
      const confirmed = await requestConfirmation({
        title: intl.formatMessage({ id: "workflows.hub.delete.title" }, { name: entry.name }),
        description: intl.formatMessage(
          { id: "workflows.hub.delete.description" },
          { path: entry.path },
        ),
        confirmLabel: intl.formatMessage({ id: "workflows.hub.delete.confirm" }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      setBusyName(entry.name);
      try {
        const result = await agentService.deleteSavedWorkflow({ ...target, name: entry.name });
        if (!result.ok) {
          toast(
            intl.formatMessage(
              { id: "workflows.hub.deleteFailed" },
              { reason: intl.formatMessage({ id: `workflows.hub.reason.${result.reason}` }) },
            ),
          );
          return;
        }
        toast(intl.formatMessage({ id: "workflows.hub.deleted" }, { name: entry.name }));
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

  return (
    <section
      data-testid={testId(TID_WORKFLOW_PLUS_GROUP, workspaceKey)}
      className="flex flex-col gap-3"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-ui-base font-medium leading-5 text-foreground-subtle">{groupLabel}</h3>
        {isCurrent ? (
          <span className="rounded-sm border border-border px-1.5 py-0.5 text-ui-sm leading-none text-foreground-subtlest">
            {intl.formatMessage({ id: "workflows.plus.current" })}
          </span>
        ) : null}
        <span className="font-normal text-foreground-subtlest">{count}</span>
      </div>
      <div className="flex flex-col gap-2">
        {state.entries.map((entry) => (
          <div
            key={entry.name}
            data-testid={testId(TID_WORKFLOW_PLUS_CARD, entry.name)}
            className="flex items-center justify-between gap-3 rounded-xl border border-card-border bg-background px-4 py-3"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate font-mono text-ui-base text-foreground">{entry.name}</span>
              <span className="truncate text-ui-sm text-foreground-subtlest">
                {entry.description}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid={testId(TID_WORKFLOW_PLUS_CARD_EDIT, entry.name)}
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
                data-testid={testId(TID_WORKFLOW_PLUS_CARD_DELETE, entry.name)}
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
        ))}
      </div>
    </section>
  );
}