// 任务状态扩展页（spec：docs/task-lifecycle/spec.md）。
// 任务行只读消费共享目录 owner（useProjectDirectory）：Web 服务端没有桌面 Host 的
// windowControllerService，useGlobalTaskList 在 Web 恒空；目录 owner 在两端都有
// 事件源兜底（workspace 事件 / state:projects 广播），新增任务可即时出现。
// 不得自行实例化 useProjectTree——它自带未读信号写入，第二实例会形成重复写入路径
// （CR F5）；Provider 已按平台传入 isDesktop。
// 生命周期记录只经 useTaskLifecycle 读写扩展 store。
import { useMemo, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useProjectDirectory } from "@/project-sidebar/index.js";
import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Textarea } from "@/components/ui/textarea.js";
import { toast } from "@/components/ui/toast.js";
import { useTaskLifecycle } from "../adapters/useTaskLifecycle.js";
import {
  TASK_LIFECYCLE_BLOCK_REASONS,
  TASK_LIFECYCLE_STATUSES,
  type TaskLifecycleAction,
  type TaskLifecycleBlockReason,
  type TaskLifecycleStatus,
  type TaskStatusPageProps,
} from "../contract.js";
import { getAllowedActions, resolveLifecycleStatus } from "../domain/lifecycleStateMachine.js";
import { matchesCurrentWorkspaceScope } from "../domain/workspaceScope.js";
import { TaskLifecycleBadge } from "./TaskLifecycleBadge.js";

const NOTE_ACTIONS: readonly TaskLifecycleAction[] = ["block", "reject", "cancel"];

// 项目复合 key：id 仅在所属 Host 内唯一，跨 Host 展示必须带 hostId。
function projectKeyOf(projectId: string | null, hostId: string): string {
  return `${hostId}:${projectId ?? "none"}`;
}

