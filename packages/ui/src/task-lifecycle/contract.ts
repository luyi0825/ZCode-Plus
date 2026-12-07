// task-lifecycle 公开契约（docs/task-lifecycle/spec.md）。
// 任务状态是扩展功能：附加的业务生命周期状态轴，不写回任何现有任务状态。
// 唯一写入者是 app/taskLifecycleStore；domain 为纯校验；持久化只在 adapters。

/** 7 态业务生命周期；无扩展记录的任务虚拟视为 pending_confirm。 */
export const TASK_LIFECYCLE_STATUSES = [
  "pending_confirm",
  "in_progress",
  "blocked",
  "in_review",
  "completed",
  "cancelled",
  "archived",
] as const;
export type TaskLifecycleStatus = (typeof TASK_LIFECYCLE_STATUSES)[number];

/** 阻塞原因分类；进入 blocked 必须携带分类与非空说明。 */
export const TASK_LIFECYCLE_BLOCK_REASONS = [
  "waiting_user",
  "waiting_dependency",
  "execution_error",
  "interrupted",
] as const;
export type TaskLifecycleBlockReason = (typeof TASK_LIFECYCLE_BLOCK_REASONS)[number];

/** 人工动作集合；合法边见 domain/lifecycleStateMachine 与 spec §1.3。 */
export const TASK_LIFECYCLE_ACTIONS = [
  "accept",
  "block",
  "unblock",
  "submit_review",
  "approve",
  "reject",
  "complete",
  "cancel",
  "archive",
  "restore",
] as const;
export type TaskLifecycleAction = (typeof TASK_LIFECYCLE_ACTIONS)[number];

export interface TaskLifecycleAuditEntry {
  action: TaskLifecycleAction;
  from: TaskLifecycleStatus;
  to: TaskLifecycleStatus;
  at: number;
  note?: string;
}

export interface TaskLifecycleRecord {
  status: TaskLifecycleStatus;
  /** 仅 blocked 态携带。 */
  blockReason?: TaskLifecycleBlockReason;
  blockNote?: string;
  /** 仅 archived 态携带；restore 回到该状态。 */
  archivedFrom?: "completed" | "cancelled";
  updatedAt: number;
  /** 最近 50 条迁移留痕。 */
  audit: TaskLifecycleAuditEntry[];
}

export interface TaskLifecycleTransitionInput {
  action: TaskLifecycleAction;
  /** block 必填分类。 */
  blockReason?: TaskLifecycleBlockReason;
  /** block/reject/cancel 必填非空说明。 */
  note?: string;
}

export type TaskLifecycleTransitionResult =
  | { ok: true; record: TaskLifecycleRecord }
  | { ok: false; reason: "invalid_transition" | "missing_reason" };

/** 跨项目筛选时打开任务必须携带任务自身的 workspace 身份，不能按页面当前工作区路由。 */
export interface TaskLifecycleTaskRef {
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

/** 页面 props：任务行只读来自侧栏同源项目树；onOpenTask 回到对话打开任务。 */
export interface TaskStatusPageProps {
  workspacePath: string;
  workspaceIdentity?: string;
  onOpenTask?: (task: TaskLifecycleTaskRef) => void;
}
