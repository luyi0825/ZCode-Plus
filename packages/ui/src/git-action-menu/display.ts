import type { GitRepositorySummary } from "@zcode/shared";
// 项目类型经本模块 contract 层收口（ui 层不直接依赖 services 实现）。
import type { ProjectRoot, VirtualProject } from "./contract.js";

type GitActionMenuPrimaryActionId = "commit" | "push";

export function canRenderGitActionMenu(options: {
  actionAvailable: boolean;
  commitEnabled: boolean;
  pushEnabled: boolean;
}): boolean {
  // Bugfix: 顶部 Git 操作入口之前把创建分支当作空状态兜底，
  // 导致干净且无需推送的仓库仍显示 Create branch，像是在提示用户必须新建分支。
  // 这里只在存在可执行的 commit / push 工作流时渲染入口，创建分支保留为菜单内的辅助动作。
  return options.actionAvailable && (options.commitEnabled || options.pushEnabled);
}

export function canUseGitActionMenu(
  summary: Pick<GitRepositorySummary, "isGitAvailable" | "isRepository">,
): boolean {
  return summary.isGitAvailable && summary.isRepository;
}

export function resolveGitActionMenuPrimaryAction(options: {
  actionAvailable: boolean;
  commitEnabled: boolean;
  pushEnabled: boolean;
}): GitActionMenuPrimaryActionId | null {
  // 关键业务逻辑：主按钮只承载提交或推送；创建分支保留在下拉菜单里。
  // 这样干净仓库仍可通过菜单创建分支，但不会把“提交或推送”误触发为创建分支。
  if (options.actionAvailable && options.commitEnabled) {
    return "commit";
  }

  if (options.actionAvailable && options.pushEnabled) {
    return "push";
  }

  return null;
}

export function canPushGitBranch(
  summary: Pick<
    GitRepositorySummary,
    "headRefType" | "branchName" | "trackingBranchName" | "ahead"
  >,
): boolean {
  const branchName = summary.branchName?.trim() ?? "";
  if (summary.headRefType !== "branch" || branchName.length === 0) {
    return false;
  }

  return !summary.trackingBranchName || summary.ahead > 0;
}

/** 当前 workspace 所属的本地项目（评审菜单 §4：工作区不属于任何项目时「评审整个项目…」禁用）。 */
export function resolveLocalProjectForWorkspace(
  projects: Pick<VirtualProject, "id" | "hostId" | "name" | "deleted" | "roots">[],
  workspacePath: string,
): { hostId: string; projectId: string; name: string } | null {
  // 评审 v1 只做本地工作区（§2.2 非目标）：远程 host 的项目不参与项目级评审。
  const normalized = workspacePath.replace(/[\\/]+$/, "");
  let best: {
    rootPathLength: number;
    project: Pick<VirtualProject, "id" | "hostId" | "name">;
  } | null = null;
  for (const project of projects) {
    if (project.deleted || project.hostId !== "local") {
      continue;
    }
    for (const root of project.roots as Pick<ProjectRoot, "rootPath">[]) {
      // 统一去掉尾部分隔符再比较，兼容 Windows 反斜杠与尾斜杠抖动。
      const rootPath = root.rootPath.replace(/[\\/]+$/, "");
      if (rootPath === normalized) {
        return { hostId: project.hostId, projectId: project.id, name: project.name };
      }
      const isInsideRoot =
        normalized.startsWith(`${rootPath}/`) || normalized.startsWith(`${rootPath}\\`);
      // workspace 落在项目 root 子目录时取最深匹配 root，避免同级嵌套项目误归属。
      if (isInsideRoot && (!best || rootPath.length > best.rootPathLength)) {
        best = { rootPathLength: rootPath.length, project };
      }
    }
  }
  return best
    ? { hostId: best.project.hostId, projectId: best.project.id, name: best.project.name }
    : null;
}
