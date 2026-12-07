// worktree tab 的左列、项目内容页与合并弹窗（docs/git/code-review-menu-design.md §3.1b，v7.2）。
// 导航与按仓库同构：左列只放项目卡 → 点项目右列显示该项目受管 worktree 卡列表 →
// 点 worktree 卡进详情（页面负责）。合并冲突二选一：放弃 / 让 AI 合并（可加提示词，§3.14）。
// 纯展示组件：数据与动作由页面注入（useReviewWorktrees 数据面 + startFlow 发起编排）。
import { useState } from "react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { countFindings, isFindingOpen, type ReviewObject } from "./reviewCenterModel.js";
import type { ReviewFinding, ReviewRecord } from "./contract.js";
import type {
  ReviewWorktreeItem,
  ReviewWorktreeProject,
} from "./useReviewWorktrees.js";

/** worktree 形态的评审对象（ReviewObject 收窄）。 */
export type WorktreeReviewObject = Extract<ReviewObject, { kind: "worktree" }>;

/** worktree 条目 → 评审对象（§3.1b：base 缺省 = 合并目标分支；detached 时回退 main 由弹窗可改）。 */
export function worktreeObjectOf(item: ReviewWorktreeItem): WorktreeReviewObject {
  const name = item.branchName ?? item.bucket;
  return {
    kind: "worktree",
    worktreePath: item.path,
    baseRef: item.mergeTargetBranch ?? "main",
    name,
    ...(item.branchName ? { branch: item.branchName } : {}),
    sourceRepoRoot: item.sourceRoot,
  };
}

/** worktree 记录归属（按 scope.worktreePath 命中，跨发起来源）。 */
export function recordsForWorktree(
  records: ReviewRecord[],
  worktreePath: string,
): ReviewRecord[] {
  return records.filter(
    (record) =>
      record.target.scope.kind === "worktree" && record.target.scope.worktreePath === worktreePath,
  );
}

/**
 * 左列（v7.2 PROJNAV-01）：只放项目卡（落库数据秒出）；点项目由页面切右列内容。
 */
export function WorktreeProjectSidebar({
  projects,
  selectedProjectId,
  worktreesByProject,
  loadingProjects,
  onSelectProject,
}: {
  projects: ReviewWorktreeProject[];
  selectedProjectId: string | null;
  worktreesByProject: Record<string, ReviewWorktreeItem[]>;
  loadingProjects: Record<string, boolean>;
  onSelectProject: (projectId: string) => void;
}) {
  if (projects.length === 0) {
    return (
      <div className="px-2 py-3">
        <p className="text-ui-base text-foreground-subtle">暂无本地项目</p>
        <p className="mt-1 text-ui-xs text-foreground-subtlest">
          新建任务 / fork 时选择「在 worktree 中运行」，这里会按项目归组展示。
        </p>
      </div>
    );
  }
  return (
    <>
      <div className="mb-2 px-1 text-ui-xs text-foreground-subtlest">项目 · {projects.length}</div>
      {projects.map((project) => {
        const items = worktreesByProject[project.projectId];
        return (
          <button
            key={project.projectId}
            type="button"
            className={cn(
              // 列表行卡片与仓库 / 会话左列同一形态（rounded-xl；选中用 bg-selected）。
              "mb-1 flex w-full items-center gap-1.5 rounded-xl border px-2.5 py-2 text-left",
              selectedProjectId === project.projectId
                ? "border-border bg-selected"
                : "border-transparent hover:bg-hover",
            )}
            onClick={() => onSelectProject(project.projectId)}
          >
            <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
              {project.name}
            </span>
            <span className="flex-none text-ui-xs text-foreground-subtlest">
              {loadingProjects[project.projectId]
                ? "探测中…"
                : items
                  ? `${items.length} worktree`
                  : "未探测"}
            </span>
          </button>
        );
      })}
    </>
  );
}

/**
 * 右列项目内容页（v7.2 PROJNAV-01）：该项目受管 worktree 卡列表。
 * 卡主标题 = 任务名（WT-TASK-01，悬停完整显示；无任务回退分支名）；
 * 运行中禁发起 + [评审中↗]跳转（RUN-01/02）；行内 [合并]（冲突弹二选一）+ [发起 CR]。
 */
