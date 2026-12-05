// worktree 合并编排（WT-AIMERGE-01，docs/git/code-review-menu-design.md §3.1b）。
// 项目列表卡与详情合并条同一套编排：成功刷新、冲突二选一弹窗（放弃 / AI 合并）。
// 从 ReviewCenterPage 拆出（架构门禁 max-file-lines：原文件超 800 行上限）；
// 冲突现场与 pending 状态归本 hook 所有，页面只消费状态与回调渲染弹窗。
import { useCallback, useState } from "react";
import type { ReviewWorktreeItem } from "./useReviewWorktrees.js";
import type { ReviewObject } from "./reviewCenterModel.js";

/** 合并冲突弹层的现场信息（本 hook 持有，容器只渲染）。 */
export interface MergeConflictState {
  item: ReviewWorktreeItem;
  branchName: string;
  targetBranch: string;
  conflictFiles?: string[];
}

type MergeWorktreeFn = (
  projectId: string,
  worktreePath: string,
) => Promise<
  | { ok: true }
  | { ok: false; message: string; conflict?: boolean; conflictFiles?: string[] }
>;

type StartAiMergeFn = (
  projectId: string,
  worktreePath: string,
  targetBranch: string,
  prompt?: string,
) => Promise<{ ok: true } | { ok: false; message: string }>;

export function useWorktreeMerge(params: {
  mergeWorktree: MergeWorktreeFn;
  startAiMerge: StartAiMergeFn;
  loadProjectWorktrees: (projectId: string) => Promise<void>;
  refreshCenter: () => Promise<void>;
  setNotice: (message: string) => void;
  /** 详情合并条入口反查：详情对象 → 项目列表条目（命中即复用列表编排）。 */
  activeWorktreeItems: ReviewWorktreeItem[];
  selectedWorktreeProjectId: string | null;
  /** 列表快照缺失时按对象路径反查所属项目。 */
  worktreeProjectIdOf: (worktreePath: string) => string | null;
}) {
  const {
    mergeWorktree,
    startAiMerge,
    loadProjectWorktrees,
    refreshCenter,
    setNotice,
    activeWorktreeItems,
    selectedWorktreeProjectId,
    worktreeProjectIdOf,
  } = params;
  // 合并冲突二选一（WT-AIMERGE-01）：冲突现场信息 + 各类合并进行中的 pending 标记。
  const [mergeConflict, setMergeConflict] = useState<MergeConflictState | null>(null);
  const [mergePendingPath, setMergePendingPath] = useState<string | null>(null);
  const [worktreeMergePending, setWorktreeMergePending] = useState(false);

  /** worktree 合并（项目列表卡入口）：冲突弹二选一，成功刷新列表。 */
  const runWorktreeMerge = useCallback(
    async (item: ReviewWorktreeItem) => {
      setMergePendingPath(item.path);
      try {
        const result = await mergeWorktree(item.projectId, item.path);
        if (result.ok) {
          setNotice("合并完成（worktree 保留，按 worktree 管理规则自行删除）");
          await loadProjectWorktrees(item.projectId);
          await refreshCenter();
          return;
        }
        if (result.conflict) {
          // WT-AIMERGE-01：冲突二选一弹窗（放弃 / 让 AI 合并）。
          setMergeConflict({
            item,
            branchName: item.branchName ?? item.bucket,
            targetBranch: item.mergeTargetBranch ?? "main",
            ...(result.conflictFiles?.length ? { conflictFiles: result.conflictFiles } : {}),
          });
          return;
        }
        setNotice(`合并失败：${result.message}`);
      } finally {
        setMergePendingPath(null);
      }
    },
    [loadProjectWorktrees, mergeWorktree, refreshCenter, setNotice],
  );

  /** 详情合并条入口：优先命中项目列表里的条目；列表快照缺失时按对象反查项目回退同一编排。
   *  冲突结构化返回 → 二选一弹窗（WT-AIMERGE-01）。 */
  const mergeWorktreeFromDetail = useCallback(
    (obj: Extract<ReviewObject, { kind: "worktree" }>) => {
      const item = activeWorktreeItems.find((candidate) => candidate.path === obj.worktreePath);
      if (item) {
        setWorktreeMergePending(true);
        void runWorktreeMerge(item).finally(() => setWorktreeMergePending(false));
        return;
      }
      const fallbackProjectId = worktreeProjectIdOf(obj.worktreePath);
      if (!fallbackProjectId) {
        setNotice("未找到该 worktree 所属项目，无法合并");
        return;
      }
      setWorktreeMergePending(true);
      void mergeWorktree(fallbackProjectId, obj.worktreePath)
        .then(async (result) => {
          if (result.ok) {
            setNotice("合并完成（worktree 保留，按 worktree 管理规则自行删除）");
            if (selectedWorktreeProjectId) {
              await loadProjectWorktrees(selectedWorktreeProjectId);
            }
            await refreshCenter();
            return;
          }
          if (result.conflict) {
            setMergeConflict({
              item: {
                projectId: fallbackProjectId,
                path: obj.worktreePath,
                sourceRoot: obj.sourceRepoRoot ?? "",
                bucket: "",
                branchName: obj.branch ?? null,
                dirty: null,
                mergeTargetBranch: obj.baseRef,
                ahead: 1,
              },
              branchName: obj.branch ?? obj.name,
              targetBranch: obj.baseRef,
            });
            return;
          }
          setNotice(`合并失败：${result.message}`);
        })
        .finally(() => setWorktreeMergePending(false));
    },
    [
      activeWorktreeItems,
      loadProjectWorktrees,
      mergeWorktree,
      refreshCenter,
      runWorktreeMerge,
      selectedWorktreeProjectId,
      setNotice,
      worktreeProjectIdOf,
    ],
  );

  /** 放弃合并：退出弹窗，worktree 原样保留（用户自行处理冲突分支）。 */
  const abortMerge = useCallback(() => {
    setMergeConflict(null);
    setNotice("已放弃合并；worktree 未做任何改动");
  }, [setNotice]);

  /** 让 AI 合并：在隔离合并现场创建 AI 会话解冲突；启动结果经 notice 呈现。 */
  const runAiMerge = useCallback(
    (prompt: string) => {
      const item = mergeConflict?.item;
      const targetBranch = mergeConflict?.targetBranch;
      if (!item || !targetBranch) return;
      setMergePendingPath(item.path);
      void startAiMerge(item.projectId, item.path, targetBranch, prompt)
        .then((result) => {
          setMergeConflict(null);
          if (result.ok) {
            setNotice("AI 合并已启动：在隔离合并现场新开窗口解决冲突，完成后经会话状态行胶囊「完成合入」");
            if (item.projectId) void loadProjectWorktrees(item.projectId);
          } else {
            setNotice(`AI 合并启动失败：${result.message}`);
          }
        })
        .finally(() => setMergePendingPath(null));
    },
    [loadProjectWorktrees, mergeConflict, setNotice, startAiMerge],
  );

  const closeMergeConflict = useCallback(() => setMergeConflict(null), []);

  return {
    mergeConflict,
    mergePendingPath,
    worktreeMergePending,
    runWorktreeMerge,
    mergeWorktreeFromDetail,
    abortMerge,
    runAiMerge,
    closeMergeConflict,
  };
}

/** 合并编排容器形状（页面装配用）。 */
export type UseWorktreeMergeResult = ReturnType<typeof useWorktreeMerge>;
