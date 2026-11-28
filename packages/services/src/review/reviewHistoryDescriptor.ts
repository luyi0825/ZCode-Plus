import type {
  ReviewCommentDraft,
  ReviewDraftDeleteRequest,
  ReviewDraftSaveRequest,
  ReviewFinding,
  ReviewFindingRepoUpdateRequest,
  ReviewFindingStateUpdateRequest,
  ReviewFindingsRegisterRequest,
  ReviewListRequest,
  ReviewRecord,
  ReviewRegisterRequest,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 评审历史与评论草稿服务的浏览器安全契约（docs/git/code-review-menu-design.md §6.5、§6.7）。
 * descriptor 与类型单独放这里：`reviewHistory.ts` 的实现引用 node:fs，
 * 不能随 services 浏览器入口进入 renderer bundle。
 */

export interface IReviewHistoryService {
  /** 侧栏「当前 / 历史」切换的数据源（§4）。 */
  listReviews(params: ReviewListRequest): Promise<ReviewRecord[]>;
  /** 评审发起时登记一条空记录（findings 由会话完成后 registerFindings 回填）。 */
  registerReview(params: ReviewRegisterRequest): Promise<ReviewRecord>;
  /** 会话完成后登记发现项：Host 生成 findingId、做归属校验与路径归一（§6.4）。 */
  registerFindings(params: ReviewFindingsRegisterRequest): Promise<ReviewFinding[]>;
  /** 发现项标注状态（§6.7 状态机）；非法转换抛错 fail-fast。 */
  updateFindingState(params: ReviewFindingStateUpdateRequest): Promise<void>;
  /** 人指定「归属不明」发现的仓库（ATTR-01）。 */
  updateFindingRepoRoot(params: ReviewFindingRepoUpdateRequest): Promise<void>;
  listDrafts(params: ReviewListRequest): Promise<ReviewCommentDraft[]>;
  saveDraft(params: ReviewDraftSaveRequest): Promise<ReviewCommentDraft>;
  /** 发布成功后由 UI 调用删除草稿（§6.5 生命周期）。 */
  deleteDraft(params: ReviewDraftDeleteRequest): Promise<void>;
}

export const IReviewHistoryService = createServiceDescriptor<IReviewHistoryService>(
  ServiceChannels.ReviewHistory,
);
