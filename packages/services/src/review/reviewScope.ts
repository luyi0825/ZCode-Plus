import type {
  GitDiffTextRequest,
  GitRepositoryRequest,
  PullRequestFileSnapshot,
  PullRequestRef,
  ReviewPlan,
  ReviewRepoPlan,
  ReviewScope,
  ReviewSkippedRoot,
  ReviewSource,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import type { IGitService } from "../git/git.js";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 评审作用域解析（docs/git/code-review-menu-design.md §6.3）。
 * 纯编排：仓库归属与种类探测复用既有 IGitService 方法，diff 复用 getDiffText；
 * MR 来源（S2）经窄端口 getPullRequestFiles 取变更事实（文件清单 + 统计，不内联 patch）；
 * 项目 roots 经窄端口注入，不直接依赖 project-storage 实现。
 */
export interface IReviewScopeService {
  /** 解析出本次评审覆盖的仓库集合与各自的变更事实（不含 diff 文本，§5.2 / §12）。 */
  resolve(params: ReviewScopeResolveParams): Promise<ReviewPlan>;
  /**
   * 范围计数预览（§4.1：范围计数必须在确认前可见）。
   * 只探测仓库归属与 isDirty，不拉 diff 全文。
   */
  preview(params: ReviewScopePreviewParams): Promise<ReviewScopePreview>;
}

export interface ReviewScopeResolveParams {
  scope: ReviewScope;
  /** MR 来源（S2）带 ref；diff 类来源用 sourceId，二者互斥。 */
  pullRequestRef?: PullRequestRef;
  sourceId?: "unstaged" | "staged" | "branch-comparison";
  /** sourceId = branch-comparison 时用；缺省跟当前分支的 upstream 比（与 GitPane branch source 同语义）。 */
  baseRef?: string;
  headRef?: string;
}

export interface ReviewScopePreviewParams {
  scope: ReviewScope;
}

/** 仓库总数不含非仓库 root（§5.1 规则 1）。 */
export interface ReviewScopePreview {
  repoCount: number;
  withChanges: number;
  skippedCount: number;
}

/** 项目 roots 读取端口；由 Host 装配层注入，隔离 project-storage 实现细节。项目不存在时返回 null。 */
export type ProjectRootsPort = (params: {
  hostId: string;
  projectId: string;
}) => Promise<Array<{ rootPath: string; position: number }> | null>;

export interface ReviewScopeServiceDeps {
  gitService: Pick<
    IGitService,
    "getRepositorySummary" | "getWorkspaceRepositoryInfo" | "getDiffText"
  >;
  /**
   * v7 起评审 scope 只有 repo / worktree（project 形态废止），此端口暂无消费方；
   * 保留装配面避免牵连 node.ts，后续按 knip 提示收口。
   */
  getProjectRoots?: ProjectRootsPort;
  /** MR 来源（S2）的平台侧 patch 端口；缺省时 pull-request 来源 resolve 报错 fail-fast。 */
  getPullRequestFiles?: (params: {
    workspacePath: string;
    ref: PullRequestRef;
  }) => Promise<PullRequestFileSnapshot[]>;
}

interface ScopedRoot {
  rootPath: string;
  position: number;
}

/** 收集作用域对应的 root 列表（§6.3 要点 1）：repo / worktree 都是单 root。 */
async function collectRoots(scope: ReviewScope): Promise<ScopedRoot[]> {
  if (scope.kind === "repo") {
    return [{ rootPath: scope.workspacePath, position: 0 }];
  }
  // v7 §3.1b：worktree 是独立工作树，root 即 worktree 根（发现项归属键与修复 cwd 同源）。
  return [{ rootPath: scope.worktreePath, position: 0 }];
}

interface RootProbe {
  rootPath: string;
  repoRoot: string;
  workspaceInRepoPath: string;
  repoKind: "main-tree" | "linked-worktree";
}

/** 逐 root 探测仓库归属与种类（§6.3 要点 2-5）。探测失败（目录被删）进 skippedRoots。 */
async function probeRoots(
  roots: ScopedRoot[],
  deps: ReviewScopeServiceDeps,
): Promise<{ probed: RootProbe[]; skippedRoots: ReviewSkippedRoot[] }> {
  const probed: RootProbe[] = [];
  const skippedRoots: ReviewSkippedRoot[] = [];
  const seenRepoRoots = new Set<string>();

  for (const root of roots) {
    const request: GitRepositoryRequest = { workspacePath: root.rootPath };
    let summary;
    let info;
    try {
      [summary, info] = await Promise.all([
        deps.gitService.getRepositorySummary(request),
        deps.gitService.getWorkspaceRepositoryInfo(request),
      ]);
    } catch {
      skippedRoots.push({ rootPath: root.rootPath, reason: "missing" });
      continue;
    }

    // 非仓库 root 不参与评审、不计入仓库数（§5.1 规则 1、SCOPE-03）。
    if (!summary.isRepository || info.kind === "not-repository") {
      skippedRoots.push({ rootPath: root.rootPath, reason: "not-repository" });
      continue;
    }

    // 按 repoRoot 去重；linked-worktree 的 repoRoot 是独立路径，天然不与 main-tree 合并（§5.1 规则 3）。
    if (seenRepoRoots.has(summary.repoRoot)) {
      continue;
    }
    seenRepoRoots.add(summary.repoRoot);
    probed.push({
      rootPath: root.rootPath,
      repoRoot: summary.repoRoot,
      workspaceInRepoPath: summary.workspaceInRepoPath,
      repoKind: info.kind === "linked-worktree" ? "linked-worktree" : "main-tree",
    });
  }

  return { probed, skippedRoots };
}

function buildSource(params: ReviewScopeResolveParams, sourceId: "unstaged" | "staged" | "branch-comparison"): ReviewSource {
  if (params.pullRequestRef) {
    return { kind: "pull-request", ref: params.pullRequestRef };
  }
  return { kind: "diff", sourceId };
}

/**
 * 由 files patch 统计 +/- 行数（行级 hunk 头不计入）。
 * MR 详情/列表的变更行数展示与评审计划统计共用同一口径；GitLab 列表接口不提供
 * 行数（summary 为 0 占位），详情侧由本函数从 patch 补全。
 */
export function countPatchLines(files: PullRequestFileSnapshot[]): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    if (!file.patch) {
      continue;
    }
    for (const line of file.patch.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) {
        additions += 1;
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        deletions += 1;
      }
    }
  }
  return { additions, deletions };
}

