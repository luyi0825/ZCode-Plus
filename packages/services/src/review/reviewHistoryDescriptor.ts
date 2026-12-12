import type {
  CommentAutoFixClaimRequest,
  CommentAutoFixSwitch,
  CommentAutoFixSwitchSetRequest,
  CommentFixListRequest,
  CommentFixUpsertRequest,
  CrConfigEntry,
  CrConfigSetRequest,
  GitCommentFix,
  MrStarredSetRequest,
  RegisteredRepo,
  RepoGroupSetRequest,
  RepoGroupsStore,
  RepoRegistryAddRequest,
  RepoRegistryRemoveRequest,
  RepoStarredSetRequest,
  ReviewAutoFixClaimRequest,
  ReviewsDeleteByOriginSessionRequest,
  ReviewsDeleteByWorktreeRequest,
  ReviewCommentDraft,
  ReviewDraftDeleteRequest,
  ReviewDraftSaveRequest,
  ReviewFinding,
  ReviewFindingPatchRequest,
  ReviewFindingRepoUpdateRequest,
  ReviewFindingStateUpdateRequest,
  ReviewFindingsRegisterRequest,
  ReviewListRequest,
  ReviewRecord,
  ReviewRecordDeleteRequest,
  ReviewRecordMetaUpdateRequest,
  ReviewRegisterRequest,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 评审历史与评论草稿服务的浏览器安全契约（docs/git/code-review-menu-design.md §6.5、§6.7、§10.3、§3.1d/§10.6 v7）。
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
  /** 发现项可编辑字段补丁（§8.4）：fixPlan / userNote / commentText / disposition，不动状态机。 */
  updateFindingPatch(params: ReviewFindingPatchRequest): Promise<void>;
  /** 人指定「归属不明」发现的仓库（ATTR-01）。 */
  updateFindingRepoRoot(params: ReviewFindingRepoUpdateRequest): Promise<void>;
  /** 评审记录元信息更新（§10.3）：标题 / 处理方式 / 发布模式 / 本次配置快照。 */
  updateReviewRecordMeta(params: ReviewRecordMetaUpdateRequest): Promise<void>;
  /** 自动修复认领（§8.7）：文件锁内把 pending 改为 dispatched；记录不存在抛错，非 pending 返回 false。 */
  claimReviewAutoFix(params: ReviewAutoFixClaimRequest): Promise<boolean>;
  listDrafts(params: ReviewListRequest): Promise<ReviewCommentDraft[]>;
  saveDraft(params: ReviewDraftSaveRequest): Promise<ReviewCommentDraft>;
  /** 发布成功后由 UI 调用删除草稿（§6.5 生命周期）。 */
  deleteDraft(params: ReviewDraftDeleteRequest): Promise<void>;
  /** 仓库级 CR 配置（§10.3）：全量列表由 UI 按继承顺序解析（v7 起无项目级）。 */
  listCrConfigs(): Promise<CrConfigEntry[]>;
  setCrConfig(params: CrConfigSetRequest): Promise<void>;
  /** 远程仓库注册表（S4，§7.1）。 */
  listRegisteredRepos(): Promise<RegisteredRepo[]>;
  addRegisteredRepo(params: RepoRegistryAddRequest): Promise<void>;
  removeRegisteredRepo(params: RepoRegistryRemoveRequest): Promise<void>;
  /** Git 评论本地修复层（§10.5）：按 MR 拉全量，UI 按 discussionId 关联。 */
  listCommentFixes(params: CommentFixListRequest): Promise<Record<string, GitCommentFix>>;
  upsertCommentFix(params: CommentFixUpsertRequest): Promise<void>;
  /** v7.3 PR 评论自动修复开关（§8.7 功能二）：全部开关，是定时检查的输入。 */
  listCommentAutoFixSwitches(): Promise<CommentAutoFixSwitch[]>;
  /** 打开或关闭某个 MR 的开关；同一天内重新打开保留当日轮数。 */
  setCommentAutoFixSwitch(params: CommentAutoFixSwitchSetRequest): Promise<void>;
  /**
   * 认领线程：文件锁内检查开关仍开启、当日轮数未超上限，占用从未处理或可重试的线程
   * （写成占位并计一轮），返回实际占到的线程 id；不满足时返回空数组。
   */
  claimCommentAutoFixThreads(params: CommentAutoFixClaimRequest): Promise<string[]>;
  /** 仓库分组与标星（v7 §3.1 / §10.6）：全局本机偏好，键 = 按仓库左列卡的 key。 */
  listRepoGroups(): Promise<RepoGroupsStore>;
  setRepoGroup(params: RepoGroupSetRequest): Promise<void>;
  removeRepoGroup(params: { group: string }): Promise<void>;
  /** v7.2：新建空分组（列表头「新建分组」入口；空组落盘，刷新不丢）。 */
  addRepoGroup(params: { group: string }): Promise<void>;
  setRepoStarred(params: RepoStarredSetRequest): Promise<void>;
  /** MR 标星落盘（2026-12-08）：键 = `<owner>/<repo>#<number>`；旧 Host 无此方法时 UI 退回内存态。 */
  setMrStarred(params: MrStarredSetRequest): Promise<void>;
  /**
   * 记录生命周期联动清理（v7 §3.1d）：动作编排层（worktree 删除 / 会话归档删除）调用。
   * 返回删除条数供提示；不删会话本体。清理不可逆（归档恢复不找回记录）。
   */
  deleteReviewsByWorktree(params: ReviewsDeleteByWorktreeRequest): Promise<number>;
  deleteReviewsByOriginSession(params: ReviewsDeleteByOriginSessionRequest): Promise<number>;
  /**
   * 单条记录手动删除（2026-12-07）：按 reviewId 精确删一条，不动会话本体与已发布的 Git 评论。
   * 返回删除条数（0 = 记录已不存在，幂等）；不可恢复，由 UI 二次确认后调用。
   */
  deleteReview(params: ReviewRecordDeleteRequest): Promise<number>;
}

export const IReviewHistoryService = createServiceDescriptor<IReviewHistoryService>(
  ServiceChannels.ReviewHistory,
);
