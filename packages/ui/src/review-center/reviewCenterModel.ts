/**
 * 审查中心的对象模型与展示投影（docs/git/code-review-menu-design.md §3、§8、§10.5）。
 * 纯函数：对象匹配 / 问题聚合 / 计数 / 继承配置解析；不发起 IO，不持有状态。
 */
import type {
  CrConfig,
  CrConfigEntry,
  GitCommentFix,
  GitRepositorySummary,
  PullRequestComment,
  PullRequestRef,
  PullRequestRepoIdentity,
  PullRequestSummary,
  RegisteredRepo,
  ReviewFinding,
  ReviewFindingState,
  ReviewRecord,
} from "./contract.js";
import { parseRemoteReviewRepoKey, pullRequestRepoKey } from "./contract.js";

/** 发现项修复态展示标签（§10.4 四态 + 终态）。 */
export const FINDING_STATE_LABEL: Record<ReviewFindingState, string> = {
  open: "待修复",
  fixing: "修复中",
  recheck: "待确认",
  fixed: "已修复",
  published: "已发布",
  ignored: "已忽略",
  dismissed: "误报",
};

export const PRIORITY_LABEL = { 0: "P0", 1: "P1", 2: "P2", 3: "P3" } as const;

/** 按仓库左列卡（本地探测 + 远程注册表，§3.1）。原在 useReviewCenter，下沉此处断动作 hook 的环。 */
export interface ReviewRepoGroup {
  key: string;
  kind: "local" | "remote";
  name: string;
  /** 本地 = workspacePath；远程 = hostname 前缀 + owner/repo 展示路径。 */
  path: string;
  /** 本地仓库身份键。 */
  repoRoot?: string;
  workspacePath?: string;
  /** 仓库身份：远程卡来自注册表；本地卡来自推送远程解析（§7.4 匹配）。 */
  identity?: PullRequestRepoIdentity;
  /** 本地命中克隆时补充的身份展示路径（hostname/owner/repo），渲染用；path 仍是本地磁盘路径。 */
  remotePath?: string;
  isDirty?: boolean;
  starred?: boolean;
  prs: PullRequestSummary[];
  /** MR 列表已加载过（本会话内存续用；刷新/重新打开不闪空）。 */
  prsLoaded?: boolean;
  /** MR 列表加载中（点谁加载谁，LAZY-01）；与 prsLoaded 互斥使用。 */
  prsLoading?: boolean;
  prError?: string;
}

/**
 * 按仓库左列组装（IMPORT-01，2026-12-04 用户裁决：列表 = 「我添加的清单」）。
 * 纯本地仓库不再自动立卡：本地探测只用于把命中注册表的克隆并进对应卡（点亮本地处理，§7.4），
 * 同身份多克隆只取第一个（仓库只展示一条）；未命中本地克隆的注册表条目成纯远程卡（免 clone）。
 * MR 列表跨刷新内存续用：同 key 沿用 previousGroups 已加载数据，不闪空（LAZY-01）。
 */
