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
  /** 清掉某张卡的本机偏好内存态（标星 / 分组归属）；落盘由 removeRepo 调服务完成。 */
  forgetRepoPreferences: (repoKey: string) => void;
}) {
  const { setRepoGroups, loadRegisteredRepos, forgetRepoPreferences } = params;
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
   *
   * 修复（2026-12-07 用户实测「一导入进来就标星了」）：此前只删注册表条目，repo-groups.json 里
   * 该卡的标星 / 分组归属原样留着；之后重新添加同一仓库，卡 key 相同，旧标星与旧分组就复活了。
   * 移除即一并清掉两张可能的卡键（当前卡键 + 纯远程卡键）；清理失败不阻塞移除成功。
   */
  const removeRepo = useCallback(
    async (input: {
      repo: PullRequestRepoIdentity;
      /** 被移除那张卡的 key（`local:<repoRoot>` / `remote:<身份键>`）。 */
      repoKey: string;
    }): Promise<{ ok: boolean; message?: string }> => {
      const { repo, repoKey } = input;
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
      for (const key of new Set([repoKey, removedKey])) {
        forgetRepoPreferences(key);
        await historyService.setRepoStarred({ repoKey: key, starred: false }).catch(() => undefined);
        await historyService.setRepoGroup({ repoKey: key, group: null }).catch(() => undefined);
      }
      await loadRegisteredRepos();
      return { ok: true };
    },
    [forgetRepoPreferences, historyService, loadRegisteredRepos, setRepoGroups],
  );

  return { addRepoByUrl, removeRepo };
}
