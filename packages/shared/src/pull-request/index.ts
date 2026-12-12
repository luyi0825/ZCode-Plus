import type { GitWorkspaceRepositoryKind } from "../git.js";

export * from "./parseReviewUrl.js";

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
 * 创建 MR / PR 请求（docs/git/create-merge-request.md）。
 * 源分支必须在远端存在——`pull-request` 模块不做 git 写操作，未推送由调用方先推送。
 */
export interface PullRequestCreateRequest {
  workspacePath: string;
  /** 源分支（远端已存在）。 */
  headBranch: string;
  /** 目标分支。 */
  baseBranch: string;
  title: string;
  description?: string;
  draft?: boolean;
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
  /** 处置意向：fix=本地修复 / pub=发布 MR 评论；与 state 正交（§8.3），继承发起时的 handlingMode。 */
  disposition?: "fix" | "pub";
  /** 落地的修复方案（§8.4）：改哪个文件、怎么改、为什么；进入修复会话并留痕。 */
  fixPlan?: string;
  /** 修复后的本地工作区改动摘要（只落本地，不 push，D6）。 */
  fixDiff?: string;
  /** 用户补充 / 修改要求；进入修复会话输入并留痕（PLAN-EDIT-01）。 */
  userNote?: string;
  /** disp=pub 时可编辑的 MR 评论内容；缺省由 title/detail 投影。 */
  commentText?: string;
  /** 发布到平台后的评论 id 与链接（审计 + 「已发布」展示）。 */
  publishedCommentId?: string;
  publishedCommentUrl?: string;
  /** 修复会话 id：fixing 态懒推进 recheck 的依据（§8.4）。 */
  fixSessionId?: string;
}

/** 仅展示用标签，与 priority 一一对应（D3），不进指令通道。 */
export type ReviewSeverity = "blocker" | "major" | "minor" | "nit";

export type ReviewFindingState =
  | "open"
  | "fixing"
  | "recheck"
  | "fixed"
  | "published"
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

/**
 * 评审覆盖哪些仓库（§5.1）。
 * v7（docs/git/code-review-menu-design.md §3.1b）：worktree 形态 = 受管 worktree 分支合并前 CR，
 * worktreePath 为 worktree 根（独立工作树，repos 归属键与修复 cwd 同源），baseRef 为发起时
 * 快照的合并目标分支（防漂移：此后主 checkout 切分支不影响本记录的 diff 口径）。
 * project 形态 v7 移除（联合 CR 废止）：存量记录读取时按未知 kind 跳过展示，不迁移。
 */
export type ReviewScope =
  | { kind: "repo"; repoRoot: string; workspacePath: string }
  | { kind: "worktree"; worktreePath: string; baseRef: string };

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
  /**
   * 变更事实：文件清单与统计。**不含 diff 文本**（§12：输入不内联 diff，
   * agent 按来源自行 `git diff` / `gh pr diff` / 克隆后 diff）。
   */
  files: string[];
  additions: number;
  deletions: number;
  /** 分支差异来源的比对端（缺省 base 跟当前分支 upstream，head 缺省 HEAD）。 */
  baseRef?: string;
  headRef?: string;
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
  /** 由推送远程推断（分支上游 → remote.pushDefault → origin → 唯一远程，§7.2）。 */
  host: PullRequestHost | null;
  /** CLI（gh / glab）是否存在且已登录。 */
  available: boolean;
  /** 不可用原因；UI 禁用时展示给用户（D1 降级要求）。 */
  reason?: string;
}

/** 请求带 repo 时走 `--repo` + host env，忽略 cwd 的 git 推断（§7.2）；此时 workspacePath 可省。 */
export interface PullRequestListRequest {
  workspacePath?: string;
  repo?: PullRequestRepoIdentity;
  state?: "open" | "closed" | "merged" | "all";
}

export interface PullRequestCurrentRequest {
  workspacePath: string;
}

/** 解析本地检出的推送远程身份（§7.4 本地克隆匹配）；无托管平台远程时返回 null，不猜。 */
export interface PullRequestRepoIdentityResolveRequest {
  workspacePath: string;
}

