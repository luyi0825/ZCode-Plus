import type {
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestFileSnapshot,
  PullRequestHost,
  PullRequestListRequest,
  PullRequestPublishCommentRequest,
  PullRequestRef,
  PullRequestSummary,
} from "@zcode/shared";

/**
 * 平台侧 provider 契约（D1）：两个 CLI 的差异收敛在这一层，
 * IPullRequestService 与 UI 不感知平台差异。
 * 所有方法按 (owner, repo) 精确操作；cwd 只用于让 CLI 感知仓库上下文，
 * 远程仓库评审（S4）时 cwd 是外部空目录（reviews/external）。
 */

/** 自建实例上下文：GH_HOST / GITLAB_HOST 切换登录实例（§6 S3）。 */
export interface PullRequestCliContext {
  env?: Record<string, string>;
}

export interface PullRequestCliProvider {
  readonly host: PullRequestHost;
  /** CLI 存在且已登录；不可用时给出原因供菜单禁用展示（D1 降级要求）。 */
  checkAvailability(
    cwd: string,
    ctx?: PullRequestCliContext,
  ): Promise<{ available: boolean; reason?: string }>;
  listPullRequests(
    cwd: string,
    owner: string,
    repo: string,
    state?: PullRequestListRequest["state"],
    ctx?: PullRequestCliContext,
  ): Promise<PullRequestSummary[]>;
  /** 本地工作区可指向自建实例，ctx 带 host env；远程仓库没有「当前分支」语义，不调本方法。 */
  getCurrentPullRequest(
    cwd: string,
    owner: string,
    repo: string,
    branchName: string,
    ctx?: PullRequestCliContext,
  ): Promise<PullRequestSummary | null>;
  /** 按 ref 精确取 MR 元信息（resolvePullRequestUrl 用，免 clone）。 */
  fetchPullRequestSummary(
    cwd: string,
    ref: PullRequestRef,
    ctx?: PullRequestCliContext,
  ): Promise<PullRequestSummary>;
  getPullRequestFiles(
    cwd: string,
    ref: PullRequestRef,
    ctx?: PullRequestCliContext,
  ): Promise<PullRequestFileSnapshot[]>;
  publishComment(
    cwd: string,
    params: PullRequestPublishCommentRequest,
    ctx?: PullRequestCliContext,
  ): Promise<PullRequestCommentResult>;
  /** S5：拉取 MR 的 Git 评论（行级 + PR 级 + 线程 resolve 态，§8.2）。 */
  getPullRequestComments(
    cwd: string,
    ref: PullRequestRef,
    ctx?: PullRequestCliContext,
  ): Promise<PullRequestComment[]>;
  /** S5：解决 / 重开讨论线程（修复确认闸门联动平台 resolve，§8.2）。 */
  resolveDiscussion(
    cwd: string,
    ref: PullRequestRef,
    discussionId: string,
    resolved: boolean,
    ctx?: PullRequestCliContext,
  ): Promise<void>;
  /**
   * 创建 MR / PR（写操作，由人触发；docs/git/create-merge-request.md）。
   * 源分支必须在远端存在；平台差异（字段名 / 端点）收敛在本层。
   */
  createPullRequest(
    cwd: string,
    owner: string,
    repo: string,
    params: {
      headBranch: string;
      baseBranch: string;
      title: string;
      description?: string;
      draft?: boolean;
    },
    ctx?: PullRequestCliContext,
  ): Promise<PullRequestSummary>;
}