export function buildRepoGroups(params: {
  probed: Array<
    { summary: GitRepositorySummary; identity: PullRequestRepoIdentity | null } | null
  >;
  registered: RegisteredRepo[];
  previousGroups: ReviewRepoGroup[];
}): ReviewRepoGroup[] {
  const { probed, registered, previousGroups } = params;
  const previousByKey = new Map(previousGroups.map((group) => [group.key, group]));
  const nextGroups: ReviewRepoGroup[] = [];
  const seenRepoRoots = new Set<string>();
  const seenIdentityKeys = new Set<string>();
  for (const probe of probed) {
    if (!probe || seenRepoRoots.has(probe.summary.repoRoot)) continue;
    seenRepoRoots.add(probe.summary.repoRoot);
    const identity = probe.identity;
    if (!identity) continue;
    const identityKey = pullRequestRepoKey(identity);
    if (
      seenIdentityKeys.has(identityKey) ||
      !registered.some((entry) => pullRequestRepoKey(entry.identity) === identityKey)
    ) {
      continue;
    }
    seenIdentityKeys.add(identityKey);
    const key = `local:${probe.summary.repoRoot}`;
    const previous = previousByKey.get(key);
    nextGroups.push({
      key,
      kind: "local",
      name: repoName(probe.summary.repoRoot),
      // 仓库卡代表整个仓库，工作区取 repoRoot（探测入口可能是项目子目录）。
      path: probe.summary.repoRoot,
      repoRoot: probe.summary.repoRoot,
      workspacePath: probe.summary.repoRoot,
      identity,
      isDirty: probe.summary.isDirty,
      // §7.4 合并标记：副标题显示 hostname/owner/repo + 已克隆；移除添加后整卡消失。
      remotePath: `${identity.hostname ?? identity.host}/${identity.owner}/${identity.repo}`,
      ...(previous?.prsLoaded
        ? {
            prs: previous.prs,
            prsLoaded: true,
            ...(previous.prError ? { prError: previous.prError } : {}),
          }
        : { prs: [] }),
    });
  }
  for (const entry of registered) {
    const identityKey = pullRequestRepoKey(entry.identity);
    if (seenIdentityKeys.has(identityKey)) continue;
    const key = `remote:${identityKey}`;
    const previous = previousByKey.get(key);
    nextGroups.push({
      key,
      kind: "remote",
      name: entry.label ?? entry.identity.repo,
      path: `${entry.identity.hostname ?? entry.identity.host}/${entry.identity.owner}/${entry.identity.repo}`,
      identity: entry.identity,
      ...(previous?.prsLoaded
        ? {
            prs: previous.prs,
            prsLoaded: true,
            ...(previous.prError ? { prError: previous.prError } : {}),
          }
        : { prs: [] }),
    });
  }
  return nextGroups;
}

/** 目录名（仓库卡展示名），与 useRepoImport 的 dirName 同口径。 */
function repoName(workspacePath: string): string {
  const parts = workspacePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? workspacePath;
}

/** 发现项流水线分组：未走完 = 未解决；published 归 Git 评论跟踪，不算未解决（§10.5）。 */
export function isFindingResolved(finding: ReviewFinding): boolean {
  return (
    finding.state === "fixed" ||
    finding.state === "published" ||
    finding.state === "ignored" ||
    finding.state === "dismissed"
  );
}

export function isFindingOpen(finding: ReviewFinding): boolean {
  return !isFindingResolved(finding);
}

/** Git 评论本地修复层标签（§10.5）。 */
export const COMMENT_FIX_STATE_LABEL: Record<GitCommentFix["fixState"], string> = {
  open: "待修复",
  fixing: "修复中",
  recheck: "待确认",
  fixed: "已修复",
};

/** 评审对象（工作台导航的实体）：本地变更 / MR / worktree 分支 / 非 git 目录（§3.1）。 */
export type ReviewObject =
  | {
      kind: "local";
      /** repoRoot 是对象身份键（§2）。 */
      repoRoot: string;
      workspacePath: string;
      name: string;
    }
  | {
      kind: "pull-request";
      ref: PullRequestRef;
      summary: PullRequestSummary;
      /** 本地仓库 MR 带 cwd（修复 / 行级发布可用）；远程仓库对象无。 */
      workspacePath?: string;
      /** 本地 MR 的仓库身份键（CR 配置继承链用）。 */
      repoRoot?: string;
      /** 远程仓库身份（免 clone 链路的 host env / --repo 依据）。 */
      repoIdentity?: PullRequestRepoIdentity;
    }
  | {
      /** v7 §3.1b：受管 worktree = 分支工作现场，CR = 分支 vs 合并目标。 */
      kind: "worktree";
      /** worktree 根 = 对象身份键 + 修复会话 cwd（独立工作树）。 */
      worktreePath: string;
      /** 合并目标分支快照（发起时定，防漂移；重新评审 = 新记录）。 */
      baseRef: string;
      name: string;
      /** 检出的分支名（展示用）。 */
      branch?: string;
      /** 源仓库根（CrConfig 继承解析用，spec §10.6：worktree 继承源仓库配置）。 */
      sourceRepoRoot?: string;
    }
  | { kind: "not-repo"; path: string; name: string };