/**
 * §7.4 按 MR 克隆修复：落点 `reviews/<host>[-<hostname>]-<owner>-<repo>-<n>`，
 * 仓库+MR 隔离（多 MR 并行互不影响）；blob:none + 检出 MR head。
 */
export interface PullRequestCloneWorkspaceRequest {
  identity: PullRequestRepoIdentity;
  ref: PullRequestRef;
}

export interface PullRequestCloneWorkspaceResult {
  /** 检出根目录（修复会话 cwd / 评审记录 repo.workspacePath）。 */
  workspacePath: string;
  /** 检出后的 head commit；远端已推进时可能新于请求的 ref.headSha，调用方以它为准。 */
  headSha: string;
  /** true = 本次新克隆；false = 复用已有目录（fetch + 重检出）。 */
  cloned: boolean;
}

export interface PullRequestFilesRequest {
  workspacePath?: string;
  repo?: PullRequestRepoIdentity;
  ref: PullRequestRef;
}

export interface PullRequestPublishCommentRequest {
  workspacePath?: string;
  repo?: PullRequestRepoIdentity;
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
  /** 对象标题（如 "hrod-ng MR!128" / "ZCode 本地未暂存"）；工作台列表展示用。 */
  title?: string;
  /** 副标题（MR 标题 / 变更来源描述）。 */
  subtitle?: string;
  /** 本次 CR 后的主路径（§8.3）：fix=本地修复 / pub=发布 MR 评论。 */
  handlingMode?: "fix" | "pub";
  /** 发布模式（§9.4）：confirm=确认后发表（默认）/ auto=自动发表（opt-in）。 */
  publishMode?: "confirm" | "auto";
  /**
   * v7.3 自动修复（§8.7）：纳入自动修复的最低优先级门槛，只修 priority 不高于它的发现项；
   * 缺省按 1（P0+P1）。
   */
  autoFixPriority?: ReviewFinding["priority"];
  /** v7.3 自动修复编排状态（§8.7）；字段存在即表示本次评审授权了自动修复。 */
  autoFix?: ReviewAutoFixState;
  /** 本次评审实际使用的 CR 配置快照（§10.3）：含发起时的临时修改，仅展示与追溯。 */
  runConfig?: CrConfig;
  /**
   * 发起来源（v7 §3.1c 分账）：session = 会话内 Git 中心发起（归会话 tab），
   * review-center = 审查中心菜单发起或无会话上下文 fallback（挂对象）。
   * 缺省读取按 "review-center"（存量记录兼容）；登记时写死，读取不推断。
   */
  origin?: "session" | "review-center";
  /** origin=session 时必填：发起时的宿主会话 id（会话 tab 分组与清理联动键，§3.1d）。 */
  originSessionId?: string;
  /**
   * v7.2：发起时选择的「会话项目」名（新会话归属的项目；发起弹窗 / 批量弹窗必选）。
   * 会话 tab 按它归组；缺省读取回退按仓库归属项目推导，推导不出 = 「其他」。
   */
  sessionProject?: string;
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
  /** 发起来源分账（v7 §3.1c）：会话内发起传 "session" + originSessionId；菜单发起可省。 */
  origin?: "session" | "review-center";
  /** origin=session 时必填：宿主会话 id。 */
  originSessionId?: string;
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

// ── v6 增量（§7 远程链路、§8 S5 问题工作台、§10.3 CR 配置）──

/** 远程仓库身份（S3 / S4）：免 clone 列 MR / 评审 / 发布的定位键（§10.1）。 */
export interface PullRequestRepoIdentity {
  host: PullRequestHost;
  /** 托管域名（含端口）；github.com / gitlab.com 可省，自建实例必填。 */
  hostname?: string;
  /** GitLab 可能是 group/subgroup 拼接。 */
  owner: string;
  repo: string;
}

/** 由 identity 构造存储 / 传输用的稳定键（remote:<host>:<hostname>:<owner>/<repo>）。 */
export function pullRequestRepoKey(identity: PullRequestRepoIdentity): string {
  return `remote:${identity.host}:${identity.hostname ?? ""}:${identity.owner}/${identity.repo}`;
}

/**
 * 解析 remote 评审键（external-repo 作用与仓库注册表共用的 repoRoot 形态）：
 * `remote:<host>:<hostname>:<owner>/<repo>`；host 段必为 github|gitlab，
 * hostname 段可空（默认托管实例）。不匹配返回 null，由调用方显式处理，不猜。
 */
export function parseRemoteReviewRepoKey(key: string): PullRequestRepoIdentity | null {
  if (!key.startsWith("remote:")) {
    return null;
  }
  const parts = key.slice("remote:".length).split(":");
  if (parts.length < 3) {
    return null;
  }
  const host = parts[0] === "github" ? "github" : parts[0] === "gitlab" ? "gitlab" : null;
  if (!host) {
    return null;
  }
  const hostname = parts[1]!;
  const ownerRepo = parts.slice(2).join(":");
  const slashIndex = ownerRepo.lastIndexOf("/");
  if (slashIndex <= 0) {
    return null;
  }
  return {
    host,
    ...(hostname ? { hostname } : {}),
    owner: ownerRepo.slice(0, slashIndex),
    repo: ownerRepo.slice(slashIndex + 1),
  };
}

/** 扩展参数：请求带 repo 时走 `--repo` + host env，忽略 cwd 的 git 推断（§7.2）。 */
export interface PullRequestRepoParam {
  workspacePath?: string;
  repo?: PullRequestRepoIdentity;
}

/** S5：Git 评论（仓库协作事实，§10.2）。ZCode 只读 + 回复 + resolve，不落库为发现项。 */
export interface PullRequestComment {
  commentId: string;
  author: string;
  body: string;
  /** epoch ms。 */
  createdAt: number;
  /** 缺省 = PR 级；有锚点 = 文件 / 行级。 */
  anchor?: CommentAnchor;
  /** 回复的父评论 id（GitLab 为线程内首条 note id）。 */
  inReplyTo?: string;
  /** 所属线程 id；resolve 以线程为单位（GitLab discussion / GitHub review thread）。 */
  discussionId?: string;
  url: string;
  /** force-push 后平台标记的行级失效评论。 */
  outdated?: boolean;
  /** 平台侧线程是否已 resolved（§8.2）。 */
  resolved?: boolean;
}

export interface PullRequestCommentsRequest extends PullRequestRepoParam {
  ref: PullRequestRef;
}

/** 解决 / 重开 Git 评论线程（§8.2；修复确认闸门联动平台 resolve）。 */
export interface PullRequestResolveDiscussionRequest extends PullRequestRepoParam {
  ref: PullRequestRef;
  discussionId: string;
  resolved: boolean;
}

export interface PullRequestResolveUrlRequest {
  url: string;
}

export interface PullRequestResolveUrlResult {
  ref: PullRequestRef;
  summary: PullRequestSummary;
  /** 变更文件清单（免 clone 评审事实）；不取 patch 全文，agent 自克隆后取 diff（§6）。 */
  files: string[];
}

/** Git 评论的本地修复层（§10.5）：Host 持久化，按 discussionId 关联，不污染平台评论。 */
export type GitCommentFixState = "open" | "fixing" | "recheck" | "fixed";

export interface GitCommentFix {
  discussionId: string;
  fixState: GitCommentFixState;
  /** 落地修复方案（§8.4）。 */
  fixPlan?: string;
  /** 本地改动摘要。 */
  fixDiff?: string;
  /** 用户补充 / 修改要求，进入修复会话并留痕。 */
  userNote?: string;
  /** 修复会话 id：fixing 态懒推进 recheck 的依据。 */
  fixSessionId?: string;
  /** v7.3（§8.7 功能二）：由 PR 评论自动修复产生，按批确认（确认后提交、推送、回复并 resolve）。 */
  autoBatch?: boolean;
  /** v7.3：批次确认后已推送的提交；有值表示代码已在 PR 分支上，重试回复时不再提交。 */
  pushedSha?: string;
  /** v7.3：回复原线程成功后的评论 id；有值表示该线程已回复，重试时跳过。 */
  replyCommentId?: string;
}

/** Git 评论修复层按 MR 归属的键（host:hostname:owner/repo#number）。 */
export function pullRequestRefKey(ref: PullRequestRef, hostname?: string): string {
  return `${ref.host}:${hostname ?? ""}:${ref.owner}/${ref.repo}#${ref.number}`;
}

export interface CommentFixListRequest {
  ref: PullRequestRef;
  /** 自建实例域名；有则并入修复层归属键，避免同名仓库跨实例串状态。 */
  hostname?: string;
}

export interface CommentFixUpsertRequest {
  ref: PullRequestRef;
  /** 自建实例域名；有则并入修复层归属键。 */
  hostname?: string;
  fix: GitCommentFix;
}

/** v7.3 PR 评论自动修复开关（§8.7 功能二）：按 MR 保存在本机，键 = pullRequestRefKey。 */
export interface CommentAutoFixSwitch {
  key: string;
  enabled: boolean;
  /** MR 编号；每次检查按它在开放 MR 中重新定位，确认 MR 仍开放并取最新的 ref。 */
  number: number;
  /** 修复与提交推送所在的本地检出。 */
  workspacePath: string;
  /** PR 源分支；派发前要求当前检出就在这个分支上。 */
  headBranch: string;
  /** 当日轮数所属的本地日期（YYYY-MM-DD），跨日清零。 */
  roundsDate: string;
  roundsCount: number;
  /** epoch ms。 */
  updatedAt: number;
}

export interface CommentAutoFixSwitchSetRequest {
  key: string;
  enabled: boolean;
  number: number;
  workspacePath: string;
  headBranch: string;
}

/** v7.3 认领线程（§8.7 功能二）：占到的线程写成「修复中」占位并计一轮；返回实际占到的线程 id。 */
export interface CommentAutoFixClaimRequest {
  /** 开关键，与修复层归属键相同。 */
  key: string;
  ref: PullRequestRef;
  hostname?: string;
  discussionIds: string[];
}

/**
 * 仓库 / 项目级 CR 默认配置（§10.3）；发起时可临时覆盖，覆盖不回写。
 * 继承顺序：MR/目录 → 所属仓库 → 所属项目 → 内置默认。
 */
export interface CrConfig {
  /** 评审工作流：内置 review / 指定技能名。 */
  workflow: string;
  /** 并入首条输入的技能；缺省 = 不使用。 */
  skill?: string;
  /** 自定义提示词，并入评审首条输入；不削弱只读约束（§12）。 */
  customPrompt?: string;
  /** ACP 后端标识；缺省 = 内置 Agent。 */
  acp?: string;
  /** 会话主 agent 模型；缺省 = 所选执行端默认。 */
  model?: string;
  /** 思考程度；选项由所选模型的推理档位动态决定（THINK-01）。 */
  thinking?: string;
}

/**
 * CrConfig 归属键：仓库（本地 repoRoot）/ 远程仓库（§10.3）。
 * v7 移除 project kind（「按项目」视图废止，§3.1）：存量 cr-config.json 的 project 条目
 * 读取时按未知 kind 跳过、自然失效，不迁移。worktree 发起的继承在编排层解析源仓库 repoRoot。
 */
export type CrConfigScope =
  | { kind: "repo"; repoRoot: string }
  | { kind: "remote-repo"; identity: PullRequestRepoIdentity };

export interface CrConfigListRequest {
  workspacePath: string;
  workspaceIdentity?: string;
}

export interface CrConfigEntry {
  scope: CrConfigScope;
  config: CrConfig;
}

export interface CrConfigSetRequest {
  scope: CrConfigScope;
  config: CrConfig | null;
}

// ── 仓库注册表（S4，§7.1）：本机 `<dataBaseDir>/reviews/repos.json` ──

export interface RegisteredRepo {
  identity: PullRequestRepoIdentity;
  /** 展示名（缺省 repo 名）。 */
  label?: string;
  /** epoch ms。 */
  addedAt: number;
}

export interface RepoRegistryAddRequest {
  repo: PullRequestRepoIdentity;
  label?: string;
}

export interface RepoRegistryRemoveRequest {
  repo: PullRequestRepoIdentity;
}

// ── 仓库分组与标星（v7 §3.1 / §10.6）：本机 `<dataBaseDir>/reviews/repo-groups.json` ──

/**
 * 仓库分组与标星的本机偏好（v7）：键沿用按仓库左列卡的 key
 * （`local:<repoRoot>` / `remote:<host>:<hostname>:<owner>/<repo>`）。
 * 全局本机存储（同 repos.json，不按 workspace 隔离）；标星从页面内存态迁入（刷新不丢）；
 * MR 标星 2026-12-08 起同样落盘（键 `<owner>/<repo>#<number>`）。
 */
export interface RepoGroupsStore {
  /** 组名列表（有序）；空 = 无自定义分组。 */
  groups: string[];
  /** 仓库键 → 组名；未出现 = 未分组。 */
  assignment: Record<string, string>;
  /** 仓库键 → 标星。 */
  starred: Record<string, boolean>;
  /** MR 键（`<owner>/<repo>#<number>`）→ 标星；旧文件缺该字段时读取为空。 */
  starredMrs: Record<string, boolean>;
}

export interface RepoGroupSetRequest {
  repoKey: string;
  /** null = 移出分组。 */
  group: string | null;
}

export interface RepoStarredSetRequest {
  repoKey: string;
  starred: boolean;
}

export interface MrStarredSetRequest {
  /** MR 键：`<owner>/<repo>#<number>`。 */
  mrKey: string;
  starred: boolean;
}

// ── 记录生命周期联动清理（v7 §3.1d）：动作编排层调用，不删会话本体 ──

export interface ReviewsDeleteByWorktreeRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 受管 worktree 根；scope.kind=worktree 且 worktreePath 命中的记录全删。 */
  worktreePath: string;
}

export interface ReviewsDeleteByOriginSessionRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 宿主会话 id；origin=session 且 originSessionId 命中的记录全删（归档 / 删除联动）。 */
  originSessionId: string;
}

/**
 * 单条评审记录删除（2026-12-07 用户实测「按会话的 CR 记录无法删除」）：按 reviewId 精确删一条。
 * 与上面的联动清理不同——那是生命周期自动触发，这是用户在页面上手动删。
 * 只删本机记录（history.json），不动会话本体、不动已发布到 Git 的评论；不可恢复。
 */
export interface ReviewRecordDeleteRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  reviewId: string;
}

// ── 评审记录 / 发现项增量更新（Host 本机状态机与留痕字段）──

/** 发现项可编辑字段补丁（§8.4）：fixPlan / userNote / commentText / disposition，不改状态机。 */
export interface ReviewFindingPatchRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  findingId: string;
  fixPlan?: string;
  userNote?: string;
  commentText?: string;
  disposition?: "fix" | "pub";
  fixSessionId?: string;
  publishedCommentId?: string;
  publishedCommentUrl?: string;
}

/** 评审记录元信息更新：标题 / 处理方式 / 发布模式 / 本次配置快照 / 会话项目（v7.2）。 */
export interface ReviewRecordMetaUpdateRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
  title?: string;
  subtitle?: string;
  handlingMode?: "fix" | "pub";
  publishMode?: "confirm" | "auto";
  runConfig?: CrConfig;
  /** v7.2：发起时选择的会话项目名（新会话归属；会话 tab 分组键）。 */
  sessionProject?: string;
  /** v7.3：自动修复编排状态（§8.7）；发起登记与编排推进共用此入口。 */
  autoFix?: ReviewAutoFixState;
  /** v7.3：自动修复的优先级门槛（§8.7）。 */
  autoFixPriority?: ReviewFinding["priority"];
}

/** v7.3 自动修复编排状态（§8.7）：由 Host 持久化，读取不推断。 */
export interface ReviewAutoFixState {
  /**
   * pending=等待派发（评审未结束，或工作区被占用，见 reason）；
   * dispatched=修复会话已创建（没有 fixSessionId 表示派发中断，重启后回到 pending）；
   * done=已推进到「待确认」；failed=任一步失败（终态，可手动修复）。
   */
  status: "pending" | "dispatched" | "done" | "failed";
  fixSessionId?: string;
  /** 尚未派发的原因或失败原因；详情面板展示。 */
  reason?: string;
  /** epoch ms。 */
  updatedAt: number;
}

/** v7.3 自动修复认领（§8.7）：文件锁内把 pending 改为 dispatched，非 pending 返回 false。 */
export interface ReviewAutoFixClaimRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
}
