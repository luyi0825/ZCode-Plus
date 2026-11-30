import { useCallback, useEffect, useMemo, useState } from "react";
import { textFromZCodeMessageParts } from "@zcode/shared";
import { pullRequestRepoKey } from "@zcode/shared";
import { extractAssistantCodeComments } from "@/lib/assistantCodeComment.js";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { useFindingPublisher } from "./useFindingPublisher.js";
import type {
  CommentAnchor,
  CrConfigEntry,
  CrConfigScope,
  GitCommentFix,
  PullRequestComment,
  PullRequestFileSnapshot,
  PullRequestRef,
  PullRequestRepoIdentity,
  PullRequestSummary,
  RegisteredRepo,
  ReviewCommentDraft,
  ReviewFinding,
  ReviewFindingInput,
  ReviewFindingPatchRequest,
  ReviewFindingState,
  ReviewRecord,
} from "./contract.js";
import { recordPullRequestRef, recordRepoIdentity } from "./reviewCenterModel.js";

/**
 * 未关联工作区时的评审记录作用域（外部 PR / 仓库评审，设计 §9）。
 * 记录按 workspaceKey 隔离存储；外部目标没有本地工作区，用固定键保证仍可列出与发布。
 */
export const EXTERNAL_REVIEW_SCOPE = "external";

/** 按仓库左列卡（本地探测 + 远程注册表，§3.1）。 */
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

/** MR 动作（评论 / resolve / 发布）的定位参数：本地走 cwd，远程走 identity。 */
export interface PullRequestLocation {
  ref: PullRequestRef;
  workspacePath?: string;
  repo?: PullRequestRepoIdentity;
  /** 回复目标：GitLab discussionId / GitHub 顶层评论 id（§10.2）。 */
  replyTargetId?: string;
}

