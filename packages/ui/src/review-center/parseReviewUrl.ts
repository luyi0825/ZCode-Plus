/**
 * 评审链接识别（docs/git/code-review-menu-design.md §11.2）。
 * 实现已上移 shared（Host 的 resolvePullRequestUrl 与 UI 共用同一解析）；
 * 这里保留 re-export，review-center 内部与既有引用不感知迁移。
 */
export { parseReviewUrl } from "@zcode/shared";
export type { ReviewLinkTarget, ReviewPlatform } from "@zcode/shared";
