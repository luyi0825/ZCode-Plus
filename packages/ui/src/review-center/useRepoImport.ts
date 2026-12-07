// 从项目导入仓库（2026-12-04 用户需求，配合「按仓库 = 我添加的清单」裁决）：选项目 →
// 扫描关联目录（root 本身 + 一层子目录）→ 勾选批量加入注册表。扫描 = listGitRepoCandidates
// （fs 预筛，亚秒）+ getRepositorySummary / resolveRepoIdentity 复核身份。去重三处兜住：
// 同 repoRoot 探测去重、同身份多克隆合并一行（paths 列出全部位置）、已添加标记默认不勾。
import { useCallback, useMemo, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { pullRequestRepoKey } from "@zcode/shared";
import type { GitRepoCandidate, PullRequestRepoIdentity } from "@zcode/shared";

/** 可选扫描项目（VirtualProject 的最小投影）。 */
export interface RepoImportProject {
  name: string;
  roots: string[];
}

/** 清单行：同身份（同一仓库）的多个克隆合并为一行。 */
export interface RepoImportCandidate {
  /** 身份键（同键合并 / 勾选主键）；无法识别地址的行用 no-identity:<repoRoot> 占位。 */
  key: string;
  /** 仓库名（目录名）。 */
  name: string;
  /** 该仓库的所有克隆位置。 */
  paths: string[];
  /** 解析出的仓库身份；null = origin 缺失或不可解析（不可勾选导入）。 */
  identity: PullRequestRepoIdentity | null;
}

/** 同仓库同名 + 同托管实例（hostname 缺省回落 host）：地址组路径不同 = 迁移前后的老地址。 */
function sameRepoInstance(
  a: PullRequestRepoIdentity,
  b: PullRequestRepoIdentity,
): boolean {
  return a.repo === b.repo && (a.hostname ?? a.host) === (b.hostname ?? b.host);
}

export function useRepoImport(params: {
  /** 注册表现状（标「已添加」）；确认导入后的列表刷新由 onImportDone 负责。 */
  registeredRepos: Array<{ identity: PullRequestRepoIdentity }>;
  onImportDone: () => Promise<void>;
}) {
  const { registeredRepos, onImportDone } = params;
  const services = useServices();
  const historyService = services.reviewHistoryService;
  const projectService = services.projectService;
  const gitService = services.gitService;
  const pullRequestService = services.pullRequestService;

  const [importOpen, setImportOpen] = useState(false);
  const [projects, setProjects] = useState<RepoImportProject[]>([]);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<RepoImportCandidate[]>([]);
  const [checkedKeys, setCheckedKeys] = useState<ReadonlySet<string>>(new Set());
  const [importing, setImporting] = useState(false);

  /** 目录名（root 探测行展示用），与 useReviewCenter 的 repoName 同口径。 */
  function dirName(path: string): string {
    const parts = path.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? path;
  }

  /** 扫描一个项目的全部关联目录：root 本身 + 一层子目录；单 root 失败不中断其余。 */
  const scanProject = useCallback(
    async (project: RepoImportProject): Promise<void> => {
      if (!gitService || !pullRequestService) {
        setScanError("当前宿主未提供 git 服务，无法扫描");
        return;
      }
      setScanning(true);
      setScanError(null);
      setCandidates([]);
      setCheckedKeys(new Set());
      try {
        const byKey = new Map<string, RepoImportCandidate>();
        const probePath = async (path: string, name: string): Promise<void> => {
          try {
            const summary = await gitService.getRepositorySummary({ workspacePath: path });
            if (!summary.isRepository) return;
            const repoRoot = summary.repoRoot;
            if ([...byKey.values()].some((row) => row.paths.includes(repoRoot))) return;
            const identity = await pullRequestService
              .resolveRepoIdentity({ workspacePath: repoRoot })
              .catch(() => null);
            const key = identity
              ? pullRequestRepoKey(identity)
              : `no-identity:${repoRoot}`;
            const existing = byKey.get(key);
            if (existing) {
              // 同一仓库的多处克隆：合并在一行，位置都列出来。
              if (!existing.paths.includes(repoRoot)) existing.paths.push(repoRoot);
              return;
            }
            byKey.set(key, { key, name, paths: [repoRoot], identity });
          } catch {
            // 探测失败（不可读、非 git）跳过，与列表加载同口径。
          }
        };
        for (const root of project.roots) {
          // root 本身（可能是仓库，也可能只是装着一堆仓库的普通目录）。
          await probePath(root, dirName(root));
          let children: GitRepoCandidate[] = [];
          try {
            children = await gitService.listGitRepoCandidates({ directory: root });
          } catch (thrown) {
            // 修复（2026-12-04 实测）：此前的「目录不可读」是误导——目录实际能读时这里的
            // 抛错多半来自调用层（如 Host 端还是旧代码没有该新方法、目录被占用等）。
            // 如实透出底层错误，让真实原因可见。
            const reason = thrown instanceof Error ? thrown.message : String(thrown);
            setScanError(`扫描目录失败：${root}（${reason}）`);
            continue;
          }
          for (const child of children) {
            await probePath(child.path, child.name);
          }
        }
        setCandidates([...byKey.values()]);
      } finally {
        setScanning(false);
      }
    },
    [gitService, pullRequestService],
  );

  /** 打开弹窗：读本地项目列表并扫第一个；多项目可切换（切换即重扫）。 */
  const openImport = useCallback(async () => {
    setImportOpen(true);
    setScanError(null);
    setCandidates([]);
    setCheckedKeys(new Set());
    setSelectedProject(null);
    if (!projectService) {
      setScanError("当前宿主未提供项目服务，无法扫描");
      return;
    }
    const all = await projectService.readProjects().catch(() => []);
    const local = all
      .filter((project) => !project.deleted && project.hostId === "local")
      .map((project) => ({
        name: project.name,
        roots: project.roots.map((root) => root.rootPath),
      }));
    setProjects(local);
    const first = local[0];
    if (first) {
      setSelectedProject(first.name);
      await scanProject(first);
    }
  }, [projectService, scanProject]);

  const selectProject = useCallback(
    (name: string) => {
      setSelectedProject(name);
      const project = projects.find((candidate) => candidate.name === name);
      if (project) void scanProject(project);
    },
    [projects, scanProject],
  );

  /**
   * 同名同实例已在列表（IMPORT-01 补充，2026-12-04 实测）：本地克隆 origin 是老地址
   * （仓库迁移后 404）时，身份键与注册表对不上，按地址对账会把它当新仓库放行导入，
   * 导入后列表多一张 404 死卡（用户实测裁定不可放行）。仓库同名 + 同托管实例即视为已存在。
   */
  const sameNameKeys = useMemo(
    () =>
      new Set(
        candidates.flatMap((row) => {
          const identity = row.identity;
          if (identity === null) return [];
          const exactMatch = registeredRepos.some(
            (entry) => pullRequestRepoKey(entry.identity) === pullRequestRepoKey(identity),
          );
          if (exactMatch) return [];
          return registeredRepos.some((entry) => sameRepoInstance(entry.identity, identity))
            ? [row.key]
            : [];
        }),
      ),
    [candidates, registeredRepos],
  );

  /** 可勾选的行 = 身份解析成功且未在注册表（已添加的重勾无意义）。 */
  const selectableKeys = useMemo(
    () =>
      new Set(
        candidates.flatMap((row) => {
          const identity = row.identity;
          return (
            identity !== null &&
            !registeredRepos.some(
              (entry) => pullRequestRepoKey(entry.identity) === pullRequestRepoKey(identity),
            ) &&
            !sameNameKeys.has(row.key)
          )
            ? [row.key]
            : [];
        }),
      ),
    [candidates, registeredRepos, sameNameKeys],
  );

  function toggleChecked(key: string) {
    setCheckedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else if (selectableKeys.has(key)) {
        next.add(key);
      }
      return next;
    });
  }

  const allSelected =
    selectableKeys.size > 0 && [...selectableKeys].every((key) => checkedKeys.has(key));

  function toggleAll() {
    setCheckedKeys(allSelected ? new Set() : new Set(selectableKeys));
  }

  /** 确认导入：逐行写入注册表（identity 非空才可勾选），完成后交给页面刷新列表。 */
  const confirmImport = useCallback(async (): Promise<void> => {
    if (!historyService) return;
    setImporting(true);
    try {
      for (const row of candidates) {
        if (!row.identity || !checkedKeys.has(row.key)) continue;
        await historyService.addRegisteredRepo({ repo: row.identity });
      }
      await onImportDone();
      setImportOpen(false);
    } finally {
      setImporting(false);
    }
  }, [candidates, checkedKeys, historyService, onImportDone]);

  return {
    importOpen,
    openImport,
    closeImport: () => setImportOpen(false),
    projects,
    selectedProject,
    selectProject,
    scanning,
    scanError,
    /** 行的「已添加」标记渲染前再算（registeredRepos 变化即生效）。 */
    addedKeys: useMemo(
      () =>
        new Set(
          candidates.flatMap((row) => {
            const identity = row.identity;
            return (
              identity !== null &&
              registeredRepos.some(
                (entry) => pullRequestRepoKey(entry.identity) === pullRequestRepoKey(identity),
              )
            )
              ? [row.key]
              : [];
          }),
        ),
      [candidates, registeredRepos],
    ),
    candidates,
    checkedKeys,
    toggleChecked,
    allSelected,
    toggleAll,
    importing,
    confirmImport,
    /** 地址不同但同名同实例的行（老地址迁移场景），禁勾并标「同名仓库已在列表」。 */
    sameNameKeys,
    /** 当前 Host 无评审服务时导入不可用（与添加仓库同口径提示）。 */
    unavailable: !historyService,
  };
}

/** 导入弹窗容器形状（ReviewCenterDialogs 装配用）。 */
export type UseRepoImportResult = ReturnType<typeof useRepoImport>;
