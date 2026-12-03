// 会话项目候选（docs/git/code-review-menu-design.md §3.1，v7.2 SESSPROJ-01）。
// 从 projectService.readProjects 投影本地项目名 + roots，供发起 / 批量弹窗下拉
// 与会话 tab 按项目归组推导；缺省归属按目标工作区 roots 命中（不猜，未命中回退「其他」）。
import { useCallback, useEffect, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import type { SessionProjectCandidate } from "./SessionPanel.js";
import { SESSION_PROJECT_FALLBACK } from "./SessionPanel.js";

export function useSessionProjectOptions(): {
  options: SessionProjectCandidate[];
  /** 按目标工作区推导缺省会话项目（roots 归一命中；不猜，未命中回退「其他」）。 */
  defaultProjectFor: (targetPath?: string) => string;
} {
  const services = useServices();
  const [options, setOptions] = useState<SessionProjectCandidate[]>([]);
  useEffect(() => {
    if (!services.projectService) return;
    let cancelled = false;
    void services.projectService
      .readProjects()
      .then((projects) => {
        if (cancelled) return;
        setOptions(
          projects
            .filter((project) => !project.deleted)
            .map((project) => ({
              name: project.name,
              rootPaths: project.roots.map((root) => root.rootPath),
            })),
        );
      })
      .catch((thrown: unknown) => {
        logger.warn("[review-center] 会话项目候选读取失败", { error: String(thrown) });
      });
    return () => {
      cancelled = true;
    };
  }, [services.projectService]);

  const defaultProjectFor = useCallback(
    (targetPath?: string): string => {
      if (!targetPath) return SESSION_PROJECT_FALLBACK;
      const normalize = (value: string) => value.replace(/[\\/]+$/, "").toLowerCase();
      const target = normalize(targetPath);
      const hit = options.find((project) =>
        project.rootPaths.some((rootPath) => normalize(rootPath) === target),
      );
      return hit?.name ?? SESSION_PROJECT_FALLBACK;
    },
    [options],
  );

  return { options, defaultProjectFor };
}
