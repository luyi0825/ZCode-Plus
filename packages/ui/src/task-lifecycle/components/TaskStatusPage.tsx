// 任务列表扩展页（spec：docs/task-lifecycle/spec.md，v2 更名自「任务状态」）。
// 任务行只读消费共享目录 owner（useProjectDirectory）：Web 服务端没有桌面 Host 的
// windowControllerService，useGlobalTaskList 在 Web 恒空；目录 owner 在两端都有
// 事件源兜底（workspace 事件 / state:projects 广播），新增任务可即时出现。
// 不得自行实例化 useProjectTree——它自带未读信号写入，第二实例会形成重复写入路径
// （CR F5）；Provider 已按平台传入 isDesktop。
// 生命周期记录只经 useTaskLifecycle 读写扩展 store；关注标记只经 useTaskWatch。
import { useMemo, useState } from "react";
import { MoreHorizontal, Star } from "lucide-react";
import type { ZCodeTaskMeta } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useProjectDirectory } from "@/project-sidebar/index.js";
import { buildTaskEntityKey, buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";
import { formatCompactTokenNumber } from "@/lib/tokenNumberFormat.js";
import { isTaskListRowActive } from "@/v4/taskListRowActivity.js";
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
import { useTaskWatch } from "../adapters/useTaskWatch.js";
import { useTaskTokenUsage } from "../adapters/useTaskTokenUsage.js";
import {
  TASK_LIFECYCLE_BLOCK_REASONS,
  TASK_LIFECYCLE_STATUSES,
  type TaskLifecycleAction,
  type TaskLifecycleBlockReason,
  type TaskLifecycleStatus,
  type TaskStatusPageProps,
} from "../contract.js";
import {
  getAllowedActions,
  resolveLifecycleStatus,
  type TaskRuntimeHint,
} from "../domain/lifecycleStateMachine.js";
import { matchesCurrentWorkspaceScope } from "../domain/workspaceScope.js";
import { TaskLifecycleBadge } from "./TaskLifecycleBadge.js";

const NOTE_ACTIONS: readonly TaskLifecycleAction[] = ["block", "reject", "cancel"];

/** 排序维度 × 方向；页面本地 UI 态，不入 contract。 */
type TaskSortOption = "updatedDesc" | "updatedAsc" | "createdDesc" | "createdAsc";

const TASK_SORT_OPTIONS: readonly TaskSortOption[] = [
  "updatedDesc",
  "updatedAsc",
  "createdDesc",
  "createdAsc",
];

const TASK_LIST_PAGE_SIZE = 20;

/** 排序比较：updatedAt/createdAt 同为任务行必有字段，降序=大者在前。 */
function compareTaskRows(
  left: { updatedAt: number; createdAt: number },
  right: { updatedAt: number; createdAt: number },
  option: TaskSortOption,
): number {
  switch (option) {
    case "updatedDesc":
      return right.updatedAt - left.updatedAt;
    case "updatedAsc":
      return left.updatedAt - right.updatedAt;
    case "createdDesc":
      return right.createdAt - left.createdAt;
    case "createdAsc":
      return left.createdAt - right.createdAt;
  }
}

// 项目复合 key：id 仅在所属 Host 内唯一，跨 Host 展示必须带 hostId。
function projectKeyOf(projectId: string | null, hostId: string): string {
  return `${hostId}:${projectId ?? "none"}`;
}

/**
 * 运行时证据：实时活动优先（phase prewarming/running 或后台工作），无活动回退
 * `meta.status` 终态镜像。修复原因：`meta.status` 只在终态收敛写入（task-facts 仅按
 * lastOutcome 落 completed/error），运行相位按设计不写 tasks-index（防残留 running
 * 置顶历史任务）；仅按 `meta.status` 派生会让运行中任务恒显示待确认（首轮）或
 * 待审核（非首轮）。口径与侧栏运行层一致（isTaskListRowActive）。spec §1.6 2026-11-30 修订。
 */
function resolveRuntimeHint(item: ZCodeTaskMeta): TaskRuntimeHint {
  return isTaskListRowActive(item) ? "running" : item.status;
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
  // v2 任务列表：排序（默认更新时间降序，与 v1 行为一致）、仅看关注、页码。
  const [sort, setSort] = useState<TaskSortOption>("updatedDesc");
  const [watchOnly, setWatchOnly] = useState(false);
  const [page, setPage] = useState(1);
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
  const { watchedByWorkspaceKey, setWatched } = useTaskWatch(workspaceKeys);

  const rows = useMemo(
    () =>
      baseTasks
        .map((item) => {
          const itemKey = buildTaskWorkspaceKey(item.workspacePath, item.workspaceIdentity);
          const record = recordsByWorkspaceKey[itemKey]?.[item.taskId];
          // 人工记录优先；无记录按运行时证据派生（实时活动=处理中，AI 完成=待审核）。
          const runtimeHint = resolveRuntimeHint(item);
          const status = resolveLifecycleStatus(record, runtimeHint);
          return {
            item,
            itemKey,
            record,
            status,
            runtimeHint,
            blockReason:
              record?.blockReason ??
              (status === "blocked" && !record ? ("execution_error" as const) : undefined),
          };
        })
        .filter((row) => filter === "all" || row.status === filter)
        // 仅看关注与状态筛选叠加（AND）；关注标记按任务自身 workspaceKey 隔离读取。
        .filter(
          (row) =>
            !watchOnly || Boolean(watchedByWorkspaceKey[row.itemKey]?.[row.item.taskId]),
        )
        .sort((left, right) => compareTaskRows(left.item, right.item, sort)),
    [baseTasks, recordsByWorkspaceKey, filter, watchOnly, watchedByWorkspaceKey, sort],
  );

  // 客户端分页（spec §1.9）：整份加载后切片；筛选/排序变更由各 setter 归位页码。
  const totalPages = Math.max(1, Math.ceil(rows.length / TASK_LIST_PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = rows.slice(
    (currentPage - 1) * TASK_LIST_PAGE_SIZE,
    currentPage * TASK_LIST_PAGE_SIZE,
  );
  // token 消耗只查当前页可见行（spec §1.10）；hook 内部按行集合签名增量查询并缓存。
  const tokenUsageByKey = useTaskTokenUsage(
    pagedRows.map(({ item }) => ({
      taskId: item.taskId,
      workspacePath: item.workspacePath,
      ...(item.workspaceIdentity ? { workspaceIdentity: item.workspaceIdentity } : {}),
    })),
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
        <Select
          value={projectFilter}
          onValueChange={(value) => {
            setProjectFilter(value);
            setPage(1);
          }}
        >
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
          onValueChange={(value) => {
            setFilter(value as "all" | TaskLifecycleStatus);
            setPage(1);
          }}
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
        <span className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "taskLifecycle.sort.label" })}
        </span>
        <Select
          value={sort}
          onValueChange={(value) => {
            setSort(value as TaskSortOption);
            setPage(1);
          }}
        >
          <SelectTrigger className="h-7 w-44" data-testid="task-status-sort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TASK_SORT_OPTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {intl.formatMessage({ id: `taskLifecycle.sort.${option}` })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant={watchOnly ? "secondary" : "outline"}
          size="sm"
          aria-pressed={watchOnly}
          data-testid="task-status-watch-filter"
          onClick={() => {
            setWatchOnly((previous) => !previous);
            setPage(1);
          }}
        >
          <Star className={watchOnly ? "size-4 fill-current" : "size-4"} />
          {intl.formatMessage({ id: "taskLifecycle.watch.only" })}
        </Button>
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
          {pagedRows.map(({ item, itemKey, status, runtimeHint, record, blockReason: rowBlockReason }) => {
            const allowed = getAllowedActions(status);
            const projectName =
              projects.find(
                (project) =>
                  projectKeyOf(project.id, project.hostId) ===
                  projectKeyOf(item.projectId, item.hostId),
              )?.name ?? item.workspacePath;
            const watched = Boolean(watchedByWorkspaceKey[itemKey]?.[item.taskId]);
            const usage = tokenUsageByKey[buildTaskEntityKey(item)];
            return (
              <div
                key={item.taskId}
                data-testid="task-status-row"
                className="flex items-center gap-3 rounded-xl border border-card-border bg-card px-4 py-3"
              >
                <Button
                  variant="ghost"
                  size="icon-md"
                  aria-pressed={watched}
                  aria-label={intl.formatMessage({
                    id: watched ? "taskLifecycle.watch.unmark" : "taskLifecycle.watch.mark",
                  })}
                  data-testid="task-status-row-watch"
                  onClick={() => setWatched(itemKey, item.taskId, !watched)}
                >
                  <Star className={watched ? "size-4 fill-current text-warning-surface-foreground" : "size-4"} />
                </Button>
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
                    {runtimeHint ? (
                      <span data-testid="task-status-row-runtime">
                        {intl.formatMessage({ id: `taskLifecycle.runtime.${runtimeHint}` })}
                      </span>
                    ) : null}
                    {usage && usage.totalTokens > 0 ? (
                      <span className="tabular-nums" data-testid="task-status-row-token">
                        {intl.formatMessage({ id: "taskLifecycle.token.usage" }, {
                          count: formatCompactTokenNumber(locale, usage.totalTokens),
                        })}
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
      {totalPages > 1 ? (
        <div
          className="flex items-center justify-between gap-2"
          data-testid="task-status-pagination"
        >
          <span className="text-ui-sm text-foreground-subtle tabular-nums">
            {intl.formatMessage({ id: "taskLifecycle.pagination.info" }, {
              page: currentPage,
              totalPages,
              count: rows.length,
            })}
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage <= 1}
              data-testid="task-status-pagination-prev"
              onClick={() => setPage(currentPage - 1)}
            >
              {intl.formatMessage({ id: "taskLifecycle.pagination.prev" })}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage >= totalPages}
              data-testid="task-status-pagination-next"
              onClick={() => setPage(currentPage + 1)}
            >
              {intl.formatMessage({ id: "taskLifecycle.pagination.next" })}
            </Button>
          </div>
        </div>
      ) : null}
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
                      resolveRuntimeHint(fresh),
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
