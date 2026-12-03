// adapters 层：页面读写生命周期 store 的唯一 hook（单例 store + localStorage 端口）。
// 项目维度筛选会同时展示多个 workspace 的任务，故按 keys 批量水合、整表订阅；
// 迁移必须携带任务自身的 workspaceKey，记录隔离不串读。
import { useCallback, useEffect } from "react";
import { useStore } from "zustand";
import { createTaskLifecycleStore, type TaskLifecycleStore } from "../app/taskLifecycleStore.js";
import type {
  TaskLifecycleRecord,
  TaskLifecycleStatus,
  TaskLifecycleTransitionInput,
  TaskLifecycleTransitionResult,
} from "../contract.js";
import { localStorageTaskLifecyclePersistence } from "./localStoragePersistence.js";

let singleton: TaskLifecycleStore | null = null;
function getTaskLifecycleStore(): TaskLifecycleStore {
  singleton ??= createTaskLifecycleStore(localStorageTaskLifecyclePersistence);
  return singleton;
}

export function useTaskLifecycle(workspaceKeys: readonly string[]): {
  recordsByWorkspaceKey: Record<string, Record<string, TaskLifecycleRecord>>;
  transition(
    workspaceKey: string,
    taskId: string,
    input: TaskLifecycleTransitionInput,
    seedStatus?: TaskLifecycleStatus,
  ): TaskLifecycleTransitionResult;
} {
  const store = getTaskLifecycleStore();
  // 整表引用稳定（store 不可变更新），避免 selector 每次新建对象触发 getSnapshot 缓存告警。
  const recordsByWorkspaceKey = useStore(store, (state) => state.recordsByWorkspaceKey);
  // keys 数组每次渲染可能新建，用签名做 effect 依赖，避免重复水合。
  const keysSignature = JSON.stringify(workspaceKeys);
  useEffect(() => {
    const keys: readonly string[] = JSON.parse(keysSignature);
    for (const key of keys) store.getState().hydrate(key);
  }, [store, keysSignature]);
  const transition = useCallback(
    (
      workspaceKey: string,
      taskId: string,
      input: TaskLifecycleTransitionInput,
      seedStatus?: TaskLifecycleStatus,
    ) => store.getState().transition(workspaceKey, taskId, input, seedStatus),
    [store],
  );
  return { recordsByWorkspaceKey, transition };
}