/** 对象身份键：详情加载已有状态与问题归属的匹配依据（§3.1 工作台加载已有状态）。 */
export function reviewObjectKey(obj: ReviewObject): string {
  if (obj.kind === "local") {
    return `local:${obj.repoRoot}`;
  }
  if (obj.kind === "pull-request") {
    return `pr:${obj.ref.host}:${obj.ref.owner}/${obj.ref.repo}#${obj.ref.number}`;
  }
  if (obj.kind === "worktree") {
    return `worktree:${obj.worktreePath}`;
  }
  return `notrepo:${obj.path}`;
}

/**
 * 记录是否属于对象：MR 对象按 ref 精确匹配；本地 / worktree 对象按 scope 归属键匹配。
 * 跨记录聚合：同一对象的多次评审（重新评审新开会话）问题合并展示（§3.1）。
 */
export function recordBelongsToObject(record: ReviewRecord, obj: ReviewObject): boolean {
  const { target } = record;
  if (obj.kind === "pull-request") {
    if (target.source.kind !== "pull-request") {
      return false;
    }
    const ref = target.source.ref;
    return (
      ref.host === obj.ref.host &&
      ref.owner === obj.ref.owner &&
      ref.repo === obj.ref.repo &&
      ref.number === obj.ref.number
    );
  }
  if (obj.kind === "worktree") {
    // v7 §3.1b：worktree 记录按 worktreePath 命中（baseRef 快照随记录走，展示用旧口径）。
    return (
      target.scope.kind === "worktree" && target.scope.worktreePath === obj.worktreePath
    );
  }
  // 本地 / 非 git 目录：scope 的 repoRoot 命中即归属（diff 子来源不细分，问题都挂在仓库上）。
  const scopeRepoRoot =
    target.scope.kind === "repo"
      ? target.scope.repoRoot
      : target.scope.kind === "external-repo"
        ? target.scope.repoRoot
        : null;
  if (obj.kind === "local") {
    return scopeRepoRoot === obj.repoRoot;
  }
  return false;
}

/**
 * 对象下的全部记录（含历史重新评审），按创建时间倒序。
 * v7 §3.1c 分账：origin=session 的记录归会话 tab，不进对象视图——两边集合不相交，
 * 一条记录一个归属。
 */