export function TaskStatusPage({
  workspacePath,
  workspaceIdentity,
  onOpenTask,
}: TaskStatusPageProps) {
  const { intl, locale } = useZCodeIntl();
  const { tree, loading } = useProjectDirectory();
  const [filter, setFilter] = useState<"all" | TaskLifecycleStatus>("all");
  // 项目维度筛选：current=当前工作区（默认，保持原行为）；all=全部项目；其余为项目复合 key。
  const [projectFilter, setProjectFilter] = useState<string>("current");
  const [dialog, setDialog] = useState<{
    workspaceKey: string;
    taskId: string;
    action: TaskLifecycleAction;
    seed: TaskLifecycleStatus;
  } | null>(null);
  const [note, setNote] = useState("");
  const [blockReason, setBlockReason] = useState<TaskLifecycleBlockReason>("waiting_user");

  const projects = useMemo(
    () => tree.projects.filter((project) => !project.deleted),
    [tree.projects],
  );

  const baseTasks = useMemo(
    () =>
      // 宿主归档的任务由「归档管理」承载，这里不重复展示。
      tree.tasks.filter((task) => {
        if (task.archived) return false;
        if (projectFilter === "current") {
          // 精确 key 相等 + 存量 path-keyed 历史行的同 host 别名（spec §5 current 匹配规则）。
          return matchesCurrentWorkspaceScope(task, workspacePath, workspaceIdentity);
        }
        if (projectFilter === "all") return true;
        return projectKeyOf(task.projectId, task.hostId) === projectFilter;
      }),
    [tree.tasks, projectFilter, workspacePath, workspaceIdentity],
  );

  // 跨项目展示时按任务自身 workspace 批量水合生命周期记录。
  const workspaceKeys = useMemo(
    () =>
      Array.from(
        new Set(
          baseTasks.map((task) =>
            buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity),
          ),
        ),
      ),
    [baseTasks],
  );
  const { recordsByWorkspaceKey, transition } = useTaskLifecycle(workspaceKeys);

  const rows = useMemo(
    () =>
      baseTasks
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map((item) => {
          const itemKey = buildTaskWorkspaceKey(item.workspacePath, item.workspaceIdentity);
          const record = recordsByWorkspaceKey[itemKey]?.[item.taskId];
          // 人工记录优先；无记录按运行时证据派生（AI 完成=待审核）。
          const status = resolveLifecycleStatus(record, item.status);
          return {
            item,
            itemKey,
            record,
            status,
            blockReason:
              record?.blockReason ??
              (status === "blocked" && !record ? ("execution_error" as const) : undefined),
          };
        })
        .filter((row) => filter === "all" || row.status === filter),
    [baseTasks, recordsByWorkspaceKey, filter],
  );

  const runTransition = (
    taskWorkspaceKey: string,
    taskId: string,
    action: TaskLifecycleAction,
    withNote: boolean,
    seed: TaskLifecycleStatus,
  ) => {
    const result = transition(
      taskWorkspaceKey,
      taskId,
      {
        action,
        ...(withNote ? { note, ...(action === "block" ? { blockReason } : {}) } : {}),
      },
      seed,
    );
    if (!result.ok) {
      toast(intl.formatMessage({ id: "taskLifecycle.error.invalidTransition" }));
      return;
    }
    setDialog(null);
    setNote("");
  };

  const handleAction = (
    taskWorkspaceKey: string,
    taskId: string,
    action: TaskLifecycleAction,
    seed: TaskLifecycleStatus,
  ) => {
    if (NOTE_ACTIONS.includes(action)) {
      setNote("");
      setBlockReason("waiting_user");
      setDialog({ workspaceKey: taskWorkspaceKey, taskId, action, seed });
      return;
    }
    runTransition(taskWorkspaceKey, taskId, action, false, seed);
  };

  const dialogNeedsNote = dialog !== null && NOTE_ACTIONS.includes(dialog.action);
  const dialogConfirmDisabled = dialogNeedsNote && note.trim().length === 0;

  return (
    <div data-testid="task-status-page" className="flex flex-col gap-3">
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "taskLifecycle.description" })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "taskLifecycle.projectFilter.label" })}
        </span>
        <Select value={projectFilter} onValueChange={setProjectFilter}>
          <SelectTrigger className="h-7 w-48" data-testid="task-status-project-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="current">
              {intl.formatMessage({ id: "taskLifecycle.projectFilter.current" })}
            </SelectItem>
            <SelectItem value="all">
              {intl.formatMessage({ id: "taskLifecycle.projectFilter.all" })}
            </SelectItem>
            {projects.map((project) => (
              <SelectItem
                key={projectKeyOf(project.id, project.hostId)}
                value={projectKeyOf(project.id, project.hostId)}
              >
                {project.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "taskLifecycle.filter.label" })}
        </span>
        <Select
          value={filter}
          onValueChange={(value) => setFilter(value as "all" | TaskLifecycleStatus)}
        >
          <SelectTrigger className="h-7 w-40" data-testid="task-status-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {intl.formatMessage({ id: "taskLifecycle.filter.all" })}
            </SelectItem>
            {TASK_LIFECYCLE_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {intl.formatMessage({ id: `taskLifecycle.status.${status}` })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {loading ? (
        <p className="py-8 text-center text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "taskLifecycle.loading" })}
        </p>
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "taskLifecycle.empty" })}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {rows.map(({ item, itemKey, status, record, blockReason: rowBlockReason }) => {
            const allowed = getAllowedActions(status);
            const projectName =
              projects.find(
                (project) =>
                  projectKeyOf(project.id, project.hostId) ===
                  projectKeyOf(item.projectId, item.hostId),
              )?.name ?? item.workspacePath;
            return (
              <div
                key={item.taskId}
                data-testid="task-status-row"
                className="flex items-center gap-3 rounded-xl border border-card-border bg-card px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="w-full truncate text-left text-ui-base font-medium text-foreground hover:underline"
                    onClick={() =>
                      onOpenTask?.({
                        taskId: item.taskId,
                        workspacePath: item.workspacePath,
                        ...(item.workspaceIdentity
                          ? { workspaceIdentity: item.workspaceIdentity }
                          : {}),
                      })
                    }
                  >
                    {item.title || intl.formatMessage({ id: "taskLifecycle.untitled" })}
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-ui-sm text-foreground-subtle">
                    {projectFilter !== "current" ? (
                      <span className="max-w-48 truncate">{projectName}</span>
                    ) : null}
                    <span className="tabular-nums">
                      {new Date(item.updatedAt).toLocaleString(locale)}
                    </span>
                    {item.status ? (
                      <span>
                        {intl.formatMessage({ id: `taskLifecycle.runtime.${item.status}` })}
                      </span>
                    ) : null}
                    {status === "blocked" && rowBlockReason ? (
                      <span className="text-warning-surface-foreground">
                        {intl.formatMessage({
                          id: `taskLifecycle.blockReason.${rowBlockReason}`,
                        })}
                        {record?.blockNote ? `：${record.blockNote}` : ""}
                      </span>
                    ) : null}
                  </div>
                </div>
                <TaskLifecycleBadge status={status} />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-md"
                      aria-label={intl.formatMessage({ id: "taskLifecycle.actions" })}
                      data-testid="task-status-row-actions"
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {allowed.map((action) => (
                      <DropdownMenuItem
                        key={action}
                        data-testid={`task-status-action-${action}`}
                        onSelect={() => handleAction(itemKey, item.taskId, action, status)}
                      >
                        {intl.formatMessage({ id: `taskLifecycle.action.${action}` })}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          })}
        </div>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {dialog ? intl.formatMessage({ id: `taskLifecycle.action.${dialog.action}` }) : ""}
            </DialogTitle>
            <DialogDescription>
              {intl.formatMessage({ id: "taskLifecycle.dialog.description" })}
            </DialogDescription>
          </DialogHeader>
          {dialog?.action === "block" ? (
            <Select
              value={blockReason}
              onValueChange={(value) => setBlockReason(value as TaskLifecycleBlockReason)}
            >
              <SelectTrigger className="h-8 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TASK_LIFECYCLE_BLOCK_REASONS.map((reason) => (
                  <SelectItem key={reason} value={reason}>
                    {intl.formatMessage({ id: `taskLifecycle.blockReason.${reason}` })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {dialogNeedsNote ? (
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={intl.formatMessage({ id: "taskLifecycle.dialog.placeholder" })}
              className="min-h-20"
              data-testid="task-status-note-input"
            />
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              {intl.formatMessage({ id: "taskLifecycle.dialog.cancel" })}
            </Button>
            <Button
              disabled={dialogConfirmDisabled}
              data-testid="task-status-dialog-confirm"
              onClick={() => {
                if (!dialog) return;
                // CR F8：seed 在打开对话框时冻结；打开期间运行时证据可能变化，
                // 确认时以最新派生态作为 from/审计起点（人工记录仍优先）。
                const fresh = baseTasks.find((task) => task.taskId === dialog.taskId);
                const seed = fresh
                  ? resolveLifecycleStatus(
                      recordsByWorkspaceKey[
                        buildTaskWorkspaceKey(fresh.workspacePath, fresh.workspaceIdentity)
                      ]?.[fresh.taskId],
                      fresh.status,
                    )
                  : dialog.seed;
                runTransition(dialog.workspaceKey, dialog.taskId, dialog.action, true, seed);
              }}
            >
              {intl.formatMessage({ id: "taskLifecycle.dialog.confirm" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
