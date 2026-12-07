// app 层：关注标记的唯一所有者（spec §1.9）。IO 经注入的 PersistencePort 执行。
// 关注是人工标注事实，不是生命周期状态：独立于 taskLifecycleStore，
// 避免给无迁移记录的任务落人工记录、冻结派生态。
import { create } from "zustand";

/** 持久化端口：load 损坏/缺失返回 null；save 失败由实现自行吞掉，不影响主功能。 */
export interface TaskWatchPersistencePort {
  load(workspaceKey: string): Record<string, number> | null;
  save(workspaceKey: string, watched: Record<string, number>): void;
}

export interface TaskWatchStoreState {
  /** taskId → 标星时间戳；未关注任务不在表中。 */
  watchedByWorkspaceKey: Record<string, Record<string, number>>;
  hydratedWorkspaceKeys: Record<string, true>;
  hydrate(workspaceKey: string): void;
  setWatched(workspaceKey: string, taskId: string, watched: boolean): void;
}

export function createTaskWatchStore(port: TaskWatchPersistencePort) {
  return create<TaskWatchStoreState>()((set, get) => ({
    watchedByWorkspaceKey: {},
    hydratedWorkspaceKeys: {},

    hydrate(workspaceKey) {
      if (get().hydratedWorkspaceKeys[workspaceKey]) return;
      const loaded = port.load(workspaceKey) ?? {};
      set((state) => ({
        watchedByWorkspaceKey: {
          ...state.watchedByWorkspaceKey,
          [workspaceKey]: { ...loaded, ...state.watchedByWorkspaceKey[workspaceKey] },
        },
        hydratedWorkspaceKeys: { ...state.hydratedWorkspaceKeys, [workspaceKey]: true },
      }));
    },

    setWatched(workspaceKey, taskId, watched) {
      // 首次写入前同步水合，避免覆盖磁盘上已有标记。
      get().hydrate(workspaceKey);
      const current = get().watchedByWorkspaceKey[workspaceKey] ?? {};
      const next = { ...current };
      if (watched) {
        next[taskId] = Date.now();
      } else {
        delete next[taskId];
      }
      set((state) => ({
        watchedByWorkspaceKey: {
          ...state.watchedByWorkspaceKey,
          [workspaceKey]: next,
        },
      }));
      port.save(workspaceKey, next);
    },
  }));
}

export type TaskWatchStore = ReturnType<typeof createTaskWatchStore>;