export function recordsForObject(records: ReviewRecord[], obj: ReviewObject): ReviewRecord[] {
  return records
    .filter((record) => record.origin !== "session")
    .filter((record) => recordBelongsToObject(record, obj))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** 对象聚合的全部发现项（跨记录）。 */
export function findingsForObject(records: ReviewRecord[], obj: ReviewObject): ReviewFinding[] {
  return recordsForObject(records, obj).flatMap((record) => record.findings);
}

/** 发现项按状态计数（对象详情状态行 / 项目聚合条共用）。 */
export interface FindingCounts {
  total: number;
  open: number;
  fixing: number;
  recheck: number;
  fixed: number;
  published: number;
  closed: number;
  unresolved: number;
}

export function countFindings(findings: ReviewFinding[]): FindingCounts {
  const counts: FindingCounts = {
    total: findings.length,
    open: 0,
    fixing: 0,
    recheck: 0,
    fixed: 0,
    published: 0,
    closed: 0,
    unresolved: 0,
  };
  for (const finding of findings) {
    switch (finding.state) {
      case "open": {
        counts.open += 1;
        break;
      }
      case "fixing": {
        counts.fixing += 1;
        break;
      }
      case "recheck": {
        counts.recheck += 1;
        break;
      }
      case "fixed": {
        counts.fixed += 1;
        break;
      }
      case "published": {
        counts.published += 1;
        break;
      }
      case "ignored":
      case "dismissed": {
        counts.closed += 1;
        break;
      }
    }
    if (isFindingOpen(finding)) {
      counts.unresolved += 1;
    }
  }
  return counts;
}

/** Git 评论计数：平台解决态 + 修复态（合并本地修复层后，§10.5 双行）。 */
export function countComments(
  comments: PullRequestComment[],
  fixes: Record<string, GitCommentFix>,
): {
  unresolved: number;
  resolved: number;
  open: number;
  fixing: number;
  recheck: number;
  fixed: number;
} {
  const threads = new Map<string, boolean>();
  for (const comment of comments) {
    if (comment.discussionId && comment.resolved !== undefined) {
      threads.set(comment.discussionId, comment.resolved);
    }
  }
  let unresolved = 0;
  let resolvedCount = 0;
  for (const resolved of threads.values()) {
    if (resolved) {
      resolvedCount += 1;
    } else {
      unresolved += 1;
    }
  }
  const fixCounts = { open: 0, fixing: 0, recheck: 0, fixed: 0 };
  for (const fix of Object.values(fixes)) {
    fixCounts[fix.fixState] += 1;
  }
  return { unresolved, resolved: resolvedCount, ...fixCounts };
}

/** MR评论内容投影：可编辑评论缺省文案（§8.3 发现项即评论）。 */
export function findingCommentText(finding: ReviewFinding): string {
  if (finding.commentText) {
    return finding.commentText;
  }
  const location = finding.file
    ? `${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`
    : "";
  return [
    `[${PRIORITY_LABEL[finding.priority]}] ${finding.title}`,
    location ? `位置：${location}` : "",
    "",
    finding.detail,
    finding.suggestion ? `\n建议：${finding.suggestion}` : "",
  ]
    .filter((line) => line !== undefined)
    .join("\n")
    .trim();
}

/** 修复方案缺省文案：出方案弹层的初始建议（§8.4 可编辑）。 */
export function defaultFixPlan(finding: ReviewFinding): string {
  if (finding.fixPlan) {
    return finding.fixPlan;
  }
  const location = finding.file
    ? `${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`
    : "相关代码";
  return `在 ${location} 修复「${finding.title}」：${finding.detail}${finding.suggestion ? ` 建议：${finding.suggestion}` : ""}`;
}

/**
 * CR 配置继承解析（§8.3）：MR/目录 → 所属仓库 → 内置默认（v7 起无项目级，§10.6）。
 * worktree 发起走源仓库的 repo 作用域（继承链构造处传入 sourceRepoRoot）。
 * entries 是 Host 全量配置列表；UI 按继承链取第一个命中的字段级合并结果。
 */
export function resolveCrConfig(
  entries: CrConfigEntry[],
  chain: Array<{ key: string; scope: CrConfigEntry["scope"] }>,
): CrConfig {
  const merged: CrConfig = { workflow: "review" };
  for (const { key } of chain) {
    const entry = entries.find((candidate) => crConfigEntryKey(candidate) === key);
    if (!entry) {
      continue;
    }
    // 字段级继承：上层只填自己配置过的字段，下层未配置字段继续向上找。
    // 早期版本曾把原型文案整串存进 workflow，读取时归一回内置 id「review」。
    const workflow =
      entry.config.workflow === "内置默认（review）" ? "review" : entry.config.workflow;
    merged.workflow = workflow || merged.workflow;
    if (entry.config.skill !== undefined) merged.skill = entry.config.skill;
    if (entry.config.customPrompt !== undefined) merged.customPrompt = entry.config.customPrompt;
    if (entry.config.acp !== undefined) merged.acp = entry.config.acp;
    if (entry.config.model !== undefined) merged.model = entry.config.model;
    if (entry.config.thinking !== undefined) merged.thinking = entry.config.thinking;
  }
  return merged;
}

/** 与 crConfigStore 的存储键同一形状（UI 侧重建，避免引入 node 依赖）；v7 起无 project 键。 */
export function crConfigEntryKey(entry: CrConfigEntry): string {
  const { scope } = entry;
  if (scope.kind === "repo") {
    return `repo:${scope.repoRoot}`;
  }
  return `remote:${scope.identity.host}:${scope.identity.hostname ?? ""}:${scope.identity.owner}/${scope.identity.repo}`;
}

/** external-repo 作用的 repoRoot → 远程仓库身份（Git 评论 / resolve / 免 clone 动作用）。 */
export function repoIdentityFromRepoRoot(repoRoot: string): PullRequestRepoIdentity | null {
  return parseRemoteReviewRepoKey(repoRoot);
}

/** 记录的 MR ref（发布 / 评论 / resolve 动作的定位依据）。 */
export function recordPullRequestRef(record: ReviewRecord): PullRequestRef | null {
  return record.target.source.kind === "pull-request" ? record.target.source.ref : null;
}

/** 记录的远程仓库身份（external-repo 作用时从 repoRoot 解析）。 */
export function recordRepoIdentity(record: ReviewRecord): PullRequestRepoIdentity | null {
  if (record.target.scope.kind !== "external-repo") {
    return null;
  }
  return repoIdentityFromRepoRoot(record.target.scope.repoRoot);
}

/** 对象 → MR 动作定位（评论 / resolve / 修复 / 发布）：本地走 cwd，远程走 identity。 */
export function locationOfObject(obj: ReviewObject): PullRequestLocationShape | null {
  if (obj.kind !== "pull-request") {
    return null;
  }
  if (obj.workspacePath) {
    return { ref: obj.ref, workspacePath: obj.workspacePath };
  }
  return obj.repoIdentity ? { ref: obj.ref, repo: obj.repoIdentity } : { ref: obj.ref };
}

/** MR 动作定位参数形状（与 useReviewCenter 的 PullRequestLocation 结构一致，避免环依赖）。 */
export interface PullRequestLocationShape {
  ref: PullRequestRef;
  workspacePath?: string;
  repo?: PullRequestRepoIdentity;
  replyTargetId?: string;
}

/** 仓库组的 MR 对象：本地仓库带 cwd / repoRoot，远程仓库带 identity。
 *  返回恒为 pull-request 形态（收窄单形，批量 CR 与单 MR 发起共用，不必再收窄）。 */
export function mrObjectOf(
  group: {
    kind: "local" | "remote";
    name: string;
    workspacePath?: string;
    repoRoot?: string;
    identity?: PullRequestRepoIdentity;
  },
  summary: PullRequestSummary,
): Extract<ReviewObject, { kind: "pull-request" }> {
  const isLocal = group.kind === "local" && group.workspacePath;
  return {
    kind: "pull-request",
    ref: summary.ref,
    summary,
    ...(isLocal
      ? {
          workspacePath: group.workspacePath,
          ...(group.repoRoot ? { repoRoot: group.repoRoot } : {}),
        }
      : {}),
    ...(group.identity ? { repoIdentity: group.identity } : {}),
  };
}

/** 外部评审记录 → PR 对象（身份键解析远程仓库；无 ref 的记录不可打开，不猜）。 */
export function externalRecordObject(record: ReviewRecord): ReviewObject | null {
  if (record.target.source.kind !== "pull-request") return null;
  const ref = record.target.source.ref;
  const identity =
    record.target.scope.kind === "external-repo"
      ? (repoIdentityFromRepoRoot(record.target.scope.repoRoot) ?? undefined)
      : undefined;
  return {
    kind: "pull-request",
    ref,
    summary: {
      ref,
      title: record.subtitle ?? record.title ?? `#${ref.number}`,
      state: "open",
      author: "",
      isDraft: false,
      updatedAt: record.createdAt,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
    },
    ...(identity ? { repoIdentity: identity } : {}),
  };
}

/** 远程注册表条目的身份键匹配。 */
export function registeredRepoKey(repo: PullRequestRepoIdentity): string {
  return pullRequestRepoKey(repo);
}

/** 对象主标题（列表与详情头部）。 */
export function reviewObjectTitle(obj: ReviewObject): { title: string; subtitle?: string } {
  if (obj.kind === "local") {
    return { title: `${obj.name} 本地变更`, subtitle: "本地未提交（无 MR，不发表评论）" };
  }
  if (obj.kind === "pull-request") {
    return {
      title: `${obj.ref.owner}/${obj.ref.repo} #${obj.ref.number}`,
      subtitle: obj.summary.title,
    };
  }
  if (obj.kind === "worktree") {
    return {
      title: `${obj.name} worktree`,
      subtitle: `${obj.branch ? `${obj.branch} → ` : ""}${obj.baseRef}（合并前质量门，无 MR 评论）`,
    };
  }
  return { title: obj.name, subtitle: "非 git 目录：无 diff / CR / MR 能力" };
}
