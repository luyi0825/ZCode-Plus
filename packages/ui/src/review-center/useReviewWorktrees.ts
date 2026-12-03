import { useCallback, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

/**
 * worktree tab 的数据面（docs/git/code-review-menu-design.md §3.1b，v7）。
 * 左列两层：项目（落库数据，秒出）→ 受管 worktree（点开项目才探测，LAZY-01 同口径：
 * 不点开不跑 git 子进程）。只列受管 worktree（受管根布局内，worktree.md §5）。
 * 与按仓库的仓库集合分开加载，互不阻塞。
 */

/** 项目层条目（仅本地 Host 项目；远程 Host 项目 v7 不在范围，§2.2）。 */
export interface ReviewWorktreeProject {
  hostId: string;
  projectId: string;
  name: string;
}

/** worktree 条目（ManagedWorktreeEntry 的评审投影；base 缺省取合并目标分支）。 */
export interface ReviewWorktreeItem {
  projectId: string;
  /** worktree 根 = 评审对象身份键 + 修复会话 cwd（§3.1b）。 */
  path: string;
  sourceRoot: string;
  bucket: string;
  branchName: string | null;
  dirty: boolean | null;
  /** 主 checkout 当前检出分支（合并目标候选）；detached 时为 null。 */
  mergeTargetBranch: string | null;
  /** 相对合并目标领先的提交数；目录缺失时为 null。 */
  ahead: number | null;
  /** v7.2 WT-TASK-01：占用该 worktree 的任务名（卡片主标题）；无任务回退分支名。 */
  taskTitle?: string;
}

export function useReviewWorktrees(params: {
  workspacePath: string;
  workspaceIdentity?: string;
}): {
  /** false = 旧 Host 未提供受管 worktree 服务：worktree tab 整体禁用并说明（不做假按钮）。 */
  available: boolean;
  projects: ReviewWorktreeProject[];
  loadProjects: () => Promise<void>;
  /** 点开项目时探测其受管 worktree；不点不跑 git（LAZY-01）。 */
  worktreesByProject: Record<string, ReviewWorktreeItem[]>;
  loadingProjects: Record<string, boolean>;
  loadProjectWorktrees: (projectId: string) => Promise<void>;
  /** worktree 详情头部合并入口（§3.1b）；targetBranch 缺省 = 主 checkout 当前检出分支。
   *  冲突返回结构化结果（v7.2 WT-AIMERGE-01：conflict=true 弹二选一弹窗）。 */
  mergeWorktree: (
    projectId: string,
    worktreePath: string,
  ) =>
    Promise<
      | { ok: true }
      | { ok: false; message: string; conflict?: boolean; conflictFiles?: string[] }
    >;
  /** v7.2 合并冲突「让 AI 合并」：startAiMerge 隔离合并现场 + AI 会话解冲突（§3.14 编排）。 */
  startAiMerge: (
    projectId: string,
    worktreePath: string,
    targetBranch: string,
    prompt?: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
} {
  const { projectService, managedWorktreeService } = useServices();
  const { workspacePath, workspaceIdentity } = params;
  const [projects, setProjects] = useState<ReviewWorktreeProject[]>([]);
  const [worktreesByProject, setWorktreesByProject] = useState<
    Record<string, ReviewWorktreeItem[]>
  >({});
  const [loadingProjects, setLoadingProjects] = useState<Record<string, boolean>>({});

  const loadProjects = useCallback(async () => {
    if (!projectService) return;
    try {
      const all = await projectService.readProjects();
      setProjects(
        all
          .filter((project) => !project.deleted && project.hostId === "local")
          .map((project) => ({
            hostId: project.hostId,
            projectId: project.id,
            name: project.name,
          })),
      );
    } catch (thrown) {
      logger.warn("[review-center] 项目列表读取失败", { error: String(thrown) });
    }
  }, [projectService]);

  const loadProjectWorktrees = useCallback(
    async (projectId: string) => {
      if (!managedWorktreeService) return;
      setLoadingProjects((current) => ({ ...current, [projectId]: true }));
      try {
        const result = await managedWorktreeService.listWorktrees({ projectId });
        const items: ReviewWorktreeItem[] = [];
        for (const group of result.groups) {
          for (const entry of group.worktrees) {
            items.push({
              projectId,
              path: entry.path,
              sourceRoot: entry.sourceRoot,
              bucket: entry.bucket,
              branchName: entry.branchName,
              dirty: entry.dirty,
              mergeTargetBranch: entry.merge?.targetBranch ?? null,
              ahead: entry.merge?.ahead ?? null,
              // WT-TASK-01：占用任务名（未归档优先，否则首个）；无任务回退分支名由渲染层处理。
              ...(entry.tasks.length > 0
                ? {
                    taskTitle:
                      entry.tasks.find((task) => !task.archived)?.title ?? entry.tasks[0]?.title,
                  }
                : {}),
            });
          }
        }
        setWorktreesByProject((current) => ({ ...current, [projectId]: items }));
      } catch (thrown) {
        logger.warn("[review-center] 受管 worktree 探测失败", {
          projectId,
          error: String(thrown),
        });
        setWorktreesByProject((current) => ({ ...current, [projectId]: [] }));
      } finally {
        setLoadingProjects((current) => ({ ...current, [projectId]: false }));
      }
    },
    [managedWorktreeService],
  );

  /** 详情头部「合并回主分支」（§3.1b 闭环）：复用 worktree 管理的 mergeWorktree 编排。
   *  merge-conflict 结构化透出（冲突文件清单随结果带回），v7.2 冲突弹窗据此二选一。 */
  const mergeWorktree = useCallback(
    async (projectId: string, worktreePath: string) => {
      if (!managedWorktreeService) {
        return { ok: false as const, message: "当前 Host 未提供受管 worktree 服务" };
      }
      try {
        const result = await managedWorktreeService.mergeWorktree({
          projectId,
          path: worktreePath,
        });
        if (result.ok) {
          return { ok: true as const };
        }
        return {
          ok: false as const,
          message: result.error.detail
            ? `${result.error.code}：${result.error.detail}`
            : String(result.error.code),
          ...(result.error.code === "merge-conflict" ? { conflict: true } : {}),
          ...(result.conflictFiles?.length ? { conflictFiles: result.conflictFiles } : {}),
        };
      } catch (thrown) {
        return {
          ok: false as const,
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    [managedWorktreeService],
  );

  /** v7.2 WT-AIMERGE-01：合并冲突「让 AI 合并」——startAiMerge 在隔离合并现场创建 AI
   *  会话解冲突并提交（Host 内存记录）；现场推进目标分支（完成合入）沿用 worktree
   *  管理既有编排（会话状态行胶囊 / 工作树管理），审查中心只负责发起。 */
  const startAiMerge = useCallback(
    async (
      projectId: string,
      worktreePath: string,
      targetBranch: string,
      prompt?: string,
    ): Promise<{ ok: true } | { ok: false; message: string }> => {
      if (!managedWorktreeService) {
        return { ok: false as const, message: "当前 Host 未提供受管 worktree 服务" };
      }
      try {
        const result = await managedWorktreeService.startAiMerge({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          projectId,
          worktreePath,
          targetBranch,
          ...(prompt?.trim() ? { prompt: prompt.trim() } : { prompt: null }),
        });
        if (result.ok) {
          return { ok: true as const };
        }
        return {
          ok: false as const,
          message: result.error.detail
            ? `${result.error.code}：${result.error.detail}`
            : String(result.error.code),
        };
      } catch (thrown) {
        return {
          ok: false as const,
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    [managedWorktreeService, workspaceIdentity, workspacePath],
  );

  return {
    available: Boolean(managedWorktreeService),
    projects,
    loadProjects,
    worktreesByProject,
    loadingProjects,
    loadProjectWorktrees,
    mergeWorktree,
    startAiMerge,
  };
}
