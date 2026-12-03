// 当前工作区展示筛选的匹配裁决（spec：docs/task-lifecycle/spec.md §5 current 匹配规则）。
// 只用于任务状态页的展示筛选；生命周期记录仍按任务自身 workspaceKey 读写，路由不受影响。
import { remoteHostIdFromWorkspaceIdentity } from "@zcode/shared";

export interface WorkspaceScopeTaskRef {
  workspacePath: string;
  workspaceIdentity?: string;
  hostId: string;
}

// Bug 根因（2026-11-20 晚实测）：独立 Web 握手发布 server-kind identity 后，当前工作区
// key 变为 identity，而存量任务行 workspace_identity=null 仍按 path 键，精确相等把历史
// 任务全部漏掉（默认视图空列表）。修复：key 精确相等优先；仅一侧携带 identity 时按
// 「同 host + 原生路径相等」别名匹配存量 path-keyed 行。两侧都有 identity 而不等＝不同
// 身份；两侧都无 identity 而不等＝不同路径；跨 Host 同路径不匹配（身份隔离不变）。
export function matchesCurrentWorkspaceScope(
  task: WorkspaceScopeTaskRef,
  workspacePath: string,
  workspaceIdentity?: string,
): boolean {
  const currentKey = workspaceIdentity?.trim() || workspacePath;
  const taskKey = task.workspaceIdentity?.trim() || task.workspacePath;
  const currentHost = remoteHostIdFromWorkspaceIdentity(workspaceIdentity ?? "") ?? "local";
  const taskHost =
    task.hostId || (remoteHostIdFromWorkspaceIdentity(task.workspaceIdentity ?? "") ?? "local");
  if (taskKey === currentKey) {
    // 两侧都是 path 键（无 identity）时 path 键不编码 host：跨 Host 同路径的历史行
    // 不得混入当前工作区（身份隔离）；同 host 同路径才匹配。identity 键本身编码 host，
    // 精确相等即同身份，直接放行。
    if (!task.workspaceIdentity?.trim() && !workspaceIdentity?.trim()) {
      return taskHost === currentHost;
    }
    return true;
  }
  if (Boolean(task.workspaceIdentity?.trim()) === Boolean(workspaceIdentity?.trim())) {
    return false;
  }
  return taskHost === currentHost && task.workspacePath === workspacePath;
}
