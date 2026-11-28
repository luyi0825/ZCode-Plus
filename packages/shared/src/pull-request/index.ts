import type { GitWorkspaceRepositoryKind } from "../git.js";

/**
 * PR / MR 与代码评审的数据模型（docs/git/code-review-menu-design.md §5）。
 * 这里只放跨 RPC 传输的数据形状；服务契约见 packages/services/src/pull-request。
 */

export type PullRequestHost = "github" | "gitlab";

export interface PullRequestRef {
  host: PullRequestHost;
  owner: string;
  repo: string;
  number: number;
  /** PR 当前 head commit；行级评论的 commit_id 取它，也是快照缓存的失效键（§6.6）。 */
  headSha: string;
  baseBranch: string;
  headBranch: string;
}

export interface PullRequestSummary {
  ref: PullRequestRef;
  title: string;
  state: "open" | "closed" | "merged";
  author: string;
  isDraft: boolean;
  /** epoch ms */
  updatedAt: number;
  additions: number;
  deletions: number;
  changedFiles: number;
}

/**
 * 评论锚点：三级评论（PR 级 / 文件级 / 行级）的差异全在这里，provider 层负责翻译成平台载荷（§6.1）。
 * line / range 的行号都是文件新侧行号，与平台 `line` / `new_line` 同一坐标系，不做行号重算。
 */
export type CommentAnchor =
  | { kind: "file"; path: string }
  | { kind: "line"; path: string; line: number; side: "left" | "right" }
  | {
      kind: "range";
      path: string;
      startLine: number;
      endLine: number;
      side: "left" | "right";
    };

/** PR files 快照：行级锚点校验（目标行是否可锚定）的唯一依据（§6.1、§6.6）。 */
export interface PullRequestFileSnapshot {
  /** 仓库相对路径；重命名文件用 PR 侧给出的新路径。 */
  path: string;
  status: "added" | "modified" | "removed" | "renamed" | "copied" | "changed";
  /** null = 二进制或超大文件，无可锚定行，只能发文件级评论。 */
  patch: string | null;
  /** 由 patch 的 hunk 头解析出的可锚定行集合；provider 解析 patch 后填充。 */
  anchorableLines?: PullRequestAnchorableLines;
}

export interface PullRequestAnchorableLines {
  right: number[];
  left: number[];
}

/**
 * 发现项事实模型（D3）。定义在 shared，不 extends UI 包的 CodeReviewAnchor
 * （依赖方向是 ui → shared）；锚点字段与之同形，渲染时经纯映射函数投影。
 */
export interface ReviewFinding {
  /** Host 解析指令时生成并持久化（§6.7）；只要求生成后不再变，不要求内容派生。 */
  findingId: string;
  /**
   * 该发现所属的 git 仓库根；跨仓库评审时定位与分组的事实依据（D7）。
   * 空串 = 归属不明（ATTR-01），等人在 UI 指定后回填。
   */
  repoRoot: string;
  /** 相对 repoRoot 的路径，已按 workspaceInRepoPath 归一（§6.4）。 */
  file: string;
  startLine?: number;
  endLine?: number;
  /** 唯一的严重度通道；展示映射 0→blocker / 1→major / 2→minor / 3→nit（D3）。 */
  priority: 0 | 1 | 2 | 3;
  title: string;
  detail: string;
  suggestion?: string;
  state: ReviewFindingState;
}

/** 仅展示用标签，与 priority 一一对应（D3），不进指令通道。 */
export type ReviewSeverity = "blocker" | "major" | "minor" | "nit";

export type ReviewFindingState =
  | "open"
  | "fixing"
  | "recheck"
  | "fixed"
  | "ignored"
  | "dismissed";

/** severity 展示标签与 priority 的固定映射（D3）。 */
const SEVERITY_BY_PRIORITY = {
  0: "blocker",
  1: "major",
  2: "minor",
  3: "nit",
} as const satisfies Record<0 | 1 | 2 | 3, ReviewSeverity>;

export function reviewSeverityOf(priority: 0 | 1 | 2 | 3): ReviewSeverity {
  return SEVERITY_BY_PRIORITY[priority];
}

/** 评审覆盖哪些仓库（§5.1）。 */
export type ReviewScope =
  | { kind: "repo"; repoRoot: string; workspacePath: string }
  | { kind: "project"; hostId: string; projectId: string };

/** 跟什么比（§5.1）；PR 来源只允许仓库级作用域。 */
export type ReviewSource =
  | { kind: "diff"; sourceId: "unstaged" | "staged" | "branch-comparison" }
  | { kind: "pull-request"; ref: PullRequestRef };

/** 评审目标；external-repo 用于不在项目里的代码（§5.1、§9）。 */
export type ReviewTarget =
  | { scope: ReviewScope; source: ReviewSource }
  | {
      scope: { kind: "external-repo"; repoRoot: string; workspacePath: string };
      source: ReviewSource;
    };

