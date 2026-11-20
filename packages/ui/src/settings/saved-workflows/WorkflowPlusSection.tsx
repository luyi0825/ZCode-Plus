// 「工作流plus」独立菜单页（docs/declarative-workflows.md「独立菜单」）：只管理声明式工作流，
// 与原「工作流」中枢（脚本档）完全隔离。页持有刷新计数器 / 各组加载态 / 编辑态；
// 列表与运行复用既有 store 投影与启动器，新建 / 编辑走 SavedWorkflowEditor。
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import {
  TID_WORKFLOWS_CREATE,
  TID_WORKFLOW_PLUS,
  TID_WORKFLOW_PLUS_EMPTY,
  resolveWorkspaceKey,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { cn } from "@/components/lib/utils.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useSavedWorkflowProjectOptions } from "@/project-sidebar/useSavedWorkflowProjectOptions.js";
import { AutomationRefreshIcon } from "@/settings/AutomationDesignPrimitives.js";
import { SETTINGS_FRAME_CONTENT_CLASSNAME } from "@/settings/SettingsPageParts.js";
import { SavedWorkflowEditor } from "@/settings/saved-workflows/SavedWorkflowEditor.js";
import type { SavedWorkflowGroupState } from "@/settings/saved-workflows/savedWorkflowContract.js";
import type { SavedWorkflowLaunchTarget } from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";
import type { SavedWorkflowEditTarget } from "@/settings/saved-workflows/workflowPlusContract.js";
import { WorkflowPlusGroup } from "@/settings/saved-workflows/WorkflowPlusGroup.js";

interface WorkflowPlusSectionProps {
  /** 页头（标题切换 + 副标题），由 AutomationsSection 传入。 */
  header?: ReactNode;
  workspacePath?: string | null;
  workspaceIdentity?: string;
  onNavigateToLaunchedRun?: (target: SavedWorkflowLaunchTarget, sessionId: string) => void;
}

type WorkflowPlusView = { mode: "list" } | ({ mode: "edit" } & SavedWorkflowEditTarget);

const GLOBAL_READINESS_KEY = "global";

export function WorkflowPlusSection({
  header,
  workspacePath,
  workspaceIdentity,
  onNavigateToLaunchedRun,
}: WorkflowPlusSectionProps) {
  const { intl } = useZCodeIntl();
  const projects = useSavedWorkflowProjectOptions();
  const [view, setView] = useState<WorkflowPlusView>({ mode: "list" });
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [readiness, setReadiness] = useState<Record<string, SavedWorkflowGroupState>>({});

  const activeKey = useMemo(
    () =>
      workspacePath
        ? resolveWorkspaceKey({
            workspacePath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
          })
        : null,
    [workspaceIdentity, workspacePath],
  );

  const handleStateChange = useCallback((key: string, next: SavedWorkflowGroupState) => {
    setReadiness((current) => {
      const prev = current[key];
      if (
        prev &&
        prev.loaded === next.loaded &&
        prev.empty === next.empty &&
        prev.count === next.count
      ) {
        return current;
      }
      return { ...current, [key]: next };
    });
  }, []);

  const createProjectOption = useMemo(() => {
    const active = projects.find(
      (project) =>
        resolveWorkspaceKey({
          workspacePath: project.workspacePath,
          ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
        }) === activeKey,
    );
    return active ?? projects[0] ?? null;
  }, [activeKey, projects]);

  // 新建：有项目落点即开项目档编辑器，一个项目都没有时开全局档编辑器。
  const handleCreate = useCallback(() => {
    if (createProjectOption) {
      setView({
        mode: "edit",
        scope: "project",
        workspaceKey: resolveWorkspaceKey({
          workspacePath: createProjectOption.workspacePath,
          ...(createProjectOption.workspaceIdentity
            ? { workspaceIdentity: createProjectOption.workspaceIdentity }
            : {}),
        }),
      });
    } else {
      setView({ mode: "edit", scope: "global" });
    }
  }, [createProjectOption]);

  const backToList = useCallback(() => setView({ mode: "list" }), []);

  if (view.mode === "edit") {
    return (
      <SavedWorkflowEditor
        projects={projects}
        activeProjectKey={activeKey}
        target={view}
        onBack={backToList}
        onSaved={() => {
          setRefreshSeq((seq) => seq + 1);
          setView({ mode: "list" });
        }}
      />
    );
  }

  const globalReady = readiness[GLOBAL_READINESS_KEY];
  const anyLoaded =
    Boolean(globalReady?.loaded) ||
    projects.some(
      (project) =>
        readiness[
          resolveWorkspaceKey({
            workspacePath: project.workspacePath,
            ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
          })
        ]?.loaded,
    );
  const totalCount = projects.reduce((sum, project) => {
    const key = resolveWorkspaceKey({
      workspacePath: project.workspacePath,
      ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
    });
    const entry = readiness[key];
    return sum + (entry?.loaded ? entry.count : 0);
  }, globalReady?.loaded ? globalReady.count : 0);
  // 空态：已有任一组加载完成且声明式总数为 0 即显示（不必等所有项目都加载完，
  // 远程 / 未就绪项目不该卡住空态）；某组随后加载出声明式档时总数 > 0，空态自然隐藏。
  const showEmpty = anyLoaded && totalCount === 0;

  return (
    <div
      data-testid={TID_WORKFLOW_PLUS}
      data-automations-content
      className={cn(SETTINGS_FRAME_CONTENT_CLASSNAME, "flex flex-col")}
    >
      {header}

      <div className="mt-8 flex items-center justify-between">
        <h2 className="text-ui-base font-medium leading-5 text-foreground-subtle">
          {intl.formatMessage({ id: "workflows.plus.sectionTitle" })}
          {totalCount > 0 ? (
            <span className="ml-1 font-normal text-foreground-subtlest">{totalCount}</span>
          ) : null}
        </h2>
        <div className="flex items-center gap-3">
          <Button
            type="button"
            size="lg"
            data-icon="inline-start"
            data-testid={TID_WORKFLOWS_CREATE}
            onClick={handleCreate}
          >
            <Plus className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "workflows.hub.create" })}
          </Button>
          <ControlHintTooltip title={intl.formatMessage({ id: "workflows.hub.refresh" })}>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={intl.formatMessage({ id: "workflows.hub.refresh" })}
              onClick={() => setRefreshSeq((seq) => seq + 1)}
            >
              <AutomationRefreshIcon className="size-3.5" aria-hidden="true" />
            </Button>
          </ControlHintTooltip>
        </div>
      </div>

      {!anyLoaded ? (
        <div className="mt-8 flex h-40 items-center justify-center">
          <Spinner className="size-5" />
        </div>
      ) : null}

      <div className={cn("flex flex-col gap-6", anyLoaded ? "mt-5" : "hidden")}>
        <WorkflowPlusGroup
          scope="global"
          project={null}
          isCurrent={false}
          refreshSeq={refreshSeq}
          onStateChange={handleStateChange}
          onOpenEdit={(target) => setView({ mode: "edit", ...target })}
          onNavigateToLaunchedRun={onNavigateToLaunchedRun}
        />

        {projects.map((project) => {
          const workspaceKey = resolveWorkspaceKey({
            workspacePath: project.workspacePath,
            ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
          });
          return (
            <WorkflowPlusGroup
              key={workspaceKey}
              scope="project"
              project={project}
              isCurrent={activeKey === workspaceKey}
              refreshSeq={refreshSeq}
              onStateChange={handleStateChange}
              onOpenEdit={(target) => setView({ mode: "edit", ...target })}
              onNavigateToLaunchedRun={onNavigateToLaunchedRun}
            />
          );
        })}

        {showEmpty ? (
          <div
            data-testid={TID_WORKFLOW_PLUS_EMPTY}
            className="flex h-[226px] w-full items-center justify-center rounded-2xl border border-card-border bg-background px-4"
          >
            <div className="flex translate-y-2 flex-col items-center gap-5">
              <div className="flex flex-col items-center gap-1.5 text-center">
                <p className="text-ui-base font-medium leading-5 text-foreground-subtlest">
                  {intl.formatMessage({ id: "workflows.plus.empty.title" })}
                </p>
                <p className="max-w-[420px] text-ui-base leading-5 text-foreground-subtlest">
                  {intl.formatMessage({ id: "workflows.plus.empty.hint" })}
                </p>
              </div>
              <Button
                type="button"
                size="lg"
                data-icon="inline-start"
                onClick={handleCreate}
              >
                <Plus className="size-4" aria-hidden="true" />
                {intl.formatMessage({ id: "workflows.hub.create" })}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}