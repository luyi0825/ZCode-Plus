import type { Locale } from "./protocol.js";

export type GitHeadRefType = "branch" | "detached";

export type GitChangeKind = "modified" | "added" | "deleted" | "renamed";

export type GitChangeSourceId = "unstaged" | "staged" | "branch" | "last-turn";

export type GitRepositoryChangeSourceId = Extract<
  GitChangeSourceId,
  "unstaged" | "staged" | "branch"
>;

export type GitChangeSectionId =
  | "staged"
  | "unstaged"
  | "untracked"
  | "conflicted"
  | "branch"
  | "last-turn";

export type GitDiffAvailability = "patch" | "binary" | "truncated" | "unavailable";

export type GitBranchMutationAction = "switch" | "create-and-switch";

export type GitBranchMutationIssueCode =
  | "invalid-branch-name"
  | "branch-already-exists"
  | "target-branch-not-found"
  | "tracked-changes-would-be-overwritten"
  | "untracked-changes-would-be-overwritten"
  | "conflicts-present"
  | "operation-in-progress"
  | "branch-in-other-worktree"
  | "unknown";

export interface GitRepositorySummary {
  workspacePath: string;
  repoRoot: string;
  workspaceInRepoPath: string;
  /** Git 元数据 watcher 边界；workspace 内容 watcher 由 UI 按 workspace Host 平台决定。 */
  autoRefreshWatchPaths: GitRepositoryAutoRefreshWatchPath[];
  branchName: string | null;
  trackingBranchName: string | null;
  headRefType: GitHeadRefType;
  ahead: number;
  behind: number;
  isDirty: boolean;
  isGitAvailable: boolean;
  isRepository: boolean;
}

export interface GitRepositoryAutoRefreshWatchPath {
  path: string;
  recursive: boolean;
}

export interface GitFileChange {
  path: string;
  repoRelativePath: string;
  workspaceRelativePath: string;
  x?: string;
  y?: string;
  kind: GitChangeKind;
  section: GitChangeSectionId;
  added: number;
  removed: number;
  isStaged: boolean;
  isUntracked: boolean;
  isConflicted: boolean;
}

export interface GitDiffRequest {
  path: string;
  staged?: boolean;
  sourceId?: GitChangeSourceId;
}

export interface GitDiffResult {
  path: string;
  availability: GitDiffAvailability;
  patch: string | null;
  beforeContent: string | null;
  afterContent: string | null;
  summary?: string | null;
}

export interface GitIdentity {
  userName: string | null;
  userEmail: string | null;
  nameSource: string | null;
  emailSource: string | null;
  scopeLabel?: string | null;
}

export interface GitRepositoryRequest {
  workspacePath: string;
}

/** 仓库导入扫描请求：列出 directory 下一层的 git 仓库候选（审查中心「从项目导入」）。 */
export interface GitRepoScanRequest {
  directory: string;
}

/** 扫描出的仓库候选目录（纯 fs 预筛：子目录含 .git 即入选；真伪与身份由调用方复核）。 */
export interface GitRepoCandidate {
  /** 目录名。 */
  name: string;
  /** 目录绝对路径。 */
  path: string;
}


export type GitCommitGraphRefKind = "branch" | "remote" | "tag" | "head";

export interface GitCommitGraphRef {
  name: string;
  kind: GitCommitGraphRefKind;
}

export interface GitCommitGraphCommit {
  hash: string;
  parents: string[];
  refs: GitCommitGraphRef[];
  subject: string;
  authorName: string | null;
  authoredAtMs: number | null;
}

export interface GitCommitGraphRequest extends GitRepositoryRequest {
  maxCount?: number;
  skip?: number;
}

export interface GitCommitGraphResult {
  commits: GitCommitGraphCommit[];
  hasMore: boolean;
}

export interface GitRefreshRequest extends GitRepositoryRequest {
  includeIdentity?: boolean;
  includeBranchComparison?: boolean;
}

