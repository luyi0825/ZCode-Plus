import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pullRequestRepoKey } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { toast } from "@/components/ui/toast.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useReviewCenter } from "./useReviewCenter.js";
import { useRunningReviewSessionIds } from "./useRunningReviews.js";
import { useReviewWorktrees } from "./useReviewWorktrees.js";
import {
  externalRecordObject,
  findingsForObject,
  locationOfObject,
  mrObjectOf,
  recordsForObject,
  type ReviewObject,
} from "./reviewCenterModel.js";
import {
  groupSessionRecordsByProject,
  SessionProjectRecordList,
  SessionProjectSidebar,
} from "./SessionPanel.js";
import { SessionRecordDetail } from "./SessionRecordDetail.js";
import {
  worktreeObjectOf,
  WorktreeProjectList,
  WorktreeProjectSidebar,
} from "./WorktreePanel.js";
import { useReviewFixLauncher } from "./useReviewFixLauncher.js";
import { useReviewDetailActions } from "./useReviewDetailActions.js";
import { useReviewStartFlow } from "./useReviewStartFlow.js";
import { useReviewSessionLauncher } from "@/git-action-menu/index.js";
import { ReviewCenterDialogs } from "./ReviewCenterDialogs.js";
import { ReviewCenterDetailArea } from "./ReviewCenterDetailArea.js";
import { useReviewBatch } from "./useReviewBatch.js";
import { useSessionProjectOptions } from "./useSessionProjectOptions.js";
import { ReviewFixDialog } from "./ReviewFixDialog.js";
import { ReviewIssueDialog } from "./ReviewIssueDialog.js";
import { ReviewPlanDialog } from "./ReviewPlanDialog.js";
import { NoticeBar, PublishConfirmDialog, RepoDetail } from "./ReviewCenterLists.js";
import { ReposSidebar } from "./ReposSidebar.js";
import type {
  GitCommentFix,
  PullRequestComment,
  ReviewFinding,
  ReviewRecord,
} from "./contract.js";
import type { ReviewWorktreeItem } from "./useReviewWorktrees.js";

/**
 * 审查中心（docs/git/code-review-menu-design.md §3，v7.2）：仓库 / worktree / 会话三 tab，
 * 统一「项目优先」导航——worktree / 会话左列只放项目卡，点项目右列显示项目内容，
 * 点条目进详情（返回）。对象工作台按发起来源分账（§3.1c）：菜单发起挂对象，会话发起归会话 tab。
 * 运行中门禁（RUN-01/02）：三 tab 发起入口运行中禁用，徽章一键跳评审会话。
 * 列表在 ReviewCenterLists / WorktreePanel / SessionPanel，发起编排在 useReviewStartFlow，
 * 详情动作在 useReviewDetailActions，批量 CR 在 BatchReviewDialog。
 */
