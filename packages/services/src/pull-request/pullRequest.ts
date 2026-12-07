import type {
  PullRequestCloneWorkspaceRequest,
  PullRequestCloneWorkspaceResult,
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestCommentsRequest,
  PullRequestCreateRequest,
  PullRequestCurrentRequest,
  PullRequestFilesRequest,
  PullRequestFileSnapshot,
  PullRequestListRequest,
  PullRequestProviderState,
  PullRequestProviderStateRequest,
  PullRequestPublishCommentRequest,
  PullRequestRepoIdentity,
  PullRequestRepoIdentityResolveRequest,
  PullRequestResolveDiscussionRequest,
  PullRequestResolveUrlRequest,
  PullRequestResolveUrlResult,
  PullRequestSummary,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * PR / MR 远端协作服务（docs/git/code-review-menu-design.md §6.1、§11.2）。
 * 远端访问走 gh / glab CLI（D1），凭据由 CLI 自己管理，ZCode 不接触 Token。
 * 两个 CLI 的差异收敛在 provider 实现，本契约不感知平台差异。
 * 请求带 repo（PullRequestRepoIdentity）时走 `--repo` + host env，免 clone（§7.2）。
 */
export interface IPullRequestService {
  /** 探测当前仓库的 PR 平台与 CLI 可用性；菜单按它禁用/启用「评审 / 协作」组（D1）。 */
  getProviderState(params: PullRequestProviderStateRequest): Promise<PullRequestProviderState>;
  listPullRequests(params: PullRequestListRequest): Promise<PullRequestSummary[]>;
  /** 当前分支关联的 PR；无关联返回 null（CR-07 用它禁用发布/创建入口）。 */
  getCurrentPullRequest(params: PullRequestCurrentRequest): Promise<PullRequestSummary | null>;
  /**
   * 创建 MR / PR（写操作，由人触发；docs/git/create-merge-request.md）。
   * 源分支必须在远端存在——本模块不做 git 写操作，未推送由调用方先推送。
   * 当前分支已有 MR 时抛错，不重复创建；CLI 失败如实抛错（带 stderr）。
   */
  createPullRequest(params: PullRequestCreateRequest): Promise<PullRequestSummary>;
  /** 平台侧 PR 文件清单与 patch（hunk 头），行级锚点校验的唯一依据（§6.6）。 */
  getPullRequestFiles(params: PullRequestFilesRequest): Promise<PullRequestFileSnapshot[]>;
  /** 发布评论：缺省 anchor 为 PR 级；发布永远由人触发（PUB-01）。 */
  publishComment(params: PullRequestPublishCommentRequest): Promise<PullRequestCommentResult>;
  /** S5：拉取 MR 的 Git 评论（行级 + PR 级 + 线程 resolve 态，§8.2）。 */
  getPullRequestComments(params: PullRequestCommentsRequest): Promise<PullRequestComment[]>;
  /** S5：解决 / 重开讨论线程（§8.2）；GitHub 用 GraphQL resolveReviewThread。 */
  resolveDiscussion(params: PullRequestResolveDiscussionRequest): Promise<void>;
  /** S3：按 URL 取 MR 元信息 + diff（免 clone，§6）；仓库链接不支持（走注册表）。 */
  resolvePullRequestUrl(params: PullRequestResolveUrlRequest): Promise<PullRequestResolveUrlResult>;
  /**
   * §7.4 可修复工作区解析：解析本地检出的推送远程身份（host/hostname/owner/repo），
   * 与远程仓库注册表按身份键匹配「同一仓库的本地克隆」。纯文本解析 remote URL，
   * 不依赖 gh/glab 登录态；无托管平台远程时返回 null（无法判断时不猜）。
   */
  resolveRepoIdentity(
    params: PullRequestRepoIdentityResolveRequest,
  ): Promise<PullRequestRepoIdentity | null>;
  /**
   * §7.4 克隆编排（§6 隔离约束）：按 仓库+MR 隔离克隆检出 MR head（blob:none），
   * 目录已存在则复用（fetch + 重检出）。依赖本机 git 凭据，失败如实报错不静默。
   * 长耗时操作：clone/fetch 显式放宽命令超时，不受 15s 默认约束。
   */
  clonePullRequestWorkspace(
    params: PullRequestCloneWorkspaceRequest,
  ): Promise<PullRequestCloneWorkspaceResult>;
}

export const IPullRequestService = createServiceDescriptor<IPullRequestService>(
  ServiceChannels.PullRequest,
);
