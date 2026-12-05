// 仓库注册表动作（docs/git/code-review-menu-design.md §7.1）：添加（粘贴 URL）与移除。
// 从 useReviewCenter 拆出（架构门禁 max-file-lines：原文件超 800 行上限）；注册表状态
// （registeredRepos）与仓库卡集合（repoGroups）所有权仍归 useReviewCenter，这里只编排动作。
import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import { useServices } from "@/hooks/useServices.js";
import { pullRequestRepoKey } from "@zcode/shared";
import type { PullRequestRepoIdentity } from "@zcode/shared";
import type { ReviewRepoGroup } from "./reviewCenterModel.js";

export function useRepoRegistryActions(params: {
  setRepoGroups: Dispatch<SetStateAction<ReviewRepoGroup[]>>;
  loadRegisteredRepos: () => Promise<void>;
}) {
  const { setRepoGroups, loadRegisteredRepos } = params;
  const historyService = useServices().reviewHistoryService;

  const addRepoByUrl = useCallback(
    async (input: { url: string; label?: string }) => {
      if (!historyService) {
        return { ok: false, message: "当前 Host 未提供评审服务" };
      }
      // 解析复用 shared parseReviewUrl（UI import 自 contract 层）。
      const { parseReviewUrl } = await import("./contract.js");
      const parsed = parseReviewUrl(input.url);
      if (parsed.kind !== "repository" && parsed.kind !== "pull-request") {
        return { ok: false, message: "链接无法识别为仓库" };
      }
      const identity: PullRequestRepoIdentity = {
        host: parsed.platform === "github" ? "github" : "gitlab",
        ...(parsed.host !== "github.com" && parsed.host !== "gitlab.com"
          ? { hostname: parsed.host }
          : {}),
        owner: parsed.owner,
        repo: parsed.repo,
      };
      try {
        await historyService.addRegisteredRepo({
          repo: identity,
          ...(input.label ? { label: input.label } : {}),
        });
        await loadRegisteredRepos();
        return { ok: true };
      } catch (thrown) {
        return {
          ok: false,
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    [historyService, loadRegisteredRepos],
  );

  /**
   * 移除仓库 = 删注册表条目。修复「点了移除仓库列表不动」：删除成功后乐观更新 repoGroups——
   * 纯远程卡与合并卡都整卡消失（2026-12-04 用户裁决：列表只认「我添加的」，撤销添加即不显示；
   * 本地克隆仍在磁盘上，重新添加或下次刷新命中注册表时并回）。失败返回消息由页面 notice 呈现。
   */
  const removeRepo = useCallback(
    async (repo: PullRequestRepoIdentity): Promise<{ ok: boolean; message?: string }> => {
      if (!historyService) {
        return { ok: false, message: "当前 Host 未提供评审服务" };
      }
      try {
        await historyService.removeRegisteredRepo({ repo });
      } catch (thrown) {
        return { ok: false, message: thrown instanceof Error ? thrown.message : String(thrown) };
      }
      const identityKey = pullRequestRepoKey(repo);
      const removedKey = `remote:${identityKey}`;
      setRepoGroups((prev) =>
        prev.filter(
          (group) =>
            group.key !== removedKey &&
            !(
              group.kind === "local" &&
              group.identity &&
              pullRequestRepoKey(group.identity) === identityKey
            ),
        ),
      );
      await loadRegisteredRepos();
      return { ok: true };
    },
    [historyService, loadRegisteredRepos, setRepoGroups],
  );

  return { addRepoByUrl, removeRepo };
}
