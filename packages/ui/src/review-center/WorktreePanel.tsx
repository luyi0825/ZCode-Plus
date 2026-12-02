// worktree tab 的左列与详情合并条（docs/git/code-review-menu-design.md §3.1b，v7）。
// 纯展示组件：项目 → 受管 worktree 两层导航（点开才探测，LAZY-01）+ 合并前质量门提示条。
// 数据与动作由页面注入（useReviewWorktrees 数据面 + startFlow 发起编排）。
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

/**
 * 左列两层：项目卡（落库数据秒出）→ 展开显示受管 worktree（点开项目才探测）。
 * 点 worktree 打开对象详情；行内选中态与未解决问题计数。
 */
export function WorktreeSidebar({
  projects,
  worktreesByProject,
  loadingProjects,
  expandedProjects,
  selectedWorktreePath,
  records,
  onToggleProject,
  onSelectWorktree,
  onStartWorktree,
}: {
  projects: ReviewWorktreeProject[];
  worktreesByProject: Record<string, ReviewWorktreeItem[]>;
  loadingProjects: Record<string, boolean>;
  expandedProjects: Record<string, boolean>;
  selectedWorktreePath: string | null;
  records: ReviewRecord[];
  onToggleProject: (projectId: string) => void;
  onSelectWorktree: (item: ReviewWorktreeItem) => void;
  onStartWorktree: (item: ReviewWorktreeItem) => void;
}) {
  if (projects.length === 0) {
    return (
      <p className="px-2 py-3 text-xs text-foreground-subtle">
        暂无本地项目。worktree = 任务在隔离检出里做分支工作；新建任务 / fork 时选择
        「在 worktree 中运行」后，这里按项目归组展示。
      </p>
    );
  }
  return (
    <>
      {projects.map((project) => {
        const expanded = Boolean(expandedProjects[project.projectId]);
        const items = worktreesByProject[project.projectId];
        return (
          <div key={project.projectId} className="mb-1">
            <button
              type="button"
              className="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left hover:bg-hover"
              aria-expanded={expanded}
              onClick={() => onToggleProject(project.projectId)}
            >
              <span className="flex-none text-ui-xs text-foreground-subtle">
                {expanded ? "▾" : "▸"}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                {project.name}
              </span>
              <span className="flex-none text-[10px] text-foreground-subtlest">
                {loadingProjects[project.projectId]
                  ? "探测中…"
                  : items
                    ? `${items.length} worktree`
                    : ""}
              </span>
            </button>
            {expanded
              ? (items ?? []).map((item) => {
                  const related = records.filter(
                    (record) =>
                      record.target.scope.kind === "worktree" &&
                      record.target.scope.worktreePath === item.path,
                  );
                  const unresolved = related
                    .flatMap((record) => record.findings)
                    .filter(isFindingOpen).length;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      className={cn(
                        "mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 pl-6 text-left",
                        selectedWorktreePath === item.path ? "bg-selected" : "hover:bg-hover",
                      )}
                      onClick={() => onSelectWorktree(item)}
                    >
                      <span className="flex w-full items-center gap-1 text-xs text-foreground">
                        <span className="min-w-0 flex-1 truncate font-mono">
                          {item.branchName ?? item.bucket}
                        </span>
                        {unresolved > 0 ? (
                          <span className="flex-none rounded bg-background-secondary px-1.5 text-[10px] text-foreground-subtle">
                            问题 {unresolved}
                          </span>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          className="h-5 flex-none px-1.5 text-[10px]"
                          onClick={(event) => {
                            event.stopPropagation();
                            onStartWorktree(item);
                          }}
                        >
                          发起 CR
                        </Button>
                      </span>
                      <span className="w-full truncate text-ui-xs text-foreground-subtlest">
                        {item.dirty ? "有未提交改动 · " : ""}
                        {item.mergeTargetBranch
                          ? item.ahead
                            ? `领先 ${item.mergeTargetBranch} ${item.ahead} 提交`
                            : `已合入 ${item.mergeTargetBranch}`
                          : "主检出 detached"}
                      </span>
                    </button>
                  );
                })
              : null}
            {expanded && items && items.length === 0 ? (
              <p className="px-2 py-1 pl-8 text-ui-xs text-foreground-subtlest">
                该项目暂无受管 worktree。
              </p>
            ) : null}
          </div>
        );
      })}
    </>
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
