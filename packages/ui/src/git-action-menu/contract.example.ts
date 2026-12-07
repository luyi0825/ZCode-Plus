/**
 * git-action-menu 标准调用示例：agent 靠模仿写代码，这里放的就是该模仿的那份。
 */
import {
  canPushGitBranch,
  resolveGitActionMenuPrimaryAction,
  resolveLocalProjectForWorkspace,
} from "./display.js";

export function exampleGitActionMenu(input: {
  projects: Parameters<typeof resolveLocalProjectForWorkspace>[0];
  workspacePath: string;
  summary: {
    isGitAvailable: boolean;
    isRepository: boolean;
    isDirty: boolean;
    headRefType: "branch" | "detached";
    branchName: string | null;
    trackingBranchName: string | null;
    ahead: number;
  };
}): void {
  // 1. 主按钮动作：commit 优先，其次 push；都不满足时按钮禁用。
  const primaryAction = resolveGitActionMenuPrimaryAction({
    actionAvailable: input.summary.isGitAvailable && input.summary.isRepository,
    commitEnabled: input.summary.isDirty,
    pushEnabled: canPushGitBranch(input.summary),
  });

  // 2. 评审菜单「评审整个项目…」的启用依据：workspace 必须归属某个本地项目。
  const reviewProject = resolveLocalProjectForWorkspace(input.projects, input.workspacePath);
  void primaryAction;
  void reviewProject;
}
