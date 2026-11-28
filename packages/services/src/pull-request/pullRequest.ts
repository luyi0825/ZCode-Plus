import type {
  PullRequestCommentResult,
  PullRequestCurrentRequest,
  PullRequestFilesRequest,
  PullRequestFileSnapshot,
  PullRequestListRequest,
  PullRequestProviderState,
  PullRequestProviderStateRequest,
  PullRequestPublishCommentRequest,
  PullRequestSummary,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * PR / MR 远端协作服务（docs/git/code-review-menu-design.md §6.1）。
 * 远端访问走 gh / glab CLI（D1），凭据由 CLI 自己管理，ZCode 不接触 Token。
 * 两个 CLI 的差异收敛在 provider 实现，本契约不感知平台差异。
 */
export interface IPullRequestService {
  /** 探测当前仓库的 PR 平台与 CLI 可用性；菜单按它禁用/启用「评审 / 协作」组（D1）。 */
  getProviderState(params: PullRequestProviderStateRequest): Promise<PullRequestProviderState>;
  listPullRequests(params: PullRequestListRequest): Promise<PullRequestSummary[]>;
  /** 当前分支关联的 PR；无关联返回 null（CR-07 用它禁用发布/创建入口）。 */
  getCurrentPullRequest(params: PullRequestCurrentRequest): Promise<PullRequestSummary | null>;
  /** 平台侧 PR 文件清单与 patch（hunk 头），行级锚点校验的唯一依据（§6.6）。 */
  getPullRequestFiles(params: PullRequestFilesRequest): Promise<PullRequestFileSnapshot[]>;
  /** 发布评论：缺省 anchor 为 PR 级；发布永远由人触发（PUB-01）。 */
  publishComment(params: PullRequestPublishCommentRequest): Promise<PullRequestCommentResult>;
}

export const IPullRequestService = createServiceDescriptor<IPullRequestService>(
  ServiceChannels.PullRequest,
);