/** 评审计划里单个仓库的条目（§5.2）。 */
export interface ReviewRepoPlan {
  /** 仓库根，作为发现项归属键。 */
  repoRoot: string;
  /** 该仓库在本地的工作区（agent 的 cwd）。 */
  workspacePath: string;
  /** 工作区相对仓库根的位置；发现项路径归一的依据（§6.4）。 */
  workspaceInRepoPath: string;
  /** linked-worktree 不与 main-tree 的同名仓库合并（§5.1 规则 3）。 */
  repoKind: GitWorkspaceRepositoryKind;
  source: ReviewSource;
  diffText: string;
  files: string[];
  additions: number;
  deletions: number;
  status: "pending" | "reviewed" | "failed";
  error?: string;
}

/** 一次评审的唯一输入（§5.2）。 */
export interface ReviewPlan {
  target: ReviewTarget;
  /** 已按 repoRoot 去重。 */
  repos: ReviewRepoPlan[];
  /** 非仓库 root 跳过要留痕，不静默消失（§5.2）。 */
  skippedRoots: ReviewSkippedRoot[];
  createdAt: number;
}

export interface ReviewSkippedRoot {
  rootPath: string;
  reason: "not-repository" | "missing";
}

// ── IPullRequestService 的请求 / 响应形状（§6.1）──

export interface PullRequestProviderStateRequest {
  workspacePath: string;
}

export interface PullRequestProviderState {
  /** 由 origin 推断。 */
  host: PullRequestHost | null;
  /** CLI（gh / glab）是否存在且已登录。 */
  available: boolean;
  /** 不可用原因；UI 禁用时展示给用户（D1 降级要求）。 */
  reason?: string;
}

export interface PullRequestListRequest {
  workspacePath: string;
  state?: "open" | "closed" | "merged" | "all";
}

export interface PullRequestCurrentRequest {
  workspacePath: string;
}

export interface PullRequestFilesRequest {
  workspacePath: string;
  ref: PullRequestRef;
}

export interface PullRequestPublishCommentRequest {
  workspacePath: string;
  ref: PullRequestRef;
  body: string;
  /** 缺省 = PR 级评论。 */
  anchor?: CommentAnchor;
  /** 回复既有评论；GitHub 用顶层评论 id，GitLab 用 discussionId（§6.6）。 */
  inReplyTo?: string;
}

export interface PullRequestCommentResult {
  commentId: string;
  url: string;
}

// ── 评审历史（§6.7、§7）：Host 本机持久化，不跨设备同步 ──

/** 评审计划里单个仓库的键与定位信息；归属校验与修复会话 cwd 的依据（§6.4、D7）。 */
export interface ReviewRecordRepoEntry {
  repoRoot: string;
  workspacePath: string;
  workspaceInRepoPath: string;
}

/** 一次评审的持久化记录；reviewId 用评审会话的 sessionId。 */
export interface ReviewRecord {
  reviewId: string;
  sessionId: string;
  /** epoch ms。 */
  createdAt: number;
  target: ReviewTarget;
  /** 评审计划的仓库集合（已按 repoRoot 去重）；不存 diff 全文（会话原文才是权威事实，§7）。 */
  repos: ReviewRecordRepoEntry[];
  /** 评审输入对应的本地 HEAD；行级发布的 commit 一致性校验依据（§6.6 校验一）。 */
  reviewedCommitSha?: string;
  findings: ReviewFinding[];
}

/** UI 上报的发现项输入；findingId 由 Host 登记时生成（§6.7）。 */
export interface ReviewFindingInput {
  /**
   * 归属仓库键。多仓库评审中缺失或不命中计划时留空串 = 归属不明（ATTR-01，
   * 由人经 updateFindingRepoRoot 指定，不按文件名猜）；单仓库计划 Host 直接归属唯一仓库。
   */
  repoRoot: string;
  file: string;
  startLine?: number;
  endLine?: number;
  priority: 0 | 1 | 2 | 3;
  title: string;
  detail: string;
  suggestion?: string;
  /** 引用被解决的旧发现 findingId（复查显式匹配，MATCH-01）；普通评审不带。 */
  resolves?: string;
}

export interface ReviewListRequest {
  workspacePath: string;
  workspaceIdentity?: string;
}

export interface ReviewRegisterRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
  target: ReviewTarget;
  /** 评审计划的仓库集合（归属校验 + 修复定位）。 */
  repos: ReviewRecordRepoEntry[];
  reviewedCommitSha?: string;
}

export interface ReviewFindingsRegisterRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
  /** Host 按评审计划校验 repoRoot 并生成 findingId。 */
  findings: ReviewFindingInput[];
}

export interface ReviewFindingStateUpdateRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  findingId: string;
  state: ReviewFindingState;
}

/** 人指定「归属不明」发现的仓库（ATTR-01）；不按文件名猜，指定后回填 repoRoot。 */
export interface ReviewFindingRepoUpdateRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  findingId: string;
  repoRoot: string;
}

// ── 评论草稿（§6.5）：先落本地，发布成功后清除 ──

export interface ReviewCommentDraft {
  draftId: string;
  /** 锚点缺省 = PR 级评论。 */
  anchor?: CommentAnchor;
  body: string;
  ref: PullRequestRef;
  /** epoch ms。 */
  createdAt: number;
}

export interface ReviewDraftSaveRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  body: string;
  ref: PullRequestRef;
  anchor?: CommentAnchor;
}

export interface ReviewDraftDeleteRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  draftId: string;
}