export type GitWorkspaceRepositoryKind = "not-repository" | "main-tree" | "linked-worktree";

export interface GitWorkspaceRepositoryInfo {
  workspacePath: string;
  kind: GitWorkspaceRepositoryKind;
  isGitAvailable: boolean;
}

// ── 评审取 diff 用整仓 diff 文本（docs/git/code-review-menu-design.md §6.2）──

export type GitDiffTextSourceId = "unstaged" | "staged" | "branch-comparison";

export interface GitDiffTextRequest {
  workspacePath: string;
  sourceId: GitDiffTextSourceId;
  /** sourceId = branch-comparison 时必填。 */
  baseRef?: string;
  headRef?: string;
}

export interface GitDiffTextResult {
  /** 完整 diff 文本（评审输入），不做截断；体量控制由评审计划层负责。 */
  text: string;
  files: string[];
  additions: number;
  deletions: number;
}

/** 批量结果条目；单项失败只回 error，不中断整批（§6.2）。 */
export interface GitDiffTextBatchResultItem extends GitDiffTextResult {
  workspacePath: string;
  error?: string;
}

export interface GitDiffTextBatchRequest {
  items: GitRepositoryRequest[];
  sourceId: GitDiffTextSourceId;
}

// ── 受管 worktree（docs/git/worktree.md）──
// 唯一事实源是 `git worktree list` + 受管目录布局；这里只描述读出的结果，不保存副本。

export type ManagedWorktreeState = "ok" | "missing";

export interface ManagedWorktreeInfo {
  /** worktree 根目录。 */
  path: string;
  /** 受管根目录下的 4 位 hex bucket。 */
  bucket: string;
  /** 源仓库 toplevel。 */
  sourceRoot: string;
  /** HEAD SHA；目录缺失时为 null。 */
  head: string | null;
  /** detached 时为 null。 */
  branchName: string | null;
  /** missing = git 仍登记但目录已不存在（prunable）。 */
  state: ManagedWorktreeState;
  /** 有未提交改动或未跟踪文件；目录缺失时为 null。 */
  dirty: boolean | null;
}

/** 管理弹窗中一行 worktree：git 事实 + 使用它的任务（docs/git/worktree.md §3.10）。 */
export interface ManagedWorktreeEntry extends ManagedWorktreeInfo {
  /** 正在被一条创建记录占用；此时不显示删除按钮。 */
  creating: boolean;
  /** 相对主 checkout 当前分支的合并状态（§3.13）；null = 目录缺失。 */
  merge: ManagedWorktreeMergeStatus | null;
  tasks: ManagedWorktreeTaskRef[];
}

/**
 * worktree 相对源仓库主 checkout 当前检出分支的合并状态（docs/git/worktree.md §3.13）。
 * 实时从 git 读取，不落盘；ahead = 0 即已合入（无未提交的领先提交）。
 */
export interface ManagedWorktreeMergeStatus {
  /** 主 checkout 当前检出的分支名；detached 时为 null（合并按钮禁用）。 */
  targetBranch: string | null;
  /** 主 checkout 当前 HEAD SHA；读取失败时为 null。 */
  targetHead: string | null;
  /** worktree HEAD 相对目标分支领先的提交数。 */
  ahead: number;
}

export interface ManagedWorktreeTaskRef {
  taskId: string;
  /** 任务所属 workspace（项目主目录），打开任务时使用。 */
  workspacePath: string;
  workspaceIdentity?: string;
  title: string;
  archived: boolean;
}

export type ManagedWorktreeErrorCode =
  | "not-repository"
  | "invalid-start-ref"
  | "start-ref-missing-subdir"
  | "bucket-exhausted"
  | "worktree-dirty"
  | "worktree-in-use"
  | "not-managed"
  | "local-only"
  | "git-failed"
  | "copy-failed"
  | "unsupported-agent"
  | "session-failed"
  | "carry-failed"
  | "session-close-failed"
  | "merge-dirty"
  | "merge-target-dirty"
  | "merge-target-detached"
  | "merge-nothing"
  | "merge-conflict"
  | "merge-branch-checked-out";