export function ReviewCenterPage({
  workspacePath,
  workspaceIdentity,
  isDesktop,
  onOpenSession,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** §7.4 克隆入口宿主门禁：克隆目录暂无项目归属方案，仅 Desktop 开放「自己处理」自动克隆。 */
  isDesktop?: boolean;
  /** v7.2 RUN-02/SESSJUMP-01：跳转会话（评审会话 / 宿主会话）；壳层负责切回 chat 主视图并选中任务。 */
  onOpenSession?: (sessionId: string) => void;
}) {
  const { intl } = useZCodeIntl();
  const services = useServices();
  const center = useReviewCenter({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  // worktree tab 数据面（项目 → 受管 worktree 两层，点开才探测）；与仓库集合互不阻塞。
  const worktrees = useReviewWorktrees({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  // hooks 结果整包对象逐帧重建：回调依赖统一收敛到稳定成员引用（exhaustive-deps 口径）。
  const { refresh: refreshCenter, repoGroups } = center;
  const {
    mergeWorktree: mergeWorktreeService,
    loadProjectWorktrees: reloadProjectWorktrees,
    startAiMerge: startAiMergeService,
  } = worktrees;
  // 会话 tab 选中记录（单记录详情视图；不进对象聚合，分账 §3.1c）。
  const [sessionRecord, setSessionRecord] = useState<ReviewRecord | null>(null);
  // worktree 详情合并编排进行中（§3.1b：合并期间按钮 pending 防重复）。
  const [worktreeMergePending, setWorktreeMergePending] = useState(false);
  const fixLauncher = useReviewFixLauncher({
    agentService: services.zcodeAgentService,
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  const reviewLauncher = useReviewSessionLauncher({
    reviewScopeService: services.reviewScopeService,
    ...(services.reviewHistoryService
      ? { reviewHistoryService: services.reviewHistoryService }
      : {}),
    ...(services.pullRequestService ? { pullRequestService: services.pullRequestService } : {}),
    ...(services.projectService ? { projectService: services.projectService } : {}),
    agentService: services.zcodeAgentService,
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });

  const [mode, setMode] = useState<"repos" | "worktrees" | "sessions">("repos");
  const [repoQuery, setRepoQuery] = useState("");
  const [repoStarOnly, setRepoStarOnly] = useState(false);
  const [mrQuery, setMrQuery] = useState("");
  const [mrStarOnly, setMrStarOnly] = useState(false);
  const [selectedRepoKey, setSelectedRepoKey] = useState<string | null>(null);
  const [detailObj, setDetailObj] = useState<ReviewObject | null>(null);
  // v7.2 项目优先导航：worktree / 会话左列选中的项目（点项目 → 右列内容）。
  const [selectedWorktreeProjectId, setSelectedWorktreeProjectId] = useState<string | null>(null);
  const [selectedSessionProject, setSelectedSessionProject] = useState<string | null>(null);
  // v7.2 合并冲突二选一（WT-AIMERGE-01）：冲突现场信息 + AI 合并进行中的 worktree 路径。
  const [mergeConflict, setMergeConflict] = useState<{
    item: ReviewWorktreeItem;
    branchName: string;
    targetBranch: string;
    conflictFiles?: string[];
  } | null>(null);
  const [mergePendingPath, setMergePendingPath] = useState<string | null>(null);
  // v7.2 仓库分组折叠状态（组名 → 折叠）；未分组段不折叠。
  const [collapsedRepoGroups, setCollapsedRepoGroups] = useState<Record<string, boolean>>({});

  const [comments, setComments] = useState<PullRequestComment[]>([]);
  const [commentFixes, setCommentFixes] = useState<Record<string, GitCommentFix>>({});
  const [mrFiles] = useState<Awaited<ReturnType<typeof center.loadMrFiles>> | null>(null);
  const [loadingRemote] = useState(false);
  const [selectedFindings, setSelectedFindings] = useState<Record<string, boolean>>({});
  const [issueFinding, setIssueFinding] = useState<ReviewFinding | null>(null);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  // v7.2 SESSPROJ-01：会话项目候选与缺省推导（hook 内拉取 + roots 命中）。
  const { options: sessionProjectOptions, defaultProjectFor: defaultSessionProjectFor } =
    useSessionProjectOptions();

  const detailRecords = useMemo(
    () => (detailObj ? recordsForObject(center.records, detailObj) : []),
    [center.records, detailObj],
  );
  // §7.4 进度可见：运行中的评审会话 id 集合（事件驱动零轮询，与任务列表同一事实源）。
  const runningSessionIds = useRunningReviewSessionIds({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    records: center.records,
  });
  /** 归属某张仓库卡的运行中评审数（本地按 repoRoot，远程/外部按身份键；
   *  分账 §3.1c：origin=session 的记录归会话 tab，不计入仓库卡）。 */
  const runningCountForGroup = useCallback(
    (group: (typeof center.repoGroups)[number]): number =>
      center.records
        .filter((record) => record.origin !== "session")
        .filter((record) => {
        if (!runningSessionIds.has(record.sessionId)) return false;
        const firstRepoRoot = record.repos[0]?.repoRoot;
        if (group.kind === "local" && group.repoRoot) {
          return firstRepoRoot === group.repoRoot;
        }
        return Boolean(
          group.identity &&
            firstRepoRoot === pullRequestRepoKey(group.identity),
        );
      }).length,
    [center.records, runningSessionIds],
  );
  const detailFindings = useMemo(
    () => (detailObj ? findingsForObject(center.records, detailObj) : []),
    [center.records, detailObj],
  );
  /** findingId → 所属记录（发布 / 修复动作需要记录上下文：ref / cwd / identity）。 */
  const recordByFindingId = useMemo(() => {
    const map = new Map<string, ReviewRecord>();
    for (const record of detailRecords) {
      for (const finding of record.findings) map.set(finding.findingId, record);
    }
    return map;
  }, [detailRecords]);
  const canFixDetail =
    detailObj?.kind === "local" ||
    (detailObj?.kind === "pull-request" && Boolean(detailObj.workspacePath));

  const refreshDetail = useCallback(async () => {
    if (!detailObj) return;
    await center.refresh();
    const location = locationOfObject(detailObj);
    if (detailObj.kind === "pull-request" && location) {
      const nextComments = await center.loadMrComments(location).catch(() => []);
      setComments(nextComments);
      setCommentFixes(await center.listCommentFixes(location));
    }
  }, [center, detailObj]);

  const detailActions = useReviewDetailActions({
    center,
    fixLauncher,
    detailObj,
    detailFindings,
    recordByFindingId,
    comments,
    commentFixes,
    refreshDetail,
    setNotice,
    toastFixLaunched: intl.formatMessage({ id: "reviewCenter.toastFixLaunched" }),
    commentDrafts,
    setCommentDrafts,
    // §7.4 守卫：命中克隆的远程 MR 修复前查实时工作区状态；旧 Host 无此服务时跳过。
    ...(services.gitService ? { gitService: services.gitService } : {}),
  });

  /** 进入对象详情：重置选择，拉取 Git 评论 / diff / 修复层，做修复懒推进与记录懒回填。 */
  /** 进入对象详情：只置对象与重置选择；Git 评论 / diff / 修复懒推进 / 记录懒回填
   *  的加载时序全权在 ReviewCenterDetailArea（按 obj 变化触发，避免双加载）。 */
  const openObject = useCallback(
    // async 仅满足 startFlow 的 Promise 签名；加载时序在 DetailArea。
    async (obj: ReviewObject) => {
      setDetailObj(obj);
      setSelectedFindings({});
      setCommentDrafts({});
    },
    [],
  );

  const startFlow = useReviewStartFlow({
    center,
    reviewLauncher,
    // §7.4 克隆编排端口：无本地克隆的远程 MR 选「自己处理」时先克隆再走本地路径；
    // 仅 Desktop 本地宿主开放（克隆目录暂无项目归属方案，Web 端保持禁用 + 指引）。
    ...(services.pullRequestService
      ? { pullRequestService: services.pullRequestService }
      : {}),
    ...(isDesktop ? { canCloneMr: true } : {}),
    workspacePath,
    openObject,
    setNotice,
    toastLaunched: intl.formatMessage({ id: "git.actionMenu.review.toast.launched" }),
    showToast: toast,
  });

  const loadedOnce = useRef(false);
  useEffect(() => {
    if (loadedOnce.current) return;
    loadedOnce.current = true;
    void center.loadRepoGroups();
    void worktrees.loadProjects();
  }, [center, worktrees]);

  const activeRepo = useMemo(
    () => center.repoGroups.find((group) => group.key === selectedRepoKey) ?? null,
    [center.repoGroups, selectedRepoKey],
  );

  // 会话 tab 分组（origin=session，按会话项目归组）；切 tab / 选对象时清掉单记录选中。
  const sessionGroups = useMemo(
    () => groupSessionRecordsByProject(center.records, sessionProjectOptions),
    [center.records, sessionProjectOptions],
  );
  const activeSessionRecords = useMemo(
    () =>
      sessionGroups.find((group) => group.project === selectedSessionProject)?.records ?? [],
    [sessionGroups, selectedSessionProject],
  );
  // worktree 项目内容页数据（选中的项目 + 其 worktree 列表）。
  const activeWorktreeProject = useMemo(
    () =>
      worktrees.projects.find((project) => project.projectId === selectedWorktreeProjectId) ??
      null,
    [worktrees.projects, selectedWorktreeProjectId],
  );
  // useMemo 保引用稳定：合并编排回调以它为依赖，逐帧新数组会打穿 memo（exhaustive-deps）。
  const activeWorktreeItems = useMemo(
    () =>
      (selectedWorktreeProjectId
        ? worktrees.worktreesByProject[selectedWorktreeProjectId]
        : undefined) ?? [],
    [selectedWorktreeProjectId, worktrees.worktreesByProject],
  );

  /** worktree 详情 → 所属项目 id（项目列表反查；找不到返回 null，由调用方降级处理）。
   *  useCallback 保引用稳定：合并编排回调以它为依赖（exhaustive-deps）。 */
  const worktreeProjectIdOf = useCallback(
    (worktreePath: string): string | null => {
      for (const [projectId, items] of Object.entries(worktrees.worktreesByProject)) {
        if (items.some((item) => item.path === worktreePath)) {
          return projectId;
        }
      }
      return null;
    },
    [worktrees.worktreesByProject],
  );

  /** v7.2 RUN-02/SESSJUMP-01：跳转会话统一入口；宿主未接 onOpenSession 时如实提示。 */
  const jumpToSession = useCallback(
    (sessionId: string) => {
      if (onOpenSession) {
        onOpenSession(sessionId);
        return;
      }
      setNotice("当前宿主不支持跳转会话（需升级）");
    },
    [onOpenSession],
  );

  /** worktree 合并（项目列表卡与详情合并条同一编排）：冲突弹二选一，成功刷新列表。 */
  const runWorktreeMerge = useCallback(
    async (item: ReviewWorktreeItem) => {
      setMergePendingPath(item.path);
      try {
        const result = await mergeWorktreeService(item.projectId, item.path);
        if (result.ok) {
          setNotice("合并完成（worktree 保留，按 worktree 管理规则自行删除）");
          await reloadProjectWorktrees(item.projectId);
          await refreshCenter();
          return;
        }
        if (result.conflict) {
          // WT-AIMERGE-01：冲突二选一弹窗（放弃 / 让 AI 合并）。
          setMergeConflict({
            item,
            branchName: item.branchName ?? item.bucket,
            targetBranch: item.mergeTargetBranch ?? "main",
            ...(result.conflictFiles?.length ? { conflictFiles: result.conflictFiles } : {}),
          });
          return;
        }
        setNotice(`合并失败：${result.message}`);
      } finally {
        setMergePendingPath(null);
      }
    },
    [mergeWorktreeService, reloadProjectWorktrees, refreshCenter],
  );

  /** 详情合并条入口（页面统一编排）：优先命中项目列表里的条目；列表快照缺失时按对象反查
   *  项目回退同一编排。冲突结构化返回 → 二选一弹窗（WT-AIMERGE-01）。 */
  const mergeWorktreeFromDetail = useCallback(
    (obj: Extract<ReviewObject, { kind: "worktree" }>) => {
      const item = activeWorktreeItems.find(
        (candidate) => candidate.path === obj.worktreePath,
      );
      if (item) {
        setWorktreeMergePending(true);
        void runWorktreeMerge(item).finally(() => setWorktreeMergePending(false));
        return;
      }
      const fallbackProjectId = worktreeProjectIdOf(obj.worktreePath);
      if (!fallbackProjectId) {
        setNotice("未找到该 worktree 所属项目，无法合并");
        return;
      }
      setWorktreeMergePending(true);
      void mergeWorktreeService(fallbackProjectId, obj.worktreePath)
        .then(async (result) => {
          if (result.ok) {
            setNotice("合并完成（worktree 保留，按 worktree 管理规则自行删除）");
            if (selectedWorktreeProjectId) {
              await reloadProjectWorktrees(selectedWorktreeProjectId);
            }
            await refreshCenter();
            return;
          }
          if (result.conflict) {
            setMergeConflict({
              item: {
                projectId: fallbackProjectId,
                path: obj.worktreePath,
                sourceRoot: obj.sourceRepoRoot ?? "",
                bucket: "",
                branchName: obj.branch ?? null,
                dirty: null,
                mergeTargetBranch: obj.baseRef,
                ahead: 1,
              },
              branchName: obj.branch ?? obj.name,
              targetBranch: obj.baseRef,
            });
            return;
          }
          setNotice(`合并失败：${result.message}`);
        })
        .finally(() => setWorktreeMergePending(false));
    },
    [
      activeWorktreeItems,
      mergeWorktreeService,
      reloadProjectWorktrees,
      refreshCenter,
      runWorktreeMerge,
      selectedWorktreeProjectId,
      worktreeProjectIdOf,
    ],
  );

  // 批量 CR 编排（BATCHCR-01~03）：弹窗开关 / 逐 MR 发起循环收口在 useReviewBatch。
  const batch = useReviewBatch({
    repoGroups,
    refresh: refreshCenter,
    reviewLauncher,
    workspacePath,
    toastLaunched: intl.formatMessage({ id: "git.actionMenu.review.toast.launched" }),
    setNotice,
    ensureRepoData: (repoKey) => center.ensureRepoData(repoKey),
  });

  if (!center.available) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-sm text-foreground-subtle">
        {intl.formatMessage({ id: "reviewCenter.unavailable" })}
      </div>
    );
  }

  const hasWorkspace = workspacePath.trim().length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex flex-none items-center gap-3 border-b border-border px-4 py-2">
        <div className="flex items-center gap-1 rounded-lg border border-border bg-background-secondary p-0.5">
          {(["repos", "worktrees", "sessions"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={cn(
                "h-6 rounded-md px-2 text-xs",
                mode === kind
                  ? "border border-border bg-background text-foreground"
                  : "text-foreground-subtle hover:text-foreground",
              )}
              aria-pressed={mode === kind}
              onClick={() => {
                setMode(kind);
                setDetailObj(null);
                setSelectedRepoKey(null);
                setMrQuery("");
                setSessionRecord(null);
                setSelectedWorktreeProjectId(null);
                setSelectedSessionProject(null);
              }}
            >
              {kind === "repos" ? "按仓库" : kind === "worktrees" ? "按 worktree" : "按会话"}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="刷新"
            onClick={() =>
              void (mode === "repos"
                ? center.loadRepoGroups().then(refreshDetail)
                : mode === "worktrees"
                  ? worktrees
                      .loadProjects()
                      .then(() => {
                        // 已选中的项目重新探测（受管 worktree 可能增删）。
                        if (selectedWorktreeProjectId) {
                          void worktrees.loadProjectWorktrees(selectedWorktreeProjectId);
                        }
                      })
                      .then(() => undefined)
                  : center.refresh())
            }
          >
            {intl.formatMessage({ id: "reviewCenter.refresh" })}
          </Button>
        </div>
      </header>

      {!hasWorkspace ? (
        <div className="flex-none border-b border-border bg-background-secondary px-4 py-2 text-xs text-foreground-subtle">
          {intl.formatMessage({ id: "reviewCenter.needsWorkspaceHint" })}
        </div>
      ) : null}
      {center.error ? (
        <div className="flex-none border-b border-border px-4 py-2 text-xs text-destructive">
          {center.error}
        </div>
      ) : null}
      {notice ? <NoticeBar message={notice} onClose={() => setNotice(null)} /> : null}

      <div className="flex min-h-0 flex-1">
        <aside className="w-64 flex-none overflow-y-auto border-r border-border p-2">
          {mode === "repos" ? (
            <ReposSidebar
              repoGroups={center.repoGroups}
              records={center.records}
              starredRepos={center.starredRepos}
              repoGroupStore={center.repoGroupStore}
              repoQuery={repoQuery}
              repoStarOnly={repoStarOnly}
              collapsedRepoGroups={collapsedRepoGroups}
              selectedRepoKey={selectedRepoKey}
              runningCountForGroup={runningCountForGroup}
              onRepoQuery={setRepoQuery}
              onRepoStarOnly={setRepoStarOnly}
              onToggleCollapsedGroup={(name) =>
                setCollapsedRepoGroups((current) => ({ ...current, [name]: !current[name] }))
              }
              onSelectRepo={(key) => {
                setSelectedRepoKey(key);
                setDetailObj(null);
                setMrQuery("");
                // LAZY-01：点谁加载谁——选中才查该仓库的 MR 列表（gh/glab 秒级网络调用
                // 不进打开页面的路径）；重复选中 = 手动刷新。
                void center.ensureRepoData(key);
              }}
              onToggleStarRepo={(key) => center.toggleStarRepo(key)}
              onSetRepoGroup={(key, group) => void center.setRepoGroup(key, group)}
              onNewGroup={(name) => {
                if (name) void center.addRepoGroup(name);
              }}
              onNewGroupFor={(key, name) => {
                if (name) void center.setRepoGroup(key, name);
              }}
              onAddRepo={() => startFlow.setLinkOpen(true)}
              onEditConfig={(group) =>
                // §7.4：合并卡（本地卡带 identity）配置作用域优先仓库身份 remote-repo，
                // 与发起弹窗同一继承键；纯本地仓库仍落路径作用域。
                startFlow.openConfigDialog(
                  group.identity
                    ? { kind: "remote-repo", identity: group.identity }
                    : { kind: "repo", repoRoot: group.repoRoot ?? group.path },
                  group.name,
                )
              }
              onRemoveRepo={(group) => {
                if (group.kind === "remote" && group.identity) {
                  void center.removeRepo(group.identity);
                }
              }}
              onOpenExternalRecord={openExternalRecord}
            />
          ) : mode === "worktrees" ? (
            worktrees.available ? (
              <WorktreeProjectSidebar
                projects={worktrees.projects}
                selectedProjectId={selectedWorktreeProjectId}
                worktreesByProject={worktrees.worktreesByProject}
                loadingProjects={worktrees.loadingProjects}
                onSelectProject={(projectId) => {
                  setSelectedWorktreeProjectId(projectId);
                  setDetailObj(null);
                  // LAZY-01：点开才探测（不点不跑 git 子进程）；重复点开 = 手动刷新。
                  if (!worktrees.worktreesByProject[projectId]) {
                    void worktrees.loadProjectWorktrees(projectId);
                  }
                }}
              />
            ) : (
              <p className="px-2 py-3 text-xs text-foreground-subtle">
                当前 Host 未提供受管 worktree 服务（需升级），worktree 视图不可用。
              </p>
            )
          ) : (
            <SessionProjectSidebar
              groups={sessionGroups}
              selectedProject={selectedSessionProject}
              onSelectProject={(project) => {
                setSelectedSessionProject(project);
                setSessionRecord(null);
                setDetailObj(null);
              }}
            />
          )}
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          {sessionRecord ? (
            <SessionRecordDetail
              record={sessionRecord}
              selectedFindings={selectedFindings}
              commentDrafts={detailActions.commentDrafts}
              onJumpOriginSession={jumpToSession}
              onFixFindings={detailActions.openFixFindings}
              onToggleFinding={(findingId) =>
                setSelectedFindings((current) => ({
                  ...current,
                  [findingId]: !current[findingId],
                }))
              }
              onIssueFinding={setIssueFinding}
              onIgnoreFinding={(findingId) => void center.updateFindingState(findingId, "ignored")}
              onToggleDisposition={(finding) =>
                void center.updateFindingPatch({
                  findingId: finding.findingId,
                  disposition: finding.disposition === "pub" ? "fix" : "pub",
                })
              }
              onOpenPlanFinding={(finding) =>
                detailActions.setPlanTarget({
                  id: finding.findingId,
                  source: "finding",
                  title: finding.title,
                  location: `${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`,
                  stateLabel: finding.state,
                  fixPlan: finding.fixPlan ?? "",
                  ...(finding.fixDiff ? { fixDiff: finding.fixDiff } : {}),
                  ...(finding.userNote ? { userNote: finding.userNote } : {}),
                  canConfirm: finding.state === "recheck",
                })
              }
              onCommentDraftChange={(findingId, text) =>
                setCommentDrafts((current) => ({ ...current, [findingId]: text }))
              }
              onBack={() => setSessionRecord(null)}
            />
          ) : detailObj ? (
            // 详情区拆到 ReviewCenterDetailArea（v7.2 行数上限）：JSX 与大回调集中，页面传句柄。
            <ReviewCenterDetailArea
              obj={detailObj}
              center={center}
              detailActions={detailActions}
              detailRecords={detailRecords}
              detailFindings={detailFindings}
              comments={comments}
              commentFixes={commentFixes}
              mrFiles={mrFiles}
              loadingRemote={loadingRemote}
              refreshDetail={refreshDetail}
              canFix={canFixDetail}
              selectedFindings={selectedFindings}
              onToggleFinding={(findingId) =>
                setSelectedFindings((current) => ({
                  ...current,
                  [findingId]: !current[findingId],
                }))
              }
              onOpenIssue={setIssueFinding}
              {...(detailObj.kind === "worktree" ? { onMergeWorktree: mergeWorktreeFromDetail } : {})}
              worktreeMergePending={
                worktreeMergePending ||
                mergePendingPath === (detailObj.kind === "worktree" ? detailObj.worktreePath : "")
              }
              onBack={() => setDetailObj(null)}
            />
          ) : mode === "repos" && activeRepo ? (
            <RepoDetail
              group={activeRepo}
              mrQuery={mrQuery}
              mrStarOnly={mrStarOnly}
              starredMrs={center.starredMrs}
              records={center.records}
              runningSessionIds={runningSessionIds}
              batchPending={batch.batchPending}
              onMrQuery={setMrQuery}
              onMrStarOnly={setMrStarOnly}
              onStarMr={(key) => center.toggleStarMr(key)}
              onOpenMr={(summary) => {
                void openObject(mrObjectOf(activeRepo, summary));
              }}
              onStartMr={(summary) => startFlow.openStartDialogFor(mrObjectOf(activeRepo, summary))}
              onOpenBatch={() => batch.setBatchOpen(true)}
              onJumpRunningSession={jumpToSession}
            />
          ) : mode === "worktrees" && activeWorktreeProject ? (
            <WorktreeProjectList
              project={activeWorktreeProject}
              items={activeWorktreeItems}
              loading={worktrees.loadingProjects[activeWorktreeProject.projectId]}
              records={center.records}
              runningSessionIds={runningSessionIds}
              mergePendingPath={mergePendingPath}
              onSelectWorktree={(item) => {
                setSessionRecord(null);
                void openObject(worktreeObjectOf(item));
              }}
              onStartWorktree={(item) => {
                setSessionRecord(null);
                startFlow.openStartDialogFor(worktreeObjectOf(item));
              }}
              onMergeWorktree={(item) => void runWorktreeMerge(item)}
              onJumpRunningSession={jumpToSession}
            />
          ) : mode === "sessions" && selectedSessionProject ? (
            <SessionProjectRecordList
              project={selectedSessionProject}
              records={activeSessionRecords}
              runningSessionIds={runningSessionIds}
              onSelectRecord={(record) => {
                setSessionRecord(record);
                setDetailObj(null);
                setSelectedRepoKey(null);
                void center.backfillFindings(record);
              }}
              onJumpSession={jumpToSession}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center px-6 text-sm text-foreground-subtle">
              {mode === "repos"
                ? intl.formatMessage({ id: "reviewCenter.emptyRepos" })
                : mode === "worktrees"
                  ? "点击左侧项目，查看它下面自动生成的 worktree"
                  : "点击左侧项目，查看该项目的会话评审记录"}
            </div>
          )}
        </section>
      </div>

      <ReviewIssueDialog
        finding={issueFinding}
        onClose={() => setIssueFinding(null)}
        onSaveFixPlan={(findingId, fixPlan) =>
          void center.updateFindingPatch({ findingId, fixPlan })
        }
        onSaveComment={(findingId, commentText) =>
          void center.updateFindingPatch({ findingId, commentText })
        }
      />
      {detailActions.fixDialog ? (
        <ReviewFixDialog
          open
          source={detailActions.fixDialog.source}
          targets={detailActions.fixDialog.targets}
          pending={fixLauncher.pending}
          onConfirm={(drafts) => void detailActions.handleFixConfirm(drafts)}
          onOpenChange={(open) => (!open ? detailActions.setFixDialog(null) : undefined)}
        />
      ) : null}
      {detailActions.planTarget ? (
        <ReviewPlanDialog
          target={detailActions.planTarget}
          onConfirm={(target) => void detailActions.handlePlanConfirm(target)}
          onReopen={detailActions.handlePlanReopen}
          onClose={() => detailActions.setPlanTarget(null)}
        />
      ) : null}
      {detailActions.publishConfirmIds ? (
        <PublishConfirmDialog
          count={detailActions.publishConfirmIds.length}
          pending={false}
          onCancel={() => detailActions.setPublishConfirmIds(null)}
          onConfirm={() => void detailActions.handlePublishConfirm()}
        />
      ) : null}
      {/* v7.2 弹窗总装（发起 / 加仓库 / 批量 / 合并冲突）拆到 ReviewCenterDialogs。 */}
      <ReviewCenterDialogs
        startFlow={startFlow}
        launchPending={reviewLauncher.pending || fixLauncher.pending}
        workspacePath={workspacePath}
        sessionProjectOptions={sessionProjectOptions}
        defaultStartSessionProject={defaultSessionProjectFor(
          startFlow.startDialog?.obj &&
            (startFlow.startDialog.obj.kind === "pull-request" ||
              startFlow.startDialog.obj.kind === "local")
            ? startFlow.startDialog.obj.workspacePath
            : undefined,
        )}
        defaultBatchSessionProject={defaultSessionProjectFor(activeRepo?.workspacePath)}
        batch={batch}
        batchRecords={center.records}
        batchRunningSessionIds={runningSessionIds}
        mergeConflict={mergeConflict}
        mergePendingPath={mergePendingPath}
        onMergeAbort={() => {
          // 放弃合并：退出弹窗，worktree 原样保留（用户自行处理冲突分支）。
          setMergeConflict(null);
          setNotice("已放弃合并；worktree 未做任何改动");
        }}
        onMergeAi={(prompt) => {
          const item = mergeConflict?.item;
          const targetBranch = mergeConflict?.targetBranch;
          if (!item || !targetBranch) return;
          setMergePendingPath(item.path);
          void startAiMergeService(item.projectId, item.path, targetBranch, prompt)
            .then((result) => {
              setMergeConflict(null);
              if (result.ok) {
                setNotice("AI 合并已启动：在隔离合并现场新开窗口解决冲突，完成后经会话状态行胶囊「完成合入」");
                if (item.projectId) void reloadProjectWorktrees(item.projectId);
              } else {
                setNotice(`AI 合并启动失败：${result.message}`);
              }
            })
            .finally(() => setMergePendingPath(null));
        }}
        onMergeClose={() => setMergeConflict(null)}
      />
    </div>
  );

  /** 外部记录 → PR 对象薄封装（构造在 reviewCenterModel.externalRecordObject）。 */
  function openExternalRecord(record: ReviewRecord) {
    const obj = externalRecordObject(record);
    if (obj) void openObject(obj);
  }
}
