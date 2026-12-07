// task-lifecycle 公开入口：Shell 只消费页面与契约类型。
export { TaskStatusPage } from "./components/TaskStatusPage.js";
export {
  TASK_LIFECYCLE_ACTIONS,
  TASK_LIFECYCLE_BLOCK_REASONS,
  TASK_LIFECYCLE_STATUSES,
  type TaskLifecycleAction,
  type TaskLifecycleAuditEntry,
  type TaskLifecycleBlockReason,
  type TaskLifecycleRecord,
  type TaskLifecycleStatus,
  type TaskLifecycleTransitionInput,
  type TaskLifecycleTransitionResult,
  type TaskStatusPageProps,
} from "./contract.js";