export interface UseReviewCenterResult {
  /** 旧 Host / web 未提供评审发布链路时，页面显示不可用说明而不是空列表。 */
  available: boolean;
  loading: boolean;
  error: string | null;
  records: ReviewRecord[];
  drafts: ReviewCommentDraft[];
  repoGroups: ReviewRepoGroup[];
  registeredRepos: RegisteredRepo[];
  crConfigs: CrConfigEntry[];
  starredRepos: Record<string, boolean>;
  starredMrs: Record<string, boolean>;
  refresh: () => Promise<void>;
  loadRepoGroups: () => Promise<void>;
  /** LAZY-01：选中仓库卡时按需加载该仓库的 git/MR 数据（点谁加载谁）。 */
  ensureRepoData: (key: string) => Promise<void>;
  loadRegisteredRepos: () => Promise<void>;
  addRepoByUrl: (input: {
    url: string;
    label?: string;
  }) => Promise<{ ok: boolean; message?: string }>;
  removeRepo: (repo: PullRequestRepoIdentity) => Promise<void>;
  listCrConfigs: () => Promise<CrConfigEntry[]>;
  saveCrConfig: (
    scope: CrConfigScope,
    config: import("./contract.js").CrConfig | null,
  ) => Promise<void>;
  toggleStarRepo: (key: string) => void;
  toggleStarMr: (key: string) => void;
  /** 评审记录 findings 为空时，从评审会话消息回填（§6.4 指令通道复用）。 */
  backfillFindings: (record: ReviewRecord) => Promise<void>;
  /** 修复懒推进（§8.4）：打开详情时检查 fixing 会话产出，有最终输出即推 recheck；不轮询。 */
  advanceFixProgress: (options?: { location?: PullRequestLocation }) => Promise<void>;
  updateFindingState: (findingId: string, state: ReviewFindingState) => Promise<void>;
  updateFindingPatch: (
    patch: Omit<ReviewFindingPatchRequest, "workspacePath" | "workspaceIdentity">,
  ) => Promise<void>;
  resolvePrRef: (record: ReviewRecord) => Promise<PullRequestRef | null>;
  saveDraft: (input: {
    record: ReviewRecord;
    body: string;
    anchor?: CommentAnchor;
  }) => Promise<boolean>;
  deleteDraft: (draftId: string) => Promise<void>;
  publishDraft: (draft: ReviewCommentDraft) => Promise<{ ok: boolean; message?: string }>;
  /** 发现项发布 MR 评论（PR 级，§8.5 确认后发表）。 */
  publishFindingComment: (input: {
    record: ReviewRecord;
    finding: ReviewFinding;
    body: string;
  }) => Promise<{ ok: boolean; message?: string }>;
  loadMrComments: (location: PullRequestLocation) => Promise<PullRequestComment[]>;
  replyToComment: (
    location: PullRequestLocation,
    body: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  setDiscussionResolved: (
    location: PullRequestLocation,
    discussionId: string,
    resolved: boolean,
  ) => Promise<{ ok: boolean; message?: string }>;
  listCommentFixes: (location: PullRequestLocation) => Promise<Record<string, GitCommentFix>>;
  saveCommentFix: (location: PullRequestLocation, fix: GitCommentFix) => Promise<void>;
  loadMrFiles: (location: PullRequestLocation) => Promise<PullRequestFileSnapshot[]>;
}

function repoName(workspacePath: string): string {
  const parts = workspacePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? workspacePath;
}

/** 记录 → MR 动作定位参数：external 作用解析远程身份，本地取仓库工作区。 */
function locationForRecord(record: ReviewRecord): PullRequestLocation | null {
  const ref = recordPullRequestRef(record);
  if (!ref) {
    return null;
  }
  const identity = recordRepoIdentity(record);
  if (identity) {
    return { ref, repo: identity };
  }
  const workspacePath = record.repos[0]?.workspacePath;
  return workspacePath ? { ref, workspacePath } : { ref };
}

/**
 * 审查中心数据面：评审记录 / 草稿 / 仓库集合 / CR 配置 / Git 评论与修复闭环。
 * 状态所有权（设计 §7、§13）：记录、草稿、findingId、CrConfig、注册表都在 Host 服务端，
 * 这里只做投影与动作编排；Git 评论是远端事实，每次进入详情重拉。
 */
export function useReviewCenter(params: {
  workspacePath: string;
  workspaceIdentity?: string;
}): UseReviewCenterResult {
  const { workspacePath, workspaceIdentity } = params;
  const services = useServices();
  const historyService = services.reviewHistoryService;
  const pullRequestService = services.pullRequestService;
  const sessionService = services.zcodeSessionService;
  const projectService = services.projectService;
  const gitService = services.gitService;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [records, setRecords] = useState<ReviewRecord[]>([]);
  const [drafts, setDrafts] = useState<ReviewCommentDraft[]>([]);
  const [repoGroups, setRepoGroups] = useState<ReviewRepoGroup[]>([]);
  const [registeredRepos, setRegisteredRepos] = useState<RegisteredRepo[]>([]);
  const [crConfigs, setCrConfigs] = useState<CrConfigEntry[]>([]);
  // 标星是本机偏好（§3.1），随页面会话保存，不写远端、不进 Host 存储。
  const [starredRepos, setStarredRepos] = useState<Record<string, boolean>>({});
  const [starredMrs, setStarredMrs] = useState<Record<string, boolean>>({});

  // 无工作区时落到外部评审作用域：记录照常列出，外部 PR 的发布走记录里的 ref；
  // 只有需要本地 git 的能力（PR 列表、当前 PR 解析）在无工作区时自然返回空。
  const scopePath = workspacePath.trim() || EXTERNAL_REVIEW_SCOPE;
  const target = useMemo(
    () => ({
      workspacePath: scopePath,
      ...(workspaceIdentity?.trim() ? { workspaceIdentity: workspaceIdentity.trim() } : {}),
    }),
    [scopePath, workspaceIdentity],
  );

  const refresh = useCallback(async () => {
    if (!historyService) return;
    setLoading(true);
    setError(null);
    try {
      const [nextRecords, nextDrafts] = await Promise.all([
        historyService.listReviews(target),
        historyService.listDrafts(target),
      ]);
      setRecords(nextRecords);
      setDrafts(nextDrafts);
    } catch (thrown) {
      logger.warn("[review-center] 读取评审记录失败", {
        workspacePath: target.workspacePath,
        error: String(thrown),
      });
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setLoading(false);
    }
  }, [historyService, target]);

  useEffect(() => {
    void refresh();
    if (historyService) {
      void historyService
        .listCrConfigs()
        .then(setCrConfigs)
        .catch((thrown) => {
          logger.warn("[review-center] 读取 CR 配置失败", { error: String(thrown) });
        });
      void historyService
        .listRegisteredRepos()
        .then(setRegisteredRepos)
        .catch((thrown) => {
          logger.warn("[review-center] 读取仓库注册表失败", { error: String(thrown) });
        });
    }
  }, [historyService, refresh]);

  const loadRepoGroups = useCallback(async () => {
    if (!pullRequestService || !gitService) return;
    setLoading(true);
    setError(null);
    try {
      const candidates = new Set<string>();
      // PR 列表必须走本地 git / gh，cwd 只能是有工作区的目录；外部作用域不参与。
      if (workspacePath.trim()) candidates.add(workspacePath);
      if (projectService) {
        const projects = await projectService.readProjects();
        for (const project of projects) {
          // v1 只做本地仓库（评审 §2.2 非目标排除远程）。
          if (project.deleted || project.hostId !== "local") continue;
          for (const root of project.roots) candidates.add(root.rootPath);
        }
      }
      // 仓库 ≠ 项目目录：并行探测 .git，按 repoRoot 去重；非仓库 root 直接跳过，
      // 同一仓库被多个项目/root 引用时只展示一条（仓库是独立实体，项目只是组织容器）。
      // LAZY-01：左侧只读落库来源（本地 = 项目 roots、远程 = 注册表）秒出；git 探测
      // 是纯本地子进程并行一轮（亚秒）；**MR 列表一律不在此加载**——gh/glab 是秒级网络
      // 调用，逐仓库串行曾让整页等所有仓库跑完才渲染，现改为选中仓库卡时按需加载。
      const probed = await Promise.all(
        [...candidates].map(async (path) => {
          try {
            const summary = await gitService.getRepositorySummary({ workspacePath: path });
            if (!summary.isRepository) {
              return null;
            }
            // §7.4 本地克隆匹配：解析推送远程身份（纯文本 remote URL，不依赖 CLI 登录态），
            // 供注册表按身份键对账；解析失败按纯本地仓库处理，不影响既有展示。
            const identity = await pullRequestService
              .resolveRepoIdentity({ workspacePath: summary.repoRoot })
              .catch(() => null);
            return { summary, identity };
          } catch {
            // 探测失败（目录不可读、非 git）不作为仓库展示。
            return null;
          }
        }),
      );
      // 已加载的 MR 列表跨刷新续用（同 key 内存续用，刷新/发起评审后的 refresh 不闪空）。
      const previousByKey = new Map(repoGroups.map((group) => [group.key, group]));
      const localGroups: ReviewRepoGroup[] = [];
      const seenRepoRoots = new Set<string>();
      for (const probe of probed) {
        if (!probe || seenRepoRoots.has(probe.summary.repoRoot)) continue;
        seenRepoRoots.add(probe.summary.repoRoot);
        const key = `local:${probe.summary.repoRoot}`;
        const previous = previousByKey.get(key);
        localGroups.push({
          key,
          kind: "local",
          name: repoName(probe.summary.repoRoot),
          // 修复：仓库卡代表整个仓库，工作区取 repoRoot。探测入口可能是项目子目录（如 packages/server），
          // Git 面板会按 workspaceInRepoPath 过滤，导致仓库根目录的改动在「代码变更」里看不到。
          path: probe.summary.repoRoot,
          repoRoot: probe.summary.repoRoot,
          workspacePath: probe.summary.repoRoot,
          ...(probe.identity ? { identity: probe.identity } : {}),
          isDirty: probe.summary.isDirty,
          // MR 列表懒加载：沿用上一轮已加载数据（如有），否则等选中时加载（prsLoaded=false）。
          ...(previous?.prsLoaded
            ? {
                prs: previous.prs,
                prsLoaded: true,
                ...(previous.prError ? { prError: previous.prError } : {}),
              }
            : { prs: [] }),
        });
      }
      setRepoGroups(localGroups);
      setLoading(false);

      const registered = historyService ? await historyService.listRegisteredRepos() : [];
      setRegisteredRepos(registered);
      // 远程注册表（S4）：免 clone 卡秒出；MR 列表同样按需加载（选中时走 --repo API）。
      // §7.4 合并只看身份（含 hostname）：按需加载模型下两份 MR 列表不再同时在场，
      // 不做健康对账；本地卡在场的同身份仓库一律并入本地卡（修复能力随本地检出点亮）。
      for (const entry of registered) {
        const key = `remote:${pullRequestRepoKey(entry.identity)}`;
        const previous = previousByKey.get(key);
        setRepoGroups((prev) => {
          const matchedLocal = prev.find(
            (group) =>
              group.kind === "local" &&
              group.identity !== undefined &&
              pullRequestRepoKey(group.identity) === pullRequestRepoKey(entry.identity),
          );
          if (matchedLocal) {
            return prev.map((group) =>
              group.key === matchedLocal.key
                ? {
                    ...group,
                    remotePath: `${entry.identity.hostname ?? entry.identity.host}/${entry.identity.owner}/${entry.identity.repo}`,
                  }
                : group,
            );
          }
          const remoteGroup: ReviewRepoGroup = {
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
          };
          return prev.some((group) => group.key === key)
            ? prev.map((group) => (group.key === key ? remoteGroup : group))
            : [...prev, remoteGroup];
        });
      }
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
      setLoading(false);
    }
  }, [gitService, historyService, projectService, pullRequestService, workspacePath, repoGroups]);

  /**
   * LAZY-01：选中仓库卡时按需加载该仓库的 MR 列表（点谁加载谁）。
   * 本地卡 / 合并卡走本地 gh（cwd = 仓库根），纯远程卡走 --repo API；顺带刷新脏标记。
   * 已在加载中（prsLoading）时幂等返回；已加载过的再点一次 = 手动刷新。
   */
  const ensureRepoData = useCallback(
    async (key: string): Promise<void> => {
      // 旧 Host 未提供 PR 服务时无可加载数据：保持「未加载」态，不报错（与列表加载同口径）。
      if (!pullRequestService) {
        return;
      }
      const group = repoGroups.find((candidate) => candidate.key === key);
      if (!group || group.prsLoading) {
        return;
      }
      setRepoGroups((prev) =>
        prev.map((candidate) =>
          candidate.key === key ? { ...candidate, prsLoading: true, prError: undefined } : candidate,
        ),
      );
      const previous = group;
      const finish = (patch: Partial<ReviewRepoGroup>): void => {
        setRepoGroups((prevGroups) =>
          prevGroups.map((candidate) =>
            candidate.key === key
              ? { ...candidate, ...patch, prsLoading: false, prsLoaded: true }
              : candidate,
          ),
        );
      };
      try {
        if (group.kind === "local" && group.workspacePath) {
          // 顺带刷新脏标记/分支（探测是本地子进程，快）。
          const summary = await gitService
            ?.getRepositorySummary({ workspacePath: group.workspacePath })
            .catch(() => null);
          let prs: PullRequestSummary[] = [];
          let prError: string | undefined;
          try {
            prs = await pullRequestService.listPullRequests({
              workspacePath: group.workspacePath,
              state: "open",
            });
          } catch (thrown) {
            prError = thrown instanceof Error ? thrown.message : String(thrown);
          }
          if (prs.length === 0 && !prError) {
            const providerState = await pullRequestService
              .getProviderState({ workspacePath: group.workspacePath })
              .catch(() => null);
            if (providerState?.host && !providerState.available) {
              prError = providerState.reason ?? "PR CLI is not available.";
            }
          }
          finish({
            prs,
            ...(summary ? { isDirty: summary.isDirty } : {}),
            ...(prError ? { prError } : {}),
          });
        } else if (group.identity) {
          let prs: PullRequestSummary[] = [];
          let prError: string | undefined;
          try {
            prs = await pullRequestService.listPullRequests({
              repo: previous.identity,
              state: "open",
            });
          } catch (thrown) {
            prError = thrown instanceof Error ? thrown.message : String(thrown);
          }
          finish({ prs, ...(prError ? { prError } : {}) });
        } else {
          finish({ prs: [] });
        }
      } catch (thrown) {
        finish({
          prError: thrown instanceof Error ? thrown.message : String(thrown),
        });
      }
    },
    [gitService, pullRequestService, repoGroups],
  );

  const loadRegisteredRepos = useCallback(async () => {
    if (!historyService) return;
    try {
      setRegisteredRepos(await historyService.listRegisteredRepos());
    } catch (thrown) {
      logger.warn("[review-center] 读取仓库注册表失败", { error: String(thrown) });
    }
  }, [historyService]);

  const addRepoByUrl = useCallback(
    async (input: { url: string; label?: string }) => {
      if (!historyService) {
        return { ok: false, message: "当前 Host 未提供评审服务" };
      }
      // 解析复用 shared parseReviewUrl（UI import 自 contract 层）。
      const { parseReviewUrl } = await import("./contract.js");
      const parsed = parseReviewUrl(input.url);
      if (parsed.kind !== "repository" && parsed.kind !== "pull-request") {
        return { ok: false, message: "链接无法识别为仓库" };
      }
      const identity: PullRequestRepoIdentity = {
        host: parsed.platform === "github" ? "github" : "gitlab",
        ...(parsed.host !== "github.com" && parsed.host !== "gitlab.com"
          ? { hostname: parsed.host }
          : {}),
        owner: parsed.owner,
        repo: parsed.repo,
      };
      try {
        await historyService.addRegisteredRepo({
          repo: identity,
          ...(input.label ? { label: input.label } : {}),
        });
        await loadRegisteredRepos();
        return { ok: true };
      } catch (thrown) {
        return {
          ok: false,
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    [historyService, loadRegisteredRepos],
  );

  const removeRepo = useCallback(
    async (repo: PullRequestRepoIdentity) => {
      if (!historyService) return;
      await historyService.removeRegisteredRepo({ repo });
      await loadRegisteredRepos();
    },
    [historyService, loadRegisteredRepos],
  );

  const listCrConfigs = useCallback(async () => {
    if (!historyService) return [];
    return await historyService.listCrConfigs();
  }, [historyService]);

  const saveCrConfig = useCallback(
    async (scope: CrConfigScope, config: import("./contract.js").CrConfig | null) => {
      if (!historyService) return;
      await historyService.setCrConfig({ scope, config });
      setCrConfigs(await historyService.listCrConfigs());
    },
    [historyService],
  );

  const toggleStarRepo = useCallback((key: string) => {
    setStarredRepos((current) => ({ ...current, [key]: !current[key] }));
  }, []);

  const toggleStarMr = useCallback((key: string) => {
    setStarredMrs((current) => ({ ...current, [key]: !current[key] }));
  }, []);

  const backfillFindings = useCallback(
    async (record: ReviewRecord) => {
      if (!historyService || record.findings.length > 0) return;
      try {
        const messages = await sessionService.readSessionMessages({
          ...target,
          sessionId: record.sessionId,
        });
        const findings: ReviewFindingInput[] = [];
        for (const message of messages) {
          if (message.info.role !== "assistant") continue;
          for (const comment of extractAssistantCodeComments(
            textFromZCodeMessageParts(message.parts),
          )) {
            findings.push({
              repoRoot: record.repos.length === 1 ? (record.repos[0]?.repoRoot ?? "") : "",
              file: comment.file,
              ...(comment.startLine ? { startLine: comment.startLine } : {}),
              ...(comment.endLine ? { endLine: comment.endLine } : {}),
              priority: comment.priority ?? 2,
              title: comment.title,
              detail: comment.body,
            });
          }
        }
        if (findings.length === 0) return;
        await historyService.registerFindings({ ...target, sessionId: record.sessionId, findings });
        await refresh();
      } catch (thrown) {
        logger.warn("[review-center] 回填发现项失败", {
          sessionId: record.sessionId,
          error: String(thrown),
        });
      }
    },
    [historyService, refresh, sessionService, target],
  );

  /** 修复会话是否已有最终 assistant 输出（懒推进的判定；不轮询）。 */
  const hasAssistantOutput = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (!sessionService) return false;
      const messages = await sessionService.readSessionMessages({
        ...target,
        sessionId,
        limit: 5,
      });
      const last = messages[messages.length - 1];
      return Boolean(last && last.info.role === "assistant");
    },
    [sessionService, target],
  );

  const advanceFixProgress = useCallback(
    async (options?: { location?: PullRequestLocation }) => {
      if (!historyService) return;
      let changed = false;
      // 发现项：fixing → recheck（落工作区 diff）。
      for (const record of records) {
        for (const finding of record.findings) {
          if (finding.state !== "fixing" || !finding.fixSessionId) continue;
          try {
            if (!(await hasAssistantOutput(finding.fixSessionId))) continue;
            const repoWorkspace =
              record.repos.find((repo) => repo.repoRoot === finding.repoRoot)?.workspacePath ??
              record.repos[0]?.workspacePath;
            let fixDiff: string | undefined;
            if (repoWorkspace && gitService) {
              try {
                fixDiff = (
                  await gitService.getDiffText({
                    workspacePath: repoWorkspace,
                    sourceId: "unstaged",
                  })
                ).text;
              } catch {
                // 外部 / 远程对象没有本地工作区 diff，留空。
              }
            }
            await historyService.updateFindingState({
              ...target,
              findingId: finding.findingId,
              state: "recheck",
            });
            await historyService.updateFindingPatch({
              ...target,
              findingId: finding.findingId,
              ...(fixDiff ? { fixDiff } : {}),
            });
            changed = true;
          } catch (thrown) {
            logger.warn("[review-center] 修复推进失败", {
              findingId: finding.findingId,
              error: String(thrown),
            });
          }
        }
      }
      // Git 评论修复层：fixing → recheck。
      const location = options?.location;
      if (location && pullRequestService) {
        try {
          const fixes = await historyService.listCommentFixes({
            ref: location.ref,
            ...(location.repo?.hostname ? { hostname: location.repo.hostname } : {}),
          });
          for (const fix of Object.values(fixes)) {
            if (fix.fixState !== "fixing" || !fix.fixSessionId) continue;
            if (!(await hasAssistantOutput(fix.fixSessionId))) continue;
            let fixDiff: string | undefined;
            if (location.workspacePath && gitService) {
              try {
                fixDiff = (
                  await gitService.getDiffText({
                    workspacePath: location.workspacePath,
                    sourceId: "unstaged",
                  })
                ).text;
              } catch {
                // 无本地工作区时留空。
              }
            }
            await historyService.upsertCommentFix({
              ref: location.ref,
              ...(location.repo?.hostname ? { hostname: location.repo.hostname } : {}),
              fix: { ...fix, fixState: "recheck", ...(fixDiff ? { fixDiff } : {}) },
            });
            changed = true;
          }
        } catch (thrown) {
          logger.warn("[review-center] Git 评论修复推进失败", { error: String(thrown) });
        }
      }
      if (changed) {
        await refresh();
      }
    },
    [gitService, hasAssistantOutput, historyService, pullRequestService, records, refresh, target],
  );

  const updateFindingState = useCallback(
    async (findingId: string, state: ReviewFindingState) => {
      if (!historyService) return;
      await historyService.updateFindingState({ ...target, findingId, state });
      await refresh();
    },
    [historyService, refresh, target],
  );

  const updateFindingPatch = useCallback(
    async (patch: Omit<ReviewFindingPatchRequest, "workspacePath" | "workspaceIdentity">) => {
      if (!historyService) return;
      await historyService.updateFindingPatch({ ...target, ...patch });
      await refresh();
    },
    [historyService, refresh, target],
  );

  const resolvePrRef = useCallback(
    async (record: ReviewRecord): Promise<PullRequestRef | null> => {
      if (record.target.source.kind === "pull-request") return record.target.source.ref;
      // 外部作用域没有本地仓库，无法解析"当前 PR"；只认记录自带的 ref。
      if (!pullRequestService || !workspacePath.trim()) return null;
      try {
        const summary = await pullRequestService.getCurrentPullRequest({ workspacePath });
        return summary?.ref ?? null;
      } catch (thrown) {
        logger.warn("[review-center] 读取当前 PR 失败", { workspacePath, error: String(thrown) });
        return null;
      }
    },
    [pullRequestService, workspacePath],
  );

  const saveDraft = useCallback<UseReviewCenterResult["saveDraft"]>(
    async ({ record, body, anchor }) => {
      if (!historyService) return false;
      const ref = await resolvePrRef(record);
      if (!ref) {
        setError("当前工作区没有关联 PR，无法保存评论草稿");
        return false;
      }
      await historyService.saveDraft({
        ...target,
        body,
        ref,
        ...(anchor ? { anchor } : {}),
      });
      await refresh();
      return true;
    },
    [historyService, refresh, resolvePrRef, target],
  );

  const deleteDraft = useCallback(
    async (draftId: string) => {
      if (!historyService) return;
      await historyService.deleteDraft({ ...target, draftId });
      await refresh();
    },
    [historyService, refresh, target],
  );

  const publishDraft = useCallback<UseReviewCenterResult["publishDraft"]>(
    async (draft) => {
      if (!pullRequestService || !historyService) {
        return { ok: false, message: "当前 Host 未提供评审发布服务" };
      }
      // 外部 PR 的评论要在某个本地仓库目录里跑 gh/glab；没有工作区时明确拒绝，
      // 不用一个不存在的 cwd 去猜（发布失败也不该留下半条状态）。
      if (!workspacePath.trim()) {
        return {
          ok: false,
          message: "发布评论需要先打开一个工作区（gh/glab 需要本地目录作为 cwd）",
        };
      }
      try {
        await pullRequestService.publishComment({
          workspacePath,
          ref: draft.ref,
          body: draft.body,
          ...(draft.anchor ? { anchor: draft.anchor } : {}),
        });
        // 发布成功才删草稿（§6.5）；失败保留可重试。
        await historyService.deleteDraft({ ...target, draftId: draft.draftId });
        await refresh();
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 发布评论失败", { draftId: draft.draftId, error: message });
        return { ok: false, message };
      }
    },
    [historyService, pullRequestService, refresh, target, workspacePath],
  );

  const publishFindingComment = useFindingPublisher({
    pullRequestService,
    historyService,
    target,
    refresh,
    locationForRecord,
  });

  const loadMrComments = useCallback<UseReviewCenterResult["loadMrComments"]>(
    async (location) => {
      if (!pullRequestService) {
        throw new Error("当前 Host 未提供 PR 服务");
      }
      return await pullRequestService.getPullRequestComments({
        ref: location.ref,
        ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
        ...(location.repo ? { repo: location.repo } : {}),
      });
    },
    [pullRequestService],
  );

  const replyToComment = useCallback<UseReviewCenterResult["replyToComment"]>(
    async (location, body) => {
      if (!pullRequestService) {
        return { ok: false, message: "当前 Host 未提供 PR 服务" };
      }
      if (!location.replyTargetId) {
        return { ok: false, message: "缺少回复目标线程" };
      }
      try {
        // 回复挂到线程（GitLab discussionId / GitHub 顶层评论 id，§10.2）。
        await pullRequestService.publishComment({
          ref: location.ref,
          body,
          inReplyTo: location.replyTargetId,
          ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
          ...(location.repo ? { repo: location.repo } : {}),
        });
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 回复评论失败", { error: message });
        return { ok: false, message };
      }
    },
    [pullRequestService],
  );

  const setDiscussionResolved = useCallback<UseReviewCenterResult["setDiscussionResolved"]>(
    async (location, discussionId, resolved) => {
      if (!pullRequestService) {
        return { ok: false, message: "当前 Host 未提供 PR 服务" };
      }
      try {
        await pullRequestService.resolveDiscussion({
          ref: location.ref,
          discussionId,
          resolved,
          ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
          ...(location.repo ? { repo: location.repo } : {}),
        });
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 切换线程解决态失败", { discussionId, error: message });
        return { ok: false, message };
      }
    },
    [pullRequestService],
  );

  const listCommentFixes = useCallback<UseReviewCenterResult["listCommentFixes"]>(
    async (location) => {
      if (!historyService) return {};
      return await historyService.listCommentFixes({
        ref: location.ref,
        ...(location.repo?.hostname ? { hostname: location.repo.hostname } : {}),
      });
    },
    [historyService],
  );

  const saveCommentFix = useCallback<UseReviewCenterResult["saveCommentFix"]>(
    async (location, fix) => {
      if (!historyService) return;
      await historyService.upsertCommentFix({
        ref: location.ref,
        ...(location.repo?.hostname ? { hostname: location.repo.hostname } : {}),
        fix,
      });
    },
    [historyService],
  );

  const loadMrFiles = useCallback<UseReviewCenterResult["loadMrFiles"]>(
    async (location) => {
      if (!pullRequestService) {
        throw new Error("当前 Host 未提供 PR 服务");
      }
      return await pullRequestService.getPullRequestFiles({
        ref: location.ref,
        ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
        ...(location.repo ? { repo: location.repo } : {}),
      });
    },
    [pullRequestService],
  );

  return {
    available: Boolean(historyService),
    loading,
    error,
    records,
    drafts,
    repoGroups,
    registeredRepos,
    crConfigs,
    starredRepos,
    starredMrs,
    refresh,
    loadRepoGroups,
    ensureRepoData,
    loadRegisteredRepos,
    addRepoByUrl,
    removeRepo,
    listCrConfigs,
    saveCrConfig,
    toggleStarRepo,
    toggleStarMr,
    backfillFindings,
    advanceFixProgress,
    updateFindingState,
    updateFindingPatch,
    resolvePrRef,
    saveDraft,
    deleteDraft,
    publishDraft,
    publishFindingComment,
    loadMrComments,
    replyToComment,
    setDiscussionResolved,
    listCommentFixes,
    saveCommentFix,
    loadMrFiles,
  };
}
