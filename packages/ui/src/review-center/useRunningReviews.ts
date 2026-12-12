// CR 进度实时徽章（docs/git/code-review-menu-design.md §7.4 进度可见）。
// 评审会话是后台会话：运行相位以会话运行时 store（taskRuntimeByTaskId）为单一事实源，
// 与任务列表同一数据链路，事件驱动零轮询；按仓库视图据此在仓库卡 / MR 行显示「评审中」。
import { useMemo } from "react";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import { pullRequestRepoKey, type ReviewRecord } from "./contract.js";
import type { ReviewRepoGroup } from "./reviewCenterModel.js";

/** 视为「进行中」的运行时相位；completed / failed / idle / 缺失（非本应用运行期创建）都不算。 */
export const ACTIVE_SESSION_STATUSES: ReadonlySet<string> = new Set([
  "creating",
  "notReady",
  "restoring",
  "ready",
  "streaming",
]);

/**
 * 会话结束后的结果（§8.7 修复推进与自动修复派发的判定）；仍在运行或结果未知时返回 null。
 * 运行态缺失或 idle（重启后、非本应用运行期创建）时退回任务持久化状态——它记录最后一次 prompt 的结果。
 */
export function readSessionOutcome(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  sessionId: string,
): "completed" | "failed" | null {
  const state = useZCodeSessionStore
    .getState()
    .getWorkspaceState(workspacePath, workspaceIdentity);
  let status = state.taskRuntimeByTaskId[sessionId]?.status;
  let persisted = state.taskListCache?.find((task) => task.taskId === sessionId)?.status;
  // 修复会话可能建在别的 workspace（跨仓库评审）：当前 workspace 查不到时到全部工作区桶里找。
  if (status === undefined && persisted === undefined) {
    for (const bucket of Object.values(useZCodeSessionStore.getState().workspaces)) {
      status = bucket.taskRuntimeByTaskId[sessionId]?.status;
      persisted = bucket.taskListCache?.find((task) => task.taskId === sessionId)?.status;
      if (status !== undefined || persisted !== undefined) break;
    }
  }
  if (status !== undefined && ACTIVE_SESSION_STATUSES.has(status)) {
    return null;
  }
  if (status === "completed" || status === "failed") {
    return status;
  }
  if (persisted === "completed") return "completed";
  return persisted === "error" ? "failed" : null;
}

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
      if (status && ACTIVE_SESSION_STATUSES.has(status)) {
        running.add(record.sessionId);
      }
    }
    return running;
  }, [taskRuntimeByTaskId, records]);
}

/**
 * 归属某张仓库卡的运行中评审数（本地按 repoRoot，远程/外部按身份键；
 * 分账 §3.1c：origin=session 的记录归会话 tab，不计入仓库卡）。
 */
export function countRunningForGroup(
  records: ReviewRecord[],
  runningSessionIds: ReadonlySet<string>,
  group: ReviewRepoGroup,
): number {
  return records
    .filter((record) => record.origin !== "session")
    .filter((record) => {
      if (!runningSessionIds.has(record.sessionId)) return false;
      const firstRepoRoot = record.repos[0]?.repoRoot;
      if (group.kind === "local" && group.repoRoot) {
        return firstRepoRoot === group.repoRoot;
      }
      return Boolean(group.identity && firstRepoRoot === pullRequestRepoKey(group.identity));
    }).length;
}