export interface ManagedWorktreeError {
  code: ManagedWorktreeErrorCode;
  /** git stderr 摘要等诊断信息，只用于展示，不参与流程判断。 */
  detail?: string;
}

export interface ListManagedWorktreesRequest {
  /** 任意位于源仓库内的目录；服务会解析到 toplevel。 */
  sourcePath: string;
}

export interface ListManagedWorktreesResult {
  sourceRoot: string | null;
  worktrees: ManagedWorktreeInfo[];
}

export interface CreateManagedWorktreeRequest {
  /** 项目主目录；可以是仓库子目录（monorepo）。 */
  sourcePath: string;
  /** 起点 ref；缺省为 sourcePath 当前 HEAD。 */
  startRef?: string;
  /**
   * 带入 sourcePath 所在 checkout 的未提交改动（已暂存、未暂存、未被忽略的未跟踪文件），
   * 只用于 fork（docs/git/worktree.md §3.6）；与 startRef 互斥，起点固定为当前 HEAD。
   */
  carryChanges?: boolean;
}

export type CreateManagedWorktreeResult =
  | {
      ok: true;
      worktree: ManagedWorktreeInfo;
      /** 任务 cwd = worktree 根 + sourcePath 相对 toplevel 的路径。 */
      cwd: string;
    }
  | { ok: false; error: ManagedWorktreeError };

export interface RemoveManagedWorktreeRequest {
  path: string;
  /** 丢弃未提交改动（`git worktree remove --force`）；只用于没有任务使用的残留 worktree（§3.11）。 */
  force?: boolean;
}

export type RemoveManagedWorktreeResult = { ok: true } | { ok: false; error: ManagedWorktreeError };

/** 合并执行方式：fast-forward 直接推进目标分支；merge 生成合并提交。两者都算成功。 */
export type ManagedWorktreeMergeMode = "fast-forward" | "merge";

/** 把 worktree 的提交合并回目标分支的结果（docs/git/worktree.md §3.13）。 */
export type MergeManagedWorktreeResult =
  | { ok: true; mode: ManagedWorktreeMergeMode; mergedCount: number }
  | { ok: false; error: ManagedWorktreeError; conflictFiles?: string[] };

/**
 * 一次进行中的 AI 合并（docs/git/worktree.md §3.14）：冲突现场在隔离的合并 worktree 中，
 * 记录只在 Host 内存（同创建记录）；AI 完成合并提交后经用户「完成合入」推进目标分支。
 */
export interface ManagedWorktreeAiMerge {
  id: string;
  projectId: string;
  /** 发起合并的源 worktree 根目录。 */
  sourceWorktreePath: string;
  /** 合并完成后合入的目标分支。 */
  targetBranch: string;
  /** 隔离的合并现场 worktree 根目录（从目标分支检出）。 */
  mergeWorktreePath: string;
  /** 在合并现场解冲突的 AI 会话 ID。 */
  sessionId: string;
  /** 用户的合并规则提示词；空 = 默认模板（§3.14）。 */
  prompt: string | null;
  createdAt: number;
  /** 现场实时状态（读取时计算）：冲突未解完 / 已提交可合入 / 目录已不存在。 */
  scenePhase: "conflicted" | "committed" | "missing";
}

export type StartManagedWorktreeAiMergeResult =
  | { ok: true; aiMerge: ManagedWorktreeAiMerge }
  | { ok: false; error: ManagedWorktreeError };

/** 合并目标分支候选（docs/git/worktree.md §3.13 对话框）：本地分支与它的检出位置。 */
export interface ManagedWorktreeMergeTarget {
  /** 本地分支名。 */
  branch: string;
  /** 检出该分支的 worktree 根目录；未被任何 checkout 检出时为 null（可作 plumbing 目标）。 */
  checkedOutPath: string | null;
  /** 是否为源仓库主 checkout 检出的分支（默认目标，走现有合并路径）。 */
  isMainCheckout: boolean;
}

