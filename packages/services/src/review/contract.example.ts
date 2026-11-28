/**
 * review 标准调用示例：agent 靠模仿写代码，这里放的就是该模仿的那份。
 */
import type { IReviewScopeService, ProjectRootsPort } from "./contract.js";
import type { IGitService } from "../git/git.js";
import { createReviewScopeService } from "./reviewScope.js";

export async function exampleReview(
  gitService: IGitService,
  getProjectRoots: ProjectRootsPort,
): Promise<void> {
  const reviewScopeService: IReviewScopeService = createReviewScopeService({
    gitService,
    getProjectRoots,
  });

  // 1. 选作用域时先取范围计数（§4.1：范围计数必须在确认前可见），只探测归属与 isDirty。
  const preview = await reviewScopeService.preview({
    scope: { kind: "project", hostId: "local", projectId: "p1" },
  });
  if (preview.withChanges === 0) {
    // 零变更不空跑（SCOPE-08）：入口禁用，不创建评审会话。
    return;
  }

  // 2. 确认后解析出评审计划：单仓库失败只标 failed，不中断整批（SCOPE-10）。
  const plan = await reviewScopeService.resolve({
    scope: { kind: "project", hostId: "local", projectId: "p1" },
    sourceId: "unstaged",
  });
  for (const skipped of plan.skippedRoots) {
    // 非仓库 root 跳过要留痕（SCOPE-03），UI 以灰字展示而不是静默消失。
    void skipped;
  }
}
