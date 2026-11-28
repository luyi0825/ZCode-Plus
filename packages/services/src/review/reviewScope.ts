import type {
  GitDiffTextRequest,
  GitRepositoryRequest,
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
 * 项目 roots 经窄端口注入，不直接依赖 project-storage 实现。
 */
export interface IReviewScopeService {
  /** 解析出本次评审覆盖的仓库集合与各自的 diff（§5.2 ReviewPlan）。 */
  resolve(params: ReviewScopeResolveParams): Promise<ReviewPlan>;
  /**
   * 范围计数预览（§4.1：范围计数必须在确认前可见）。
   * 只探测仓库归属与 isDirty，不拉 diff 全文。
   */
  preview(params: ReviewScopePreviewParams): Promise<ReviewScopePreview>;
}

export interface ReviewScopeResolveParams {
  scope: ReviewScope;
  sourceId: "unstaged" | "staged" | "branch-comparison";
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
export type ProjectRootsPort = (
  params: { hostId: string; projectId: string },
) => Promise<Array<{ rootPath: string; position: number }> | null>;

export interface ReviewScopeServiceDeps {
  gitService: Pick<
    IGitService,
    "getRepositorySummary" | "getWorkspaceRepositoryInfo" | "getDiffText"
  >;
  getProjectRoots: ProjectRootsPort;
}

interface ScopedRoot {
  rootPath: string;
  position: number;
}

/** 收集作用域对应的 root 列表（§6.3 要点 1）；项目不存在时 fail-fast。 */
async function collectRoots(
  scope: ReviewScope,
  deps: ReviewScopeServiceDeps,
): Promise<ScopedRoot[]> {
  if (scope.kind === "repo") {
    return [{ rootPath: scope.workspacePath, position: 0 }];
  }
  const roots = await deps.getProjectRoots({ hostId: scope.hostId, projectId: scope.projectId });
  if (!roots) {
    throw new Error(`Project ${scope.projectId} does not exist on host ${scope.hostId}.`);
  }
  // 按 position 升序：同仓库去重时保留 position 最小的 root 作为工作区（§6.3 要点 4）。
  return [...roots].sort((a, b) => a.position - b.position);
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

function buildSource(params: ReviewScopeResolveParams): ReviewSource {
  return { kind: "diff", sourceId: params.sourceId };
}

export function createReviewScopeService(deps: ReviewScopeServiceDeps): IReviewScopeService {  return {
    async resolve(params: ReviewScopeResolveParams): Promise<ReviewPlan> {
      const roots = await collectRoots(params.scope, deps);
      const { probed, skippedRoots } = await probeRoots(roots, deps);
      const source = buildSource(params);

      // 单项失败只标 failed，不中断整批（§6.3 要点 6、SCOPE-10）。
      const repos = await Promise.all(
        probed.map(async (probe): Promise<ReviewRepoPlan> => {
          const base: ReviewRepoPlan = {
            repoRoot: probe.repoRoot,
            workspacePath: probe.rootPath,
            workspaceInRepoPath: probe.workspaceInRepoPath,
            repoKind: probe.repoKind,
            source,
            diffText: "",
            files: [],
            additions: 0,
            deletions: 0,
            status: "pending",
          };
          const request: GitDiffTextRequest = {
            workspacePath: probe.rootPath,
            sourceId: params.sourceId,
            baseRef: params.baseRef,
            headRef: params.headRef,
          };
          try {
            const diff = await deps.gitService.getDiffText(request);
            return {
              ...base,
              diffText: diff.text,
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
      const roots = await collectRoots(params.scope, deps);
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