export interface PruneWorktreesRequest {
  sourcePath: string;
}

export type ManagedWorktreeCreationKind = "new-task" | "fork";
export type ManagedWorktreeCreationPhase = "creating" | "starting-session" | "failed";

/**
 * 一次正在进行的 worktree 创建（docs/git/worktree.md §6.2）。只存在于 Host 内存，
 * 是创建阶段的唯一数据源；会话创建成功、放弃或"不使用 worktree"完成后删除。
 */
export interface ManagedWorktreeCreation {
  id: string;
  kind: ManagedWorktreeCreationKind;
  projectId: string;
  /** 所属 workspace（项目主目录）；任务创建在这个 workspace 下。 */
  workspacePath: string;
  phase: ManagedWorktreeCreationPhase;
  /** 起点；null = 源目录当前 HEAD。fork 时为父任务 cwd 的 HEAD。 */
  ref: string | null;
  /** bucket 预留后写入的 worktree 根目录。 */
  worktreePath: string | null;
  /** git 与拷贝输出，只保留末尾（MANAGED_WORKTREE_OUTPUT_LIMIT）。 */
  output: string;
  error: ManagedWorktreeError | null;
  /** 新建任务：首条消息正文，用于用户气泡与"放弃"后恢复草稿。fork 时为 null。 */
  promptText: string | null;
  /** fork 的父任务；新建任务为 null。 */
  parentSessionId: string | null;
  createdAt: number;
}

/** 创建结束时发布一次；renderer 据此切换到真实会话或恢复草稿。 */
export type ManagedWorktreeCreationSettlement =
  | { creationId: string; outcome: "session-started"; workspacePath: string; sessionId: string }
  | { creationId: string; outcome: "dismissed"; workspacePath: string; promptText: string | null };

export const MANAGED_WORKTREE_OUTPUT_LIMIT = 32 * 1024;

/** 新 worktree 起点候选（docs/git/worktree.md §3.2）；不执行 fetch，远端分支来自本地 remote-tracking ref。 */
export interface ManagedWorktreeStartRefs {
  /** 当前 HEAD；detached 时 branchName 为 null。仓库无提交时为 null。 */
  head: { sha: string; branchName: string | null } | null;
  localBranches: string[];
  /** 形如 origin/main；不含 <remote>/HEAD 符号引用。 */
  remoteBranches: string[];
}

export interface GitSwitchBranchRequest extends GitRepositoryRequest {
  targetBranchName: string;
}

export interface GitCreateBranchRequest extends GitRepositoryRequest {
  branchName: string;
  startPoint?: string;
}

export interface GitChangesRequest extends GitRepositoryRequest {
  sourceId: Extract<GitRepositoryChangeSourceId, "unstaged" | "staged">;
}

export interface GitIgnoredPathsRequest extends GitRepositoryRequest {
  paths: string[];
}

export interface GitDiffQuery extends GitRepositoryRequest, GitDiffRequest {}

export interface GitBranchComparison {
  baseRef: string | null;
  headRef: string | null;
  comparisonLabel: string | null;
  changes: GitFileChange[];
}

export interface GitLocalBranch {
  name: string;
  isCurrent: boolean;
  upstreamName: string | null;
  commitHash: string | null;
  commitTimestampMs: number | null;
}

export interface GitLocalBranchListResult {
  headRefType: GitHeadRefType;
  currentBranchName: string | null;
  branches: GitLocalBranch[];
}

/**
 * 分支基准候选（评审「分支差异」基准 / 创建 MR 目标分支共用；docs/git/code-review-menu-design.md §4）。
 * 只列本地已有的 ref：基准 ref 不存在时不静默出空 diff。
 */
