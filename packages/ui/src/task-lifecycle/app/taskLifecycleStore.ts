// app 层：生命周期记录的唯一所有者。IO 经注入的 PersistencePort 执行（adapters 实现）。
// 规格：docs/task-lifecycle/spec.md §2。页面只经 adapters hook 读写本 store。
import { create } from "zustand";
import type {
  TaskLifecycleRecord,
  TaskLifecycleStatus,
  TaskLifecycleTransitionInput,
  TaskLifecycleTransitionResult,
} from "../contract.js";
import { applyLifecycleTransition } from "../domain/lifecycleStateMachine.js";

/** 持久化端口：load 损坏/缺失返回 null；save 失败由实现自行吞掉，不影响主功能。 */
export interface TaskLifecyclePersistencePort {
  load(workspaceKey: string): Record<string, TaskLifecycleRecord> | null;
  save(workspaceKey: string, records: Record<string, TaskLifecycleRecord>): void;
}

export interface TaskLifecycleStoreState {
  recordsByWorkspaceKey: Record<string, Record<string, TaskLifecycleRecord>>;
  hydratedWorkspaceKeys: Record<string, true>;
  hydrate(workspaceKey: string): void;
  transition(
    workspaceKey: string,
    taskId: string,
    input: TaskLifecycleTransitionInput,
    /** 无记录时的派生起点；已有记录忽略。 */
    seedStatus?: TaskLifecycleStatus,
  ): TaskLifecycleTransitionResult;
}

export function createTaskLifecycleStore(port: TaskLifecyclePersistencePort) {
  return create<TaskLifecycleStoreState>()((set, get) => ({
    recordsByWorkspaceKey: {},
    hydratedWorkspaceKeys: {},

    hydrate(workspaceKey) {
      if (get().hydratedWorkspaceKeys[workspaceKey]) return;
      const loaded = port.load(workspaceKey) ?? {};
      set((state) => ({
        recordsByWorkspaceKey: {
          ...state.recordsByWorkspaceKey,
          [workspaceKey]: { ...loaded, ...state.recordsByWorkspaceKey[workspaceKey] },
        },
        hydratedWorkspaceKeys: { ...state.hydratedWorkspaceKeys, [workspaceKey]: true },
      }));
    },

    transition(workspaceKey, taskId, input, seedStatus) {
      // 首次写入前同步水合，避免覆盖磁盘上已有记录。
      get().hydrate(workspaceKey);
      const existing = get().recordsByWorkspaceKey[workspaceKey]?.[taskId] ?? null;
      // 无记录时以页面派生态作为迁移起点（from 与审计正确），人工记录始终优先。
      const current =
        existing ?? (seedStatus ? { status: seedStatus, updatedAt: 0, audit: [] } : null);
      const result = applyLifecycleTransition(current, input, Date.now());
      if (!result.ok) return result;
      const nextRecords = {
        ...get().recordsByWorkspaceKey[workspaceKey],
        [taskId]: result.record,
      };
      set((state) => ({
        recordsByWorkspaceKey: {
          ...state.recordsByWorkspaceKey,
          [workspaceKey]: nextRecords,
        },
      }));
      port.save(workspaceKey, nextRecords);
      return result;
    },
  }));
}

export type TaskLifecycleStore = ReturnType<typeof createTaskLifecycleStore>;