export function WorktreeProjectList({
  project,
  items,
  loading,
  records,
  runningSessionIds,
  mergePendingPath,
  creatingKey,
  launchPending,
  onSelectWorktree,
  onStartWorktree,
  onMergeWorktree,
  onJumpRunningSession,
}: {
  project: ReviewWorktreeProject;
  items: ReviewWorktreeItem[];
  loading?: boolean;
  records: ReviewRecord[];
  runningSessionIds?: ReadonlySet<string>;
  /** 合并编排进行中的 worktree 路径（按钮 pending 防重复）。 */
  mergePendingPath?: string | null;
  /** 创建中目标键（worktree 路径）：命中行显示「创建中…」。 */
  creatingKey?: string | null;
  /** 评审会话创建进行中（任一路径）：发起入口禁用，防重复发起。 */
  launchPending?: boolean;
  onSelectWorktree: (item: ReviewWorktreeItem) => void;
  onStartWorktree: (item: ReviewWorktreeItem) => void;
  onMergeWorktree: (item: ReviewWorktreeItem) => void;
  onJumpRunningSession: (sessionId: string) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="text-ui-lg font-medium text-foreground">{project.name}</h2>
        <span className="rounded bg-background-secondary px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
          自动生成
        </span>
      </div>
      <div className="mb-3 text-ui-xs text-foreground-subtlest">
        新建任务 / fork 时选择「在 worktree 中运行」后自动出现在这里。
      </div>
      {loading ? (
        <div className="rounded-lg border border-border bg-background-secondary px-3 py-2 text-ui-xs text-foreground-subtle">
          受管 worktree 探测中（git worktree list）…
        </div>
      ) : null}
      {!loading && items.length === 0 ? (
        <p className="px-2 py-6 text-center text-ui-xs text-foreground-subtle">
          该项目暂无受管 worktree。
        </p>
      ) : null}
      {items.map((item) => {
        const related = recordsForWorktree(records, item.path);
        const unresolved = related.flatMap((record) => record.findings).filter(isFindingOpen).length;
        const runningRecord = related.find((record) => runningSessionIds?.has(record.sessionId));
        const title = item.taskTitle ?? item.branchName ?? item.bucket;
        const merging = mergePendingPath === item.path;
        const creating = creatingKey === item.path;
        return (
          <div
            key={item.path}
            role="button"
            tabIndex={0}
            className="mb-1.5 cursor-pointer rounded-xl border border-border px-3 py-2 hover:bg-hover"
            onClick={() => onSelectWorktree(item)}
            onKeyDown={(event) => {
              if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                onSelectWorktree(item);
              }
            }}
          >
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground" title={title}>
                {title}
              </span>
              {unresolved > 0 ? (
                <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-foreground-subtle">
                  问题 {unresolved}
                </span>
              ) : null}
              {runningRecord ? (
                <button
                  type="button"
                  className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-blue-500 hover:underline"
                  title="跳转到评审会话"
                  onClick={(event) => {
                    event.stopPropagation();
                    onJumpRunningSession(runningRecord.sessionId);
                  }}
                >
                  评审中 ↗
                </button>
              ) : null}
              {creating ? (
                <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-blue-500">
                  创建中…
                </span>
              ) : null}
            </div>
            <div
              className="mt-0.5 flex items-center gap-1.5 font-mono text-ui-xs text-foreground-subtlest"
              title={item.branchName ? `${item.branchName} · ${item.path}` : item.path}
            >
              <span className="min-w-0 truncate">{item.branchName ?? item.bucket}</span>
              <span className="flex-none">·</span>
              <span className="min-w-0 truncate">{item.path}</span>
            </div>
            <div className="mt-0.5 text-ui-xs text-foreground-subtlest">
              {item.dirty ? "有未提交改动 · " : ""}
              {item.mergeTargetBranch
                ? item.ahead
                  ? `领先 ${item.mergeTargetBranch} ${item.ahead} 提交`
                  : `已合入 ${item.mergeTargetBranch}`
                : "主检出 detached"}
            </div>
            <div className="mt-1.5 flex justify-end gap-2">
              {item.mergeTargetBranch && item.ahead ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-ui-xs"
                  disabled={merging}
                  onClick={(event) => {
                    event.stopPropagation();
                    onMergeWorktree(item);
                  }}
                >
                  {merging ? "合并中…" : "合并"}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                className="h-7 px-2 text-ui-xs"
                disabled={Boolean(runningRecord) || launchPending}
                title={
                  runningRecord
                    ? "评审进行中，不能重复发起"
                    : launchPending
                      ? "正在创建评审会话，请稍候"
                      : undefined
                }
                onClick={(event) => {
                  event.stopPropagation();
                  onStartWorktree(item);
                }}
              >
                发起 CR
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 详情上方合并条：CR 未清零时提示（引导不阻断，§3.1b 质量门语义）。 */
export function WorktreeMergeBar({
  obj,
  findings,
  pending,
  onMerge,
}: {
  obj: WorktreeReviewObject;
  findings: ReviewFinding[];
  pending: boolean;
  onMerge: () => void;
}) {
  const counts = countFindings(findings);
  const unresolved = counts.unresolved;
  return (
    <div className="mx-2 mb-1 flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-background-secondary px-3 py-2 text-ui-xs">
      <span className="font-medium text-foreground">合并前质量门</span>
      <span className="text-foreground-subtle">
        {unresolved > 0
          ? `尚有 ${unresolved} 条未解决发现项（待修复 ${counts.open} / 修复中 ${counts.fixing} / 待确认 ${counts.recheck}）`
          : "发现项已清零，可以合并"}
      </span>
      <span className="flex-1" />
      <span className="text-foreground-subtlest">
        目标 {obj.baseRef} · 合并走 worktree 管理编排，不自动删除 worktree
      </span>
      <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onMerge}>
        合并回主分支{unresolved > 0 ? "（仍有未解决项）" : ""}
      </Button>
    </div>
  );
}

/**
 * 合并冲突弹窗（v7.2 WT-AIMERGE-01，用户裁决：冲突由你决定怎么处理）：
 * [放弃合并] 退出不动 worktree；[让 AI 合并] 展开提示词输入后确认，
 * 走 startAiMerge 隔离合并现场 + AI 会话解冲突（新窗口处理）。
 */
export function WorktreeMergeConflictDialog({
  branchName,
  targetBranch,
  conflictFiles,
  pending,
  onAbort,
  onAiMerge,
  onClose,
}: {
  branchName: string;
  targetBranch: string;
  conflictFiles?: string[];
  pending: boolean;
  onAbort: () => void;
  onAiMerge: (prompt: string) => void;
  onClose: () => void;
}) {
  const [aiOpen, setAiOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-xl rounded-2xl border border-border bg-background p-5">
        <h2 className="text-lg font-medium text-foreground">合并冲突</h2>
        <div className="mt-1 text-ui-base text-foreground-subtle">
          {branchName || "worktree"} → {targetBranch}
          {conflictFiles?.length ? ` · ${conflictFiles.length} 个冲突文件` : ""}
        </div>
        {conflictFiles?.length ? (
          <div className="mt-2 max-h-32 overflow-y-auto rounded-lg border border-border/60 bg-background-secondary p-2 font-mono text-ui-xs text-foreground-subtle">
            {conflictFiles.map((file) => (
              <div key={file} className="truncate">
                {file}
              </div>
            ))}
          </div>
        ) : null}
        {aiOpen ? (
          <div className="mt-3">
            <textarea
              className="min-h-20 w-full rounded-lg border border-border bg-background p-2 text-ui-base text-foreground outline-none"
              placeholder="合并规则提示词（可选）：保留我方实现；对方只改了注释…留空按默认模板合并。"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              aria-label="AI 合并提示词"
            />
            <div className="mt-1 text-ui-xs text-foreground-subtlest">
              可补充要求；AI 在新窗口的隔离合并现场解决冲突，完成后经会话状态行胶囊 / 工作树管理「完成合入」推进目标分支。
            </div>
          </div>
        ) : (
          <div className="mt-3 text-ui-xs text-foreground-subtlest">冲突由你决定怎么处理。</div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={onAbort}
          >
            放弃合并
          </Button>
          {aiOpen ? (
            <Button
              type="button"
              size="lg"
              className="h-9 px-4"
              disabled={pending}
              onClick={() => onAiMerge(prompt)}
            >
              确认让 AI 合并
            </Button>
          ) : (
            <Button
              type="button"
              size="lg"
              className="h-9 px-4"
              disabled={pending}
              onClick={() => setAiOpen(true)}
            >
              让 AI 合并…
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={onClose}
          >
            关闭
          </Button>
        </div>
      </div>
    </div>
  );
}
