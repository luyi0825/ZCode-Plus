// adapters 层：页面读写关注 store 的唯一 hook（单例 store + localStorage 端口）。
// 与 useTaskLifecycle 相同的按 keys 批量水合模式；签名做 effect 依赖避免重复水合。
import { useCallback, useEffect } from "react";
import { useStore } from "zustand";
import { createTaskWatchStore, type TaskWatchStore } from "../app/taskWatchStore.js";
import { localStorageTaskWatchPersistence } from "./localStorageWatchPersistence.js";

let singleton: TaskWatchStore | null = null;
function getTaskWatchStore(): TaskWatchStore {
  singleton ??= createTaskWatchStore(localStorageTaskWatchPersistence);
  return singleton;
}

export function useTaskWatch(workspaceKeys: readonly string[]): {
  /** taskId → 标星时间；按 workspaceKey 分桶。 */
  watchedByWorkspaceKey: Record<string, Record<string, number>>;
  setWatched(workspaceKey: string, taskId: string, watched: boolean): void;
} {
  const store = getTaskWatchStore();
  // 整表引用稳定（store 不可变更新），避免 selector 每次新建对象触发 getSnapshot 缓存告警。
  const watchedByWorkspaceKey = useStore(store, (state) => state.watchedByWorkspaceKey);
  const keysSignature = JSON.stringify(workspaceKeys);
  useEffect(() => {
    const keys: readonly string[] = JSON.parse(keysSignature);
    for (const key of keys) store.getState().hydrate(key);
  }, [store, keysSignature]);
  const setWatched = useCallback(
    (workspaceKey: string, taskId: string, watched: boolean) =>
      store.getState().setWatched(workspaceKey, taskId, watched),
    [store],
  );
  return { watchedByWorkspaceKey, setWatched };
}
