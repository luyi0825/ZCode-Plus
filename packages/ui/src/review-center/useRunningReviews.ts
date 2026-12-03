// CR 进度实时徽章（docs/git/code-review-menu-design.md §7.4 进度可见）。
// 评审会话是后台会话：运行相位以会话运行时 store（taskRuntimeByTaskId）为单一事实源，
// 与任务列表同一数据链路，事件驱动零轮询；按仓库视图据此在仓库卡 / MR 行显示「评审中」。
import { useMemo } from "react";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import type { ReviewRecord } from "./contract.js";

/** 视为「进行中」的运行时相位；completed / failed / idle / 缺失（非本应用运行期创建）都不算。 */
const ACTIVE_STATUSES: ReadonlySet<string> = new Set([
  "creating",
  "notReady",
  "restoring",
  "ready",
  "streaming",
]);

/**
 * 当前运行中的评审会话 id 集合。
 * 选择器只取 taskRuntimeByTaskId 的引用（其余 workspace 状态变化不触发重渲染），
 * 活跃集合在 useMemo 里对记录求值。
 */
export function useRunningReviewSessionIds(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  records: ReviewRecord[];
}): Set<string> {
  const { workspacePath, workspaceIdentity, records } = params;
  const taskRuntimeByTaskId = useZCodeSessionStore((state) =>
    state.getWorkspaceState(workspacePath, workspaceIdentity).taskRuntimeByTaskId,
  );
  return useMemo(() => {
    const running = new Set<string>();
    for (const record of records) {
      const status = taskRuntimeByTaskId[record.sessionId]?.status;
      if (status && ACTIVE_STATUSES.has(status)) {
        running.add(record.sessionId);
      }
    }
    return running;
  }, [taskRuntimeByTaskId, records]);
}
