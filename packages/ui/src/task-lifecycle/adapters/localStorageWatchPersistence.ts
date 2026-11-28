// adapters 层：关注标记自有 localStorage 持久化（spec §1.9）。
// 损坏/缺失回退 null；写入失败静默吞掉——扩展持久化不得影响主功能。
import type { TaskWatchPersistencePort } from "../app/taskWatchStore.js";

const STORAGE_PREFIX = "zcode.task-watch.v1:";

function sanitizeWatched(raw: unknown): Record<string, number> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const watched: Record<string, number> = {};
  for (const [taskId, value] of Object.entries(raw)) {
    // 非法条目丢弃而非整表拒绝，降低部分损坏的影响面。
    if (typeof value === "number" && Number.isFinite(value)) {
      watched[taskId] = value;
    }
  }
  return watched;
}

export const localStorageTaskWatchPersistence: TaskWatchPersistencePort = {
  load(workspaceKey) {
    try {
      if (typeof localStorage === "undefined") return null;
      const raw = localStorage.getItem(STORAGE_PREFIX + workspaceKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return null;
      const envelope = parsed as { version?: unknown; watched?: unknown };
      if (envelope.version !== 1) return null;
      return sanitizeWatched(envelope.watched);
    } catch {
      return null;
    }
  },
  save(workspaceKey, watched) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(STORAGE_PREFIX + workspaceKey, JSON.stringify({ version: 1, watched }));
    } catch {
      // 配额/隐私模式等写入失败：标记仅本次会话可见，不抛错。
    }
  },
};
