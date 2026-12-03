/**
 * task-lifecycle 标准调用示例：Shell 挂页面、页面经 hook 迁移。
 */
import type { TaskLifecycleTransitionInput, TaskStatusPageProps } from "./contract.js";

export function exampleTaskStatusPageProps(): TaskStatusPageProps {
  return {
    workspacePath: "/workspace/demo",
    onOpenTask: (taskId) => {
      // Shell 提供的回到对话入口；扩展自身不持有导航状态。
      void taskId;
    },
  };
}

export function exampleBlockTransition(): TaskLifecycleTransitionInput {
  // block 必须携带分类与非空说明，否则 store 拒绝（missing_reason）。
  return { action: "block", blockReason: "waiting_user", note: "等待用户确认方案" };
}
