import type {
  GitBranchMutationResult,
  GitBranchComparison,
  GitBranchTargets,
  GitCommitGraphRequest,
  GitCommitGraphResult,
  GitCreateBranchRequest,
  GitChangesRequest,
  GitCommitRequest,
  GitCommitResult,
  GitDiffQuery,
  GitDiffResult,
  GitDiffTextBatchRequest,
  GitDiffTextBatchResultItem,
  GitDiffTextRequest,
  GitDiffTextResult,
  GitDiscardPathsRequest,
  GitGenerateCommitMessageRequest,
  GitGenerateCommitMessageResult,
  GitIdentity,
  GitIgnoredPathsRequest,
  GitLocalBranchListResult,
  GitPathMutationRequest,
  GitPushRequest,
  GitPushResult,
  GitRefreshRequest,
  GitRefreshResult,
  GitRepoCandidate,
  GitRepoScanRequest,
  GitRepositoryRequest,
  GitRepositorySummary,
  GitWorkspaceRepositoryInfo,
  GitFileChange,
  GitSwitchBranchRequest,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface IGitService {
  getRepositorySummary(params: GitRepositoryRequest): Promise<GitRepositorySummary>;
  /** 审查中心「从项目导入」：directory 下一层含 .git 的子目录候选（纯 fs 预筛，不跑 git 子进程）。 */
  listGitRepoCandidates(params: GitRepoScanRequest): Promise<GitRepoCandidate[]>;
  getWorkspaceRepositoryInfo(params: GitRepositoryRequest): Promise<GitWorkspaceRepositoryInfo>;
  getLocalBranches(params: GitRepositoryRequest): Promise<GitLocalBranchListResult>;
  /**
   * 分支基准候选：远端分支 + 仓库默认分支 + 当前分支 upstream
   * （评审「分支差异」基准 / 创建 MR 目标分支选择器的事实源；docs/git/code-review-menu-design.md §4）。
   */
  listBranchTargets(params: GitRepositoryRequest): Promise<GitBranchTargets>;
  getCommitGraph(params: GitCommitGraphRequest): Promise<GitCommitGraphResult>;
  switchBranch(params: GitSwitchBranchRequest): Promise<GitBranchMutationResult>;
  createBranchAndSwitch(params: GitCreateBranchRequest): Promise<GitBranchMutationResult>;
  getChanges(params: GitChangesRequest): Promise<GitFileChange[]>;
  getIgnoredPaths(params: GitIgnoredPathsRequest): Promise<string[]>;
  getDiff(params: GitDiffQuery): Promise<GitDiffResult>;
  /** 评审用整仓 diff 文本（docs/git/code-review-menu-design.md §6.2）。 */
  getDiffText(params: GitDiffTextRequest): Promise<GitDiffTextResult>;
  /** 批量只是单仓库方法的编排（§6.2）；单项失败只回 error，不中断整批。 */
  getDiffTextBatch(params: GitDiffTextBatchRequest): Promise<GitDiffTextBatchResultItem[]>;
  getBranchComparison(params: GitRepositoryRequest): Promise<GitBranchComparison>;
  stagePaths(params: GitPathMutationRequest): Promise<void>;
  unstagePaths(params: GitPathMutationRequest): Promise<void>;
  discardPaths(params: GitDiscardPathsRequest): Promise<void>;
  generateCommitMessage(
    params: GitGenerateCommitMessageRequest,
  ): Promise<GitGenerateCommitMessageResult>;
  commit(params: GitCommitRequest): Promise<GitCommitResult>;
  push(params: GitPushRequest): Promise<GitPushResult>;
  getIdentity(params: GitRepositoryRequest): Promise<GitIdentity>;
  refresh(params: GitRefreshRequest): Promise<GitRefreshResult>;
}

export const IGitService = createServiceDescriptor<IGitService>(ServiceChannels.Git);
