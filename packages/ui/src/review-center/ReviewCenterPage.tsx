import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { toast } from "@/components/ui/toast.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useReviewCenter } from "./useReviewCenter.js";
import { useRunningReviewSessionIds, countRunningForGroup } from "./useRunningReviews.js";
import { describeAutoFix, useReviewAutoFix } from "./useReviewAutoFix.js";
import { CommentAutoFixPanel } from "./CommentAutoFixPanel.js";
import { useCommentAutoFix } from "./useCommentAutoFix.js";
import { useReviewWorktrees } from "./useReviewWorktrees.js";
import {
  externalRecordObject,
  FINDING_STATE_LABEL,
  findingsForObject,
  locationOfObject,
  mrObjectOf,
  recordsForObject,
  type ReviewObject,
  type ReviewRepoGroup,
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
import { useReviewDetailLoader } from "./useReviewDetailLoader.js";
import { useReviewStartFlow } from "./useReviewStartFlow.js";
import { useReviewSessionLauncher } from "@/git-action-menu/index.js";
import { ReviewCenterDialogs } from "./ReviewCenterDialogs.js";
import { ReviewCenterDetailArea } from "./ReviewCenterDetailArea.js";
import { useReviewBatch } from "./useReviewBatch.js";
import { useRepoImport } from "./useRepoImport.js";
import { useWorktreeMerge } from "./useWorktreeMerge.js";
import { useSessionProjectOptions } from "./useSessionProjectOptions.js";
import { ReviewFixDialog } from "./ReviewFixDialog.js";
import { ReviewIssueDialog } from "./ReviewIssueDialog.js";
import { ReviewPlanDialog } from "./ReviewPlanDialog.js";
import {
  ConfirmDeleteRecordDialog,
  NoticeBar,
  PublishConfirmDialog,
  RepoDetail,
} from "./ReviewCenterLists.js";
import { ReposSidebar } from "./ReposSidebar.js";
import { ReviewSessionsMenu } from "./ReviewSessionsMenu.js";
import type { ReviewFinding, ReviewRecord } from "./contract.js";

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
  // 待确认删除的会话记录（删除不可恢复，点了先弹确认）。
  const [pendingDeleteRecord, setPendingDeleteRecord] = useState<ReviewRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState(false);
  const fixLauncher = useReviewFixLauncher({
    agentService: services.zcodeAgentService,
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  // v7.3 CR 自动修复（§8.7）：评审会话结束后自动派发修复，并推进已结束的修复会话。
  useReviewAutoFix({
    center,
    fixLauncher,
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(services.gitService ? { gitService: services.gitService } : {}),
  });
  // v7.3 PR 评论自动修复（§8.7 功能二）：开关打开的 MR 定时检查新评论并自动修复。
  const commentAutoFix = useCommentAutoFix({
    center,
    fixLauncher,
    ...(services.gitService ? { gitService: services.gitService } : {}),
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
  // v7.2 仓库分组折叠状态（组名 → 折叠）；未分组段不折叠。
  const [collapsedRepoGroups, setCollapsedRepoGroups] = useState<Record<string, boolean>>({});

  const [selectedFindings, setSelectedFindings] = useState<Record<string, boolean>>({});
  const [issueFinding, setIssueFinding] = useState<ReviewFinding | null>(null);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  // 详情数据（Git 评论 / 修复层 / diff）由 hook 独占，页面只做装配。
  const {
    comments,
    commentFixes,
    mrFiles,
    loadingRemote,
    commentsError,
    mrFilesError,
    openDetail,
    reloadDetail,
  } = useReviewDetailLoader({ center, onError: setNotice });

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
  const runningCountForGroup = useCallback(
    (group: ReviewRepoGroup): number =>
      countRunningForGroup(center.records, runningSessionIds, group),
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
    await reloadDetail(detailObj);
  }, [center, detailObj, reloadDetail]);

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

  /** 进入对象详情：重置选择，拉取 Git 评论 / diff / 修复层，做修复懒推进与发现项回填。 */
  const { advanceFixProgress, backfillFindings } = center;
  const openObject = useCallback(
    // async 仅满足 startFlow 的 Promise 签名。
    async (obj: ReviewObject) => {
      setDetailObj(obj);
      setSelectedFindings({});
      setCommentDrafts({});
      await openDetail(obj);
      // v7.3：打开详情时推进已结束的修复会话（含 Git 评论修复层，§8.4、§8.7）。
      const location = locationOfObject(obj);
      void advanceFixProgress(location ? { location } : undefined);
      // 「CR问题」页签读历史登记结果，回填此前只在会话 tab 点记录 / 自动修复前触发，
      // 从对象发起的评审直接看详情发现项永远空；就地补登记已结束且 findings 为空的记录
      // （运行中不采：半途 transcript 只含部分发现，登记后会被 findings>0 挡住补全）。
      for (const record of recordsForObject(center.records, obj)) {
        if (record.findings.length > 0 || runningSessionIds.has(record.sessionId)) continue;
        void backfillFindings(record);
      }
    },
    [advanceFixProgress, backfillFindings, center.records, openDetail, runningSessionIds],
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

  /** 确认删除一条会话记录（2026-12-07）：删的是本机记录；正在看的这条删掉后退回列表。 */
  const confirmDeleteRecord = useCallback(() => {
    const record = pendingDeleteRecord;
    if (!record) return;
    setDeletingRecord(true);
    void center.deleteReview(record.reviewId).then((result) => {
      setDeletingRecord(false);
      setPendingDeleteRecord(null);
      if (!result.ok) {
        setNotice(`删除记录失败：${result.message ?? "未知错误"}`);
        return;
      }
      setSessionRecord((current) => (current?.reviewId === record.reviewId ? null : current));
      setNotice("已删除该评审记录");
    });
  }, [center, pendingDeleteRecord]);

  /** worktree 合并编排（WT-AIMERGE-01）收口在 useWorktreeMerge：冲突二选一 / AI 合并 / pending。
   *  从页面拆出（架构门禁 max-file-lines），状态与回调整包消费（exhaustive-deps 口径同 batch）。 */
  const merge = useWorktreeMerge({
    mergeWorktree: mergeWorktreeService,
    startAiMerge: startAiMergeService,
    loadProjectWorktrees: reloadProjectWorktrees,
    refreshCenter,
    setNotice,
    activeWorktreeItems,
    selectedWorktreeProjectId,
    worktreeProjectIdOf,
  });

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

  // 从项目导入仓库（2026-12-04）：扫描勾选批量加入注册表；完成后整页刷新让新卡出现。
  // 修复（2026-12-07 实测）：此前只刷评审记录（refreshCenter），不重载仓库集合——注册表已写入
  // 但列表不出现新卡，用户会以为导入失败。导入后必须重载 repoGroups。
  const repoImport = useRepoImport({
    registeredRepos: center.registeredRepos,
    onImportDone: async () => {
      await refreshCenter();
      await center.loadRepoGroups();
    },
  });

  if (!center.available) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "reviewCenter.unavailable" })}
      </div>
    );
  }

  const hasWorkspace = workspacePath.trim().length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex flex-none items-center gap-3 border-b border-border px-4 py-2">
        {/* 页签：分段控件（DESIGN「Tabs」：激活态用更强的 surface 对比，不铺品牌色）。 */}
        <div className="flex items-center gap-1 rounded-lg bg-background-secondary p-1">
          {(["repos", "worktrees", "sessions"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={cn(
                "h-7 rounded-md px-3 text-ui-base",
                mode === kind
                  ? "bg-selected font-medium text-foreground"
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
        <div className="flex-none border-b border-border bg-background-secondary px-4 py-2 text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "reviewCenter.needsWorkspaceHint" })}
        </div>
      ) : null}
      {center.error ? (
        <div className="flex-none border-b border-border px-4 py-2 text-ui-sm text-destructive">
          {center.error}
        </div>
      ) : null}
      {notice ? <NoticeBar message={notice} onClose={() => setNotice(null)} /> : null}

      <div className="flex min-h-0 flex-1">
        <aside className="w-64 flex-none overflow-y-auto border-r border-border p-2">
          {/* 页面级 CR 会话总览：三个页签共用，用分隔线与下方各页签自己的列表隔开。 */}
          <div className="mb-2 border-b border-border pb-2">
            <ReviewSessionsMenu
              records={center.records}
              runningSessionIds={runningSessionIds}
              onJumpSession={jumpToSession}
            />
          </div>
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
              onAddRepo={() => startFlow.setLinkOpen(true)}
              onImportRepos={() => void repoImport.openImport()}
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
                // 合并卡（local+identity）也走这里：语义 = 只删注册表条目，本地卡保留。
                // 失败经 notice 呈现（修复：此前 void 吞错，旧 Host / 写盘失败静默）。
                // 传 group.key：移除时同步清掉该卡的标星 / 分组归属，避免重新添加后旧状态复活。
                if (!group.identity) return;
                void center
                  .removeRepo({ repo: group.identity, repoKey: group.key })
                  .then((result) => {
                    if (!result.ok) setNotice(`移除仓库失败：${result.message ?? "未知错误"}`);
                  });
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
              <p className="px-2 py-3 text-ui-base text-foreground-subtle">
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
                  stateLabel: FINDING_STATE_LABEL[finding.state],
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
              onDeleteRecord={() => setPendingDeleteRecord(sessionRecord)}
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
              autoFixNotice={
                detailRecords[0]
                  ? describeAutoFix(
                      detailRecords[0],
                      runningSessionIds.has(detailRecords[0].sessionId),
                    )
                  : null
              }
              onJumpSession={jumpToSession}
              commentsError={commentsError}
              mrFilesError={mrFilesError}
              onRetryDetail={() => void openDetail(detailObj)}
              runningSessionIds={runningSessionIds}
              launchPending={reviewLauncher.pending || startFlow.clonePending}
              onStartReview={() => startFlow.openStartDialogFor(detailObj)}
              commentAutoFixBar={
                detailObj.kind === "pull-request" ? (
                  <CommentAutoFixPanel
                    obj={detailObj}
                    commentFixes={commentFixes}
                    canFix={canFixDetail}
                    autoFix={commentAutoFix}
                    refreshDetail={refreshDetail}
                    onJumpSession={jumpToSession}
                  />
                ) : undefined
              }
              {...(detailObj.kind === "worktree" ? { onMergeWorktree: merge.mergeWorktreeFromDetail } : {})}
              worktreeMergePending={
                merge.worktreeMergePending ||
                merge.mergePendingPath ===
                  (detailObj.kind === "worktree" ? detailObj.worktreePath : "")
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
              creatingKey={startFlow.creatingKey}
              launchPending={reviewLauncher.pending || startFlow.clonePending}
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
              mergePendingPath={merge.mergePendingPath}
              creatingKey={startFlow.creatingKey}
              launchPending={reviewLauncher.pending || startFlow.clonePending}
              onSelectWorktree={(item) => {
                setSessionRecord(null);
                void openObject(worktreeObjectOf(item));
              }}
              onStartWorktree={(item) => {
                setSessionRecord(null);
                startFlow.openStartDialogFor(worktreeObjectOf(item));
              }}
              onMergeWorktree={(item) => void merge.runWorktreeMerge(item)}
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
              onDeleteRecord={(record) => setPendingDeleteRecord(record)}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center px-6 text-ui-base text-foreground-subtle">
              {mode === "repos"
                ? // 有仓库但没选中 ≠ 没有仓库：两种空态分开说，避免「明明有 3 个仓库却提示没有」。
                  repoGroups.length > 0
                  ? "从左侧选择一个仓库，查看它的 MR"
                  : intl.formatMessage({ id: "reviewCenter.emptyRepos" })
                : mode === "worktrees"
                  ? "点击左侧项目，查看它下面自动生成的 worktree"
                  : "点击左侧项目，查看该项目的会话评审记录"}
            </div>
          )}
        </section>
      </div>

      <ReviewIssueDialog
        finding={issueFinding}
        onClose={() => setIssueFinding(null)}        onSaveFixPlan={(findingId, fixPlan) =>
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
      <ConfirmDeleteRecordDialog
        record={pendingDeleteRecord}
        pending={deletingRecord}
        onCancel={() => setPendingDeleteRecord(null)}
        onConfirm={confirmDeleteRecord}
      />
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
        repoImport={repoImport}
        batchRecords={center.records}
        batchRunningSessionIds={runningSessionIds}
        mergeConflict={merge.mergeConflict}
        mergePendingPath={merge.mergePendingPath}
        onMergeAbort={merge.abortMerge}
        onMergeAi={merge.runAiMerge}
        onMergeClose={merge.closeMergeConflict}
      />
    </div>
  );

  /** 外部记录 → PR 对象薄封装（构造在 reviewCenterModel.externalRecordObject）。 */
  function openExternalRecord(record: ReviewRecord) {
    const obj = externalRecordObject(record);
    if (obj) void openObject(obj);
  }
}
