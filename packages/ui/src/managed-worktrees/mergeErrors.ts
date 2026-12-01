// 受管 worktree 合并错误的结构化文案（docs/git/worktree.md §3.13、§3.14）。
// 管理弹窗与合并对话框共用；只按结构化 code（及 in-use 的 detail）选择文案，不解析 git 原始报错。
import type { ManagedWorktreeError } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export interface RowError {
  message: string;
  detail?: string;
}

type ZCodeIntl = ReturnType<typeof useZCodeIntl>["intl"];

export function describeMergeError(intl: ZCodeIntl, error: ManagedWorktreeError): RowError {
  const msg = (id: string) => intl.formatMessage({ id: `git.managedWorktree.dialog.${id}` });
  if (error.code === "merge-dirty") return { message: msg("error.mergeDirty") };
  if (error.code === "merge-target-dirty") return { message: msg("error.mergeTargetDirty") };
  if (error.code === "merge-target-detached")
    return { message: msg("error.mergeTargetDetached") };
  if (error.code === "merge-nothing") return { message: msg("error.mergeNothing") };
  if (error.code === "merge-conflict")
    return { message: msg("error.mergeConflict"), detail: error.detail };
  if (error.code === "merge-branch-checked-out")
    return { message: msg("error.branchCheckedOut"), detail: error.detail };
  return { message: msg("error.generic"), detail: error.detail || error.code };
}
