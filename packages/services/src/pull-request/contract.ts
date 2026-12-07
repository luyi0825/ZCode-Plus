/**
 * pull-request 对外契约：PR / MR 远端协作服务（docs/git/code-review-menu-design.md §6.1）。
 * 远端访问走 gh / glab CLI（D1）：凭据由 CLI 自己管理，本模块不接触 Token、不自行发 HTTP。
 * 两个 CLI 的平台差异收敛在 provider 实现（githubCliProvider / gitlabCliProvider），对外契约不感知。
 * 数据形状（PullRequestRef / PullRequestSummary / CommentAnchor / PullRequestFileSnapshot）见 @zcode/shared。
 */
export { IPullRequestService } from "./pullRequest.js";
export type { PullRequestServiceOptions } from "./pullRequestService.js";
export { createPullRequestService, parseOriginInfo } from "./pullRequestService.js";
