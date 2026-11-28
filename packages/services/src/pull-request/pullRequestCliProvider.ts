import type {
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
 * 所有方法按 (owner, repo) 精确操作；cwd 只用于让 CLI 感知仓库上下文。
 */
export interface PullRequestCliProvider {
  readonly host: PullRequestHost;
  /** CLI 存在且已登录；不可用时给出原因供菜单禁用展示（D1 降级要求）。 */
  checkAvailability(cwd: string): Promise<{ available: boolean; reason?: string }>;
  listPullRequests(
    cwd: string,
    owner: string,
    repo: string,
    state?: PullRequestListRequest["state"],
  ): Promise<PullRequestSummary[]>;
  getCurrentPullRequest(
    cwd: string,
    owner: string,
    repo: string,
    branchName: string,
  ): Promise<PullRequestSummary | null>;
  getPullRequestFiles(
    cwd: string,
    ref: PullRequestRef,
  ): Promise<PullRequestFileSnapshot[]>;
  publishComment(
    cwd: string,
    params: PullRequestPublishCommentRequest,
  ): Promise<PullRequestCommentResult>;
}
