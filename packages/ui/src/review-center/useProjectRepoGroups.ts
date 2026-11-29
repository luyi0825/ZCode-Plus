import { useCallback, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

/**
 * 按项目视图的数据面（docs/git/code-review-menu-design.md §3.1）：
 * 项目 roots 逐个探测 git，非 git 目录保留（结构同构、仅少 Git 功能，PROJ-02）。
 * 与 useReviewCenter 的仓库集合（本地探测 + 远程注册表）分开加载，互不阻塞。
 */

/** 按项目目录卡；非 git 目录 isRepository=false 仍展示。 */
export interface ProjectRepoDir {
  rootPath: string;
  name: string;
  isRepository: boolean;
  repoRoot?: string;
  workspaceInRepoPath?: string;
  isDirty?: boolean;
}

export interface ReviewProjectGroup {
  hostId: string;
  projectId: string;
  name: string;
  dirs: ProjectRepoDir[];
}

function dirName(rootPath: string): string {
  const parts = rootPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? rootPath;
}

export function useProjectRepoGroups(): {
  projectGroups: ReviewProjectGroup[];
  loadProjectGroups: () => Promise<void>;
} {
  const { projectService, gitService } = useServices();
  const [projectGroups, setProjectGroups] = useState<ReviewProjectGroup[]>([]);

  const loadProjectGroups = useCallback(async () => {
    if (!projectService || !gitService) return;
    try {
      const projects = await projectService.readProjects();
      const groups: ReviewProjectGroup[] = [];
      for (const project of projects) {
        // v1 只做本地项目（远程 Host 项目走项目内连接，评审 §2.2 不在本轮范围）。
        if (project.deleted || project.hostId !== "local") continue;
        const dirs: ProjectRepoDir[] = [];
        const seenRepoRoots = new Set<string>();
        for (const root of project.roots) {
          try {
            const summary = await gitService.getRepositorySummary({ workspacePath: root.rootPath });
            // 同仓库多 root 去重（§2 铁律 2）；非 git 目录保留展示。
            if (summary.isRepository && seenRepoRoots.has(summary.repoRoot)) continue;
            if (summary.isRepository) seenRepoRoots.add(summary.repoRoot);
            dirs.push({
              rootPath: root.rootPath,
              name: dirName(root.rootPath),
              isRepository: summary.isRepository,
              ...(summary.isRepository
                ? {
                    repoRoot: summary.repoRoot,
                    workspaceInRepoPath: summary.workspaceInRepoPath,
                    isDirty: summary.isDirty,
                  }
                : {}),
            });
          } catch {
            dirs.push({
              rootPath: root.rootPath,
              name: dirName(root.rootPath),
              isRepository: false,
            });
          }
        }
        groups.push({ hostId: project.hostId, projectId: project.id, name: project.name, dirs });
      }
      setProjectGroups(groups);
    } catch (thrown) {
      logger.warn("[review-center] 项目目录探测失败", { error: String(thrown) });
    }
  }, [gitService, projectService]);

  return { projectGroups, loadProjectGroups };
}
