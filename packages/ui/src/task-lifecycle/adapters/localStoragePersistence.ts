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

// CR F6：audit 条目逐条校验形状，损坏条目丢弃而非原样落盘再传播。
function sanitizeAudit(raw: unknown): TaskLifecycleRecord["audit"] {
  if (!Array.isArray(raw)) return [];
  const entries: TaskLifecycleRecord["audit"] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.action !== "string" ||
      !isStatus(entry.from) ||
      !isStatus(entry.to) ||
      typeof entry.at !== "number"
    ) {
      continue;
    }
    entries.push({
      action: entry.action as TaskLifecycleRecord["audit"][number]["action"],
      from: entry.from,
      to: entry.to,
      at: entry.at,
      ...(typeof entry.note === "string" ? { note: entry.note } : {}),
    });
  }
  return entries.slice(-50);
}

function sanitizeRecords(raw: unknown): Record<string, TaskLifecycleRecord> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const records: Record<string, TaskLifecycleRecord> = {};
  for (const [taskId, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null) continue;
    const candidate = value as Partial<TaskLifecycleRecord>;
    if (!isStatus(candidate.status)) continue;
    const archivedFrom =
      candidate.archivedFrom === "completed" || candidate.archivedFrom === "cancelled"
        ? candidate.archivedFrom
        : undefined;
    // CR F6：archived 记录的 archivedFrom 损坏时整条丢弃——否则 restore 会静默
    // 回落 completed，把原本 cancelled 的档案篡改完成态。
    if (candidate.status === "archived" && !archivedFrom) continue;
    records[taskId] = {
      status: candidate.status,
      updatedAt: typeof candidate.updatedAt === "number" ? candidate.updatedAt : 0,
      audit: sanitizeAudit(candidate.audit),
      ...(typeof candidate.blockReason === "string" &&
      (TASK_LIFECYCLE_BLOCK_REASONS as readonly string[]).includes(candidate.blockReason)
        ? { blockReason: candidate.blockReason as TaskLifecycleBlockReason }
        : {}),
      ...(typeof candidate.blockNote === "string" && candidate.blockNote
        ? { blockNote: candidate.blockNote }
        : {}),
      ...(archivedFrom ? { archivedFrom } : {}),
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
