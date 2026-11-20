// adapters 层：扩展自有 localStorage 持久化（spec §1.7）。
// 损坏/缺失回退 null；写入失败静默吞掉——扩展持久化不得影响主功能。
import type { TaskLifecyclePersistencePort } from "../app/taskLifecycleStore.js";
import {
  TASK_LIFECYCLE_BLOCK_REASONS,
  TASK_LIFECYCLE_STATUSES,
  type TaskLifecycleBlockReason,
  type TaskLifecycleRecord,
  type TaskLifecycleStatus,
} from "../contract.js";

const STORAGE_PREFIX = "zcode.task-lifecycle.v1:";

function isStatus(value: unknown): value is TaskLifecycleStatus {
  return (
    typeof value === "string" && (TASK_LIFECYCLE_STATUSES as readonly string[]).includes(value)
  );
}

function sanitizeRecords(raw: unknown): Record<string, TaskLifecycleRecord> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const records: Record<string, TaskLifecycleRecord> = {};
  for (const [taskId, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null) continue;
    const candidate = value as Partial<TaskLifecycleRecord>;
    if (!isStatus(candidate.status)) continue;
    records[taskId] = {
      status: candidate.status,
      updatedAt: typeof candidate.updatedAt === "number" ? candidate.updatedAt : 0,
      audit: Array.isArray(candidate.audit) ? candidate.audit.slice(-50) : [],
      ...(typeof candidate.blockReason === "string" &&
      (TASK_LIFECYCLE_BLOCK_REASONS as readonly string[]).includes(candidate.blockReason)
        ? { blockReason: candidate.blockReason as TaskLifecycleBlockReason }
        : {}),
      ...(candidate.blockNote ? { blockNote: candidate.blockNote } : {}),
      ...(candidate.archivedFrom === "completed" || candidate.archivedFrom === "cancelled"
        ? { archivedFrom: candidate.archivedFrom }
        : {}),
    };
  }
  return records;
}

export const localStorageTaskLifecyclePersistence: TaskLifecyclePersistencePort = {
  load(workspaceKey) {
    try {
      if (typeof localStorage === "undefined") return null;
      const raw = localStorage.getItem(STORAGE_PREFIX + workspaceKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return null;
      const envelope = parsed as { version?: unknown; records?: unknown };
      if (envelope.version !== 1) return null;
      return sanitizeRecords(envelope.records);
    } catch {
      return null;
    }
  },
  save(workspaceKey, records) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(STORAGE_PREFIX + workspaceKey, JSON.stringify({ version: 1, records }));
    } catch {
      // 配额/隐私模式等写入失败：扩展状态仅本次会话可见，不抛错。
    }
  },
};
