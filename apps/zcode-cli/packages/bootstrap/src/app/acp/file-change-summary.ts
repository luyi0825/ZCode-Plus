// ACP 轮末文件变更聚合（docs/acp-agent-backend.md §17）：纯函数，只从成功完成工具的
// 入参派生 fragment 级 patch，不读写文件系统；old_string/new_string 是文件片段而非全文。
import { structuredPatch } from "diff";
import type { AcpFileChangeItem, AcpFileChangesPayload, DiffHunk, MessageId } from "@zcode/contracts";
import type { AcpToolRecord } from "./tool-part-persistence.js";

const PATCH_TIMEOUT_MS = 5_000;

function readInputString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

function countHunkLines(hunks: readonly DiffHunk[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions += 1;
      if (line.startsWith("-")) deletions += 1;
    }
  }
  return { additions, deletions };
}

export function collectAcpTurnFileChanges(
  tools: Iterable<AcpToolRecord>,
  messageId: MessageId,
): AcpFileChangesPayload | null {
  const byPath = new Map<string, AcpFileChangeItem>();
  // Map 迭代序 = 工具到达序；同文件多次写入的 hunks 按该序拼接（§17.1）。
  for (const tool of tools) {
    if (!tool.completed) continue;
    const path = readInputString(tool.input, "file_path") ?? readInputString(tool.input, "path");
    if (!path) continue;
    const oldString = readInputString(tool.input, "old_string");
    const newString = readInputString(tool.input, "new_string");
    const content = readInputString(tool.input, "content");
    const isEditFragment = oldString !== undefined && newString !== undefined;
    const before = isEditFragment ? oldString : content !== undefined ? "" : undefined;
    const after = isEditFragment ? newString : content;
    if (before === undefined || after === undefined) continue;
    const hunks =
      structuredPatch(path, path, before, after, undefined, undefined, {
        timeout: PATCH_TIMEOUT_MS,
      })?.hunks ?? [];
    if (hunks.length === 0) continue;
    const stat = countHunkLines(hunks);
    const existing = byPath.get(path);
    if (existing) {
      existing.additions += stat.additions;
      existing.deletions += stat.deletions;
      existing.writeCount += 1;
      existing.patches.push(...hunks);
      if (!existing.toolNames?.includes(tool.title)) {
        existing.toolNames = [...(existing.toolNames ?? []), tool.title];
      }
      continue;
    }
    byPath.set(path, {
      additions: stat.additions,
      deletions: stat.deletions,
      path,
      patches: hunks,
      toolNames: [tool.title],
      writeCount: 1,
    });
  }
  if (byPath.size === 0) return null;
  const items = [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
  return {
    additions: items.reduce((total, item) => total + item.additions, 0),
    deletions: items.reduce((total, item) => total + item.deletions, 0),
    files: items.length,
    items,
    messageId,
  };
}