export interface GitBranchTargets {
  /** 仓库默认分支（`refs/remotes/<remote>/HEAD` 的 symref 目标；拿不到为 null）。 */
  defaultBranch: string | null;
  /** 当前分支 upstream（= `GitRepositorySummary.trackingBranchName`）。 */
  upstreamBranch: string | null;
  /** 当前分支名（候选里排除；游离 HEAD 为 null）。 */
  currentBranch: string | null;
  /** 远端分支（不含 `<remote>/HEAD` 符号引用），按名称升序。 */
  remoteBranches: string[];
  /** 本地分支（不含当前分支），按名称升序。 */
  localBranches: string[];
}

export interface GitBranchMutationIssue {
  code: GitBranchMutationIssueCode;
  message: string;
  paths?: string[];
  detail?: string | null;
}

export interface GitBranchMutationResult {
  ok: boolean;
  action: GitBranchMutationAction;
  branchName: string | null;
  didChange: boolean;
  created: boolean;
  summary: GitRepositorySummary;
  issues: GitBranchMutationIssue[];
}

export interface GitPathMutationRequest extends GitRepositoryRequest {
  paths: string[];
}

export interface GitDiscardPathsRequest extends GitPathMutationRequest {
  staged?: boolean;
}

export interface GitCommitRequest extends GitRepositoryRequest {
  message: string;
  paths?: string[];
  stagedOnly?: boolean;
}

export interface GitCommitResult {
  commitHash: string;
  summary: GitRepositorySummary;
}

export interface GitGenerateCommitMessageRequest extends GitRepositoryRequest {
  workspaceIdentity?: string;
  locale?: Locale;
  includeUnstaged?: boolean;
  currentSessionFilePaths?: string[];
  conversationContext?: GitCommitMessageConversationContext;
}

export interface GitCommitMessageConversationContext {
  sessionId?: string;
  omittedMessageCount?: number;
  messages: GitCommitMessageConversationMessage[];
}

export interface GitCommitMessageConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GitGenerateCommitMessageResult {
  message: string;
  providerId: string;
  model: string;
}

export interface GitPushRequest extends GitRepositoryRequest {}

export interface GitPushResult {
  branchName: string | null;
  trackingBranchName: string | null;
  remoteName: string | null;
  setUpstream: boolean;
  summary: GitRepositorySummary;
}

export interface GitRefreshResult {
  summary: GitRepositorySummary;
  identity: GitIdentity | null;
  unstagedChanges: GitFileChange[];
  stagedChanges: GitFileChange[];
  branchComparison: GitBranchComparison | null;
}

export type GitCheckpointScope = "workspace";

export type GitCheckpointConflictReason =
  | "content-mismatch"
  | "missing-in-worktree"
  | "unexpected-file-in-worktree"
  | "type-mismatch";

export interface GitCheckpointMeta {
  checkpointId: string;
  workspacePath: string;
  repoRoot: string;
  workspaceInRepoPath: string;
  createdAt: number;
  refName: string;
  commitOid: string;
  scope: GitCheckpointScope;
}

export interface GitCheckpointRequest extends GitRepositoryRequest {
  checkpointId: string;
}

export interface GitCheckpointDiffQuery extends GitRepositoryRequest {
  fromCheckpointId: string;
  toCheckpointId: string;
}

export interface GitCheckpointFileDiff {
  path: string;
  repoRelativePath: string;
  workspaceRelativePath: string;
  originalPath?: string | null;
  kind: GitChangeKind;
  added: number;
  removed: number;
}

export interface GitCheckpointDiff {
  fromCheckpointId: string;
  toCheckpointId: string;
  files: GitCheckpointFileDiff[];
}

export interface GitCheckpointRestoreQuery extends GitCheckpointDiffQuery {
  force?: boolean;
}

export interface GitCheckpointConflict {
  path: string;
  repoRelativePath: string;
  workspaceRelativePath: string;
  reason: GitCheckpointConflictReason;
}

export interface GitCheckpointRestoreResult {
  success: boolean;
  conflicts?: GitCheckpointConflict[];
  restoredPaths?: string[];
}
