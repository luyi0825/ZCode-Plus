// worktree 相关错误的本地化：只按结构化 code 选择文案，不解析 git 原始报错文本。
import type { ManagedWorktreeError } from "@zcode/shared";
import type { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { RowError } from "./mergeErrors.js";

type ZCodeIntl = ReturnType<typeof useZCodeIntl>["intl"];

/** Host 抛出的错误前缀：任务行守卫 `project.worktree-*` 与编排服务 `worktree.*`。 */
const ERROR_PREFIXES = ["project.worktree-", "worktree."];
const KNOWN_CODES = new Set([
  "not-repository",
  "invalid-start-ref",
  "start-ref-missing-subdir",
  "bucket-exhausted",
  "worktree-dirty",
  "worktree-in-use",
  "not-managed",
  "local-only",
  "git-failed",
  "task-immovable",
  "unsupported-agent",
  "copy-failed",
  "session-failed",
  "carry-failed",
  "session-close-failed",
  "command-unconfirmed",
  "removing",
]);

/** 把 Host 抛出的 `project.worktree-<code>` 或结构化 code 映射为本地化提示。 */
export function formatManagedWorktreeError(intl: ZCodeIntl, error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const prefix = ERROR_PREFIXES.find((item) => message.startsWith(item));
  const code = prefix ? message.slice(prefix.length) : message;
  return KNOWN_CODES.has(code)
    ? intl.formatMessage({ id: `git.managedWorktree.error.${code}` })
    : intl.formatMessage({ id: "git.managedWorktree.error.generic" });
}

/**
 * 删除 worktree 被拒绝时的结构化文案（docs/git/worktree.md §3.11）。管理弹窗与会话状态行
 * worktree 胶囊共用同一条 removeWorktree 服务路径与同一份文案；从 ManagedWorktreesDialog
 * 单源化到此（2026-12-03，§3.13 胶囊入口新增删除项）。
 */
export function describeRemoveWorktreeError(
  intl: ZCodeIntl,
  error: ManagedWorktreeError,
): RowError {
  const msg = (id: string) => intl.formatMessage({ id: `git.managedWorktree.dialog.${id}` });
  if (error.code === "worktree-dirty") return { message: msg("error.dirty") };
  if (error.code === "worktree-in-use") {
    if (error.detail === "running") return { message: msg("error.running") };
    if (error.detail === "terminal") return { message: msg("error.terminal") };
    if (error.detail === "creating") return { message: msg("error.creating") };
    if (error.detail === "tasks") return { message: msg("error.tasks") };
    if (error.detail === "removing") return { message: msg("error.removing") };
  }
  if (error.code === "session-close-failed") return { message: msg("error.sessionClose") };
  return { message: msg("error.generic"), detail: error.detail || error.code };
}
