/**
 * pull-request 标准调用示例：agent 靠模仿写代码，这里放的就是该模仿的那份。
 */
import type { IPullRequestService } from "./pullRequest.js";

export async function examplePullRequest(pullRequestService: IPullRequestService): Promise<void> {
  // 1. 先探测平台与 CLI 可用性：菜单按它禁用「评审 / 协作」组（D1 降级要求，不允许静默失败）。
  const state = await pullRequestService.getProviderState({ workspacePath: "D:/repo" });
  if (!state.available) {
    return;
  }

  // 2. 当前分支关联的 PR；无关联返回 null（CR-07），不抛错。
  const current = await pullRequestService.getCurrentPullRequest({ workspacePath: "D:/repo" });
  if (!current) {
    return;
  }

  // 3. 行级发布前必须先拿 PR files 快照做落位校验（§6.6），校验逻辑在调用方编排层。
  const files = await pullRequestService.getPullRequestFiles({
    workspacePath: "D:/repo",
    ref: current.ref,
  });

  // 4. 发布评论：缺省 anchor 为 PR 级；发布永远由人触发（PUB-01）。
  if (files.length > 0) {
    await pullRequestService.publishComment({
      workspacePath: "D:/repo",
      ref: current.ref,
      body: "This hunk is missing a null check.",
    });
  }
}
