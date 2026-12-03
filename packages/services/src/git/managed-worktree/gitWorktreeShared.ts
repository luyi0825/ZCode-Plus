// 受管 worktree Git 模块的共享工具：结构化失败、git stderr 摘要与仓库/porcelain 类型。
// 从 gitWorktreeRepo 提出共享（gitWorktreeMerge 也要用）：拆分后两个模块都从这里
// import，避免 gitWorktreeRepo ↔ gitWorktreeMerge 循环依赖。
import type { ManagedWorktreeErrorCode } from "@zcode/shared";
import type { GitCommandExecutionResult } from "../providers/gitCommandProvider.js";

const STDERR_DETAIL_LIMIT = 2_000;

export interface SourceRepository {
  /** sourcePath 所在 checkout 的 toplevel（执行 worktree add 的位置）。 */
  checkoutRoot: string;
  /** 主仓库 toplevel（common dir 的父目录）。 */
  sourceRoot: string;
  /** sourcePath 相对 checkoutRoot 的路径，用于计算 worktree 中的任务 cwd。 */
  relativeCwd: string;
}

export interface PorcelainWorktree {
  path: string;
  head: string | null;
  branchName: string | null;
  prunable: boolean;
  bare: boolean;
}

export function failure(code: ManagedWorktreeErrorCode, detail?: string) {
  return { ok: false as const, error: { code, ...(detail ? { detail } : {}) } };
}

export function stderrDetail(result: GitCommandExecutionResult): string {
  return (result.stderr || result.stdout).trim().slice(0, STDERR_DETAIL_LIMIT);
}
