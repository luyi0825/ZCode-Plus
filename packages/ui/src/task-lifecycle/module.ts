/**
 * task-lifecycle 模块清单（architecture-governance managed 模块）。
 * 任务状态扩展（docs/task-lifecycle/spec.md）：业务生命周期状态轴。
 * 层序 domain → app → adapters → components；修改 requires 时同步更新 architecture-policy.yaml。
 */
export const taskLifecycleModule = {
  id: "task-lifecycle",
  requires: ["ui", "project-sidebar", "shared"],
  provides: ["task-lifecycle"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