export function createReviewScopeService(deps: ReviewScopeServiceDeps): IReviewScopeService {
  return {
    async resolve(params: ReviewScopeResolveParams): Promise<ReviewPlan> {
      const roots = await collectRoots(params.scope);
      const { probed, skippedRoots } = await probeRoots(roots, deps);
      // v7 §3.1b：worktree 作用域固定分支差异（vs scope 快照的 baseRef），忽略传入的
      // sourceId / baseRef——未暂存 / 已暂存对 worktree 对象无意义（那是 S1 本地变更的事）。
      const worktreeScope = params.scope.kind === "worktree" ? params.scope : null;
      const sourceId = worktreeScope ? "branch-comparison" : (params.sourceId ?? "unstaged");
      const baseRef = worktreeScope ? worktreeScope.baseRef : params.baseRef;
      const source = buildSource(params, sourceId);

      // 单项失败只标 failed，不中断整批（§6.3 要点 6、SCOPE-10）。
      const repos = await Promise.all(
        probed.map(async (probe): Promise<ReviewRepoPlan> => {
          const base: ReviewRepoPlan = {
            repoRoot: probe.repoRoot,
            workspacePath: probe.rootPath,
            workspaceInRepoPath: probe.workspaceInRepoPath,
            repoKind: probe.repoKind,
            source,
            files: [],
            additions: 0,
            deletions: 0,
            ...(baseRef !== undefined ? { baseRef } : {}),
            ...(params.headRef !== undefined ? { headRef: params.headRef } : {}),
            status: "pending",
          };
          const request: GitDiffTextRequest = {
            workspacePath: probe.rootPath,
            sourceId,
            baseRef,
            headRef: params.headRef,
          };
          try {
            if (params.pullRequestRef) {
              // S2：MR 来源经平台侧端口取变更事实（§8.1）；patch 只用于统计，
              // 不进评审输入——diff 由 agent 按 SKILL.md 自取（§12）。
              if (!deps.getPullRequestFiles) {
                throw new Error("Pull-request diff port is not available on this host.");
              }
              const files = await deps.getPullRequestFiles({
                workspacePath: probe.rootPath,
                ref: params.pullRequestRef,
              });
              const counts = countPatchLines(files);
              return {
                ...base,
                files: files.map((file) => file.path),
                additions: counts.additions,
                deletions: counts.deletions,
              };
            }
            const diff = await deps.gitService.getDiffText(request);
            // getDiffText 也会返回全文；这里只消费事实（清单 / 统计），
            // 全文不进评审输入（§12：输入不内联 diff）。
            return {
              ...base,
              files: diff.files,
              additions: diff.additions,
              deletions: diff.deletions,
            };
          } catch (error) {
            return {
              ...base,
              status: "failed",
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );

      return {
        target: { scope: params.scope, source },
        repos,
        skippedRoots,
        createdAt: Date.now(),
      };
    },

    async preview(params: ReviewScopePreviewParams): Promise<ReviewScopePreview> {
      const roots = await collectRoots(params.scope);
      const { probed, skippedRoots } = await probeRoots(roots, deps);
      let withChanges = 0;
      for (const probe of probed) {
        try {
          const summary = await deps.gitService.getRepositorySummary({
            workspacePath: probe.rootPath,
          });
          if (summary.isDirty) {
            withChanges += 1;
          }
        } catch {
          // 预览是辅助信息；单个仓库探测失败不阻塞计数展示。
        }
      }
      return {
        repoCount: probed.length,
        withChanges,
        skippedCount: skippedRoots.length,
      };
    },
  };
}

export const IReviewScopeService = createServiceDescriptor<IReviewScopeService>(
  ServiceChannels.ReviewScope,
);
