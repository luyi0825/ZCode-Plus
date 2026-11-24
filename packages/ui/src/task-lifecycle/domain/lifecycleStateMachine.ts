// 纯状态机（domain 层，无 IO）：迁移表与守卫的唯一裁决处。
// 规格：docs/task-lifecycle/spec.md §1。非法迁移拒绝，不覆盖。
import type {
  TaskLifecycleAction,
  TaskLifecycleRecord,
  TaskLifecycleStatus,
  TaskLifecycleTransitionInput,
  TaskLifecycleTransitionResult,
} from "../contract.js";

const AUDIT_LIMIT = 50;

/** 运行时证据（meta.status）：只作派生输入，不是生命周期事实。 */
export type TaskRuntimeHint = "running" | "completed" | "error" | undefined;

/**
 * 无人工记录时按运行时证据派生初始态（2026-11-20 用户预期：AI 做完=待审核）：
 * completed→in_review；running→in_progress；error→blocked（原因视为 execution_error）；
 * 无结果→pending_confirm。派生只影响展示与首次迁移的 from，不自动写存储；
 * 人工记录一旦存在始终优先。
 */
export function deriveInitialLifecycleStatus(runtime: TaskRuntimeHint): TaskLifecycleStatus {
  switch (runtime) {
    case "running":
      return "in_progress";
    case "completed":
      return "in_review";
    case "error":
      return "blocked";
    default:
      return "pending_confirm";
  }
}

/** 人工记录优先；无记录时按运行时证据派生。 */
export function resolveLifecycleStatus(
  record: TaskLifecycleRecord | null | undefined,
  runtime?: TaskRuntimeHint,
): TaskLifecycleStatus {
  return record?.status ?? deriveInitialLifecycleStatus(runtime);
}

const TRANSITIONS: Record<
  TaskLifecycleAction,
  { from: readonly TaskLifecycleStatus[]; to: TaskLifecycleStatus | "archivedFrom" }
> = {
  accept: { from: ["pending_confirm"], to: "in_progress" },
  block: { from: ["in_progress"], to: "blocked" },
  unblock: { from: ["blocked"], to: "in_progress" },
  submit_review: { from: ["in_progress"], to: "in_review" },
  approve: { from: ["in_review"], to: "completed" },
  reject: { from: ["in_review"], to: "in_progress" },
  complete: { from: ["in_progress"], to: "completed" },
  cancel: {
    from: ["pending_confirm", "in_progress", "blocked", "in_review"],
    to: "cancelled",
  },
  archive: { from: ["completed", "cancelled"], to: "archived" },
  restore: { from: ["archived"], to: "archivedFrom" },
};

/** 当前状态下允许的人工动作；页面据此渲染操作菜单。 */
export function getAllowedActions(status: TaskLifecycleStatus): TaskLifecycleAction[] {
  return (Object.keys(TRANSITIONS) as TaskLifecycleAction[]).filter((action) =>
    TRANSITIONS[action].from.includes(status),
  );
}

function requiresNote(action: TaskLifecycleAction): boolean {
  return action === "block" || action === "reject" || action === "cancel";
}

/**
 * 应用一次迁移：expectedFrom 前置校验 + 必填说明守卫。
 * 幂等性由调用方保证（同一动作在状态已变化后再次提交会命中 invalid_transition）。
 */
export function applyLifecycleTransition(
  current: TaskLifecycleRecord | null | undefined,
  input: TaskLifecycleTransitionInput,
  now: number,
): TaskLifecycleTransitionResult {
  const from = resolveLifecycleStatus(current);
  const rule = TRANSITIONS[input.action];
  if (!rule.from.includes(from)) {
    return { ok: false, reason: "invalid_transition" };
  }
  const note = input.note?.trim() || undefined;
  if (requiresNote(input.action) && !note) {
    return { ok: false, reason: "missing_reason" };
  }
  if (input.action === "block" && !input.blockReason) {
    return { ok: false, reason: "missing_reason" };
  }

  const to: TaskLifecycleStatus =
    rule.to === "archivedFrom" ? (current?.archivedFrom ?? "completed") : rule.to;

  const record: TaskLifecycleRecord = {
    status: to,
    updatedAt: now,
    audit: [
      ...(current?.audit ?? []),
      { action: input.action, from, to, at: now, ...(note ? { note } : {}) },
    ].slice(-AUDIT_LIMIT),
    ...(input.action === "block" && input.blockReason
      ? { blockReason: input.blockReason, blockNote: note }
      : {}),
    // 离开 blocked 时清掉阻塞原因，避免恢复后残留旧原因；cancel 可从 blocked 发起，
    // 同样清理（CR F7：contract 约定仅 blocked 态携带阻塞字段）。
    ...(input.action === "unblock" || input.action === "cancel"
      ? { blockReason: undefined, blockNote: undefined }
      : {}),
    ...(input.action === "archive" && (from === "completed" || from === "cancelled")
      ? { archivedFrom: from }
      : {}),
    ...(input.action === "restore" ? { archivedFrom: undefined } : {}),
  };
  return { ok: true, record };
}
