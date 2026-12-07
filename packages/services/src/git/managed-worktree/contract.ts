import type {
  CreateManagedWorktreeRequest,
  CreateManagedWorktreeResult,
  ListManagedWorktreesRequest,
  ListManagedWorktreesResult,
  ManagedWorktreeError,
  ManagedWorktreeMergeStatus,
  ManagedWorktreeMergeTarget,
  ManagedWorktreeStartRefs,
  MergeManagedWorktreeResult,
  PruneWorktreesRequest,
  RemoveManagedWorktreeRequest,
  RemoveManagedWorktreeResult,
} from "@zcode/shared";

/** 一个 worktree 的合并状态投影；null = head 未知（目录缺失等，§3.13）。 */
export interface ManagedWorktreeMergeStatusItem {
  path: string;
  status: ManagedWorktreeMergeStatus | null;
}

export interface GitWorktreeCreateOptions {
  /** git 输出与进度行，按到达顺序回调（写入创建记录，§6.2）。 */
  onOutput?: (text: string) => void;
  /** bucket 预留后立即回调 worktree 根目录，供创建记录与中断后的清理使用。 */
  onPathAllocated?: (worktreeRoot: string) => void;
}

/**
 * 受管 worktree 的 Git 端口。唯一事实源是 `git worktree list` + 受管目录布局；
 * 实现不缓存任何副本。任务占用（运行中、终端）检查不在这里，由 Host 编排负责。
 */
export interface GitWorktreeRepo {
  list(request: ListManagedWorktreesRequest): Promise<ListManagedWorktreesResult>;
  create(
    request: CreateManagedWorktreeRequest,
    options?: GitWorktreeCreateOptions,
  ): Promise<CreateManagedWorktreeResult>;
  remove(request: RemoveManagedWorktreeRequest): Promise<RemoveManagedWorktreeResult>;
  prune(request: PruneWorktreesRequest): Promise<void>;
  /** 起点候选：当前 HEAD、本地分支、远端分支（不 fetch）。非仓库返回 null。 */
  listStartRefs(request: { sourcePath: string }): Promise<ManagedWorktreeStartRefs | null>;
  /**
   * worktree 是否有改动或未跟踪文件（与 remove 预检同一判定）；读取失败返回 null。
   * 编排层在卸载会话之前调用，被拒绝的删除不产生副作用（docs/git/worktree.md §8.3）。
   */
  isDirty(worktreeRoot: string): Promise<boolean | null>;
  /** 路径是否位于某个受管 worktree 内；返回 worktree 根与源仓库，否则 null。 */
  resolveManagedWorktree(
    path: string,
  ): Promise<{ worktreeRoot: string; sourceRoot: string } | null>;
  /**
   * 计算一组 worktree 相对主 checkout 当前分支的合并状态（docs/git/worktree.md §3.13）。
   * 只读；head 为 null 的条目返回 null 状态。读取失败的目标字段为 null，不整体报错。
   */
  listMergeStatuses(request: {
    sourcePath: string;
    worktrees: ReadonlyArray<{ path: string; head: string | null }>;
  }): Promise<ManagedWorktreeMergeStatusItem[]>;
  /**
   * 把 worktree 的提交合并回目标分支（docs/git/worktree.md §3.13、§8.4）。
   * targetBranch 缺省/null = 主 checkout 当前检出分支（主 checkout 上 `git merge`）；
   * 指定其他本地分支时该分支必须未被主 checkout 以外的 worktree 检出（plumbing 合并，
   * 不经过任何工作区）。前置检查按 §3.13 表格顺序返回结构化错误；detached 的 worktree
   * 先建 `zcode/wt-<bucket>` 分支引用防止提交被 GC 丢弃。
   */
  mergeIntoBranch(request: {
    sourcePath: string;
    worktreePath: string;
    targetBranch?: string | null;
  }): Promise<MergeManagedWorktreeResult>;
  /** 合并对话框的目标分支候选：本地分支与各自检出位置（§3.13）。非仓库返回 null。 */
  listMergeTargetBranches(request: {
    sourcePath: string;
  }): Promise<ManagedWorktreeMergeTarget[] | null>;
  /**
   * 在合并现场 worktree 中对源 worktree 的 HEAD 执行 `git merge` 制造冲突现场（§3.14）。
   * 先给源 HEAD 打防丢引用（detached 时 zcode/wt-<bucket>）。冲突时现场保留
   * （conflictFiles 列出冲突文件）；竞态下无冲突时 merge 已完成，conflictFiles 为空。
   * 非冲突失败时 abort 清场并返回 git-failed。
   */
  startConflictedMerge(request: {
    mergeWorktreePath: string;
    sourceWorktreePath: string;
  }): Promise<
    { ok: true; sourceHead: string; conflictFiles: string[] } | { ok: false; error: ManagedWorktreeError }
  >;
  /** 合并现场的事实状态（§3.14）：MERGE_HEAD 是否存在（冲突未解完）与 HEAD 的父提交。 */
  readMergeSceneState(request: {
    worktreePath: string;
  }): Promise<{ merging: boolean; parents: string[] } | null>;
  /**
   * 把合并现场 worktree 的 HEAD 合入目标分支（§3.14「完成合入」）：
   * 目标被主 checkout 检出时在主 checkout 上 fast-forward（含重叠检查）；
   * 未检出时 `update-ref`。现场本身的删除由编排层走 removeWorktree。
   */
  applyMergeScene(request: {
    sourcePath: string;
    mergeWorktreePath: string;
    targetBranch: string;
  }): Promise<MergeManagedWorktreeResult>;
}
