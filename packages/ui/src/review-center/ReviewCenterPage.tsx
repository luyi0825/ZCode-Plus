import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pullRequestRepoKey } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { toast } from "@/components/ui/toast.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useReviewCenter } from "./useReviewCenter.js";
import { useRunningReviewSessionIds } from "./useRunningReviews.js";
import { useProjectRepoGroups } from "./useProjectRepoGroups.js";
import {
  countFindings,
  findingsForObject,
  locationOfObject,
  recordsForObject,
  repoIdentityFromRepoRoot,
  reviewObjectKey,
  type ReviewObject,
} from "./reviewCenterModel.js";
import { useReviewFixLauncher } from "./useReviewFixLauncher.js";
import { useReviewDetailActions } from "./useReviewDetailActions.js";
import { useReviewStartFlow } from "./useReviewStartFlow.js";
import { useReviewSessionLauncher } from "@/git-action-menu/index.js";
import { ReviewObjectDetail } from "./ReviewObjectDetail.js";
import { ReviewStartDialog } from "./ReviewStartDialog.js";
import { ReviewFixDialog } from "./ReviewFixDialog.js";
import { ReviewIssueDialog } from "./ReviewIssueDialog.js";
import { ReviewPlanDialog } from "./ReviewPlanDialog.js";
import {
  LinkDialog,
  NoticeBar,
  ProjectDetail,
  PublishConfirmDialog,
  RepoCard,
  RepoDetail,
} from "./ReviewCenterLists.js";
import type {
  GitCommentFix,
  PullRequestComment,
  PullRequestSummary,
  ReviewFinding,
  ReviewRecord,
} from "./contract.js";
import type { ReviewRepoGroup } from "./useReviewCenter.js";
import type { ReviewProjectGroup } from "./useProjectRepoGroups.js";

/**
 * 审查中心（docs/git/code-review-menu-design.md §3）：对象工作台是唯一导航。
 * 按仓库 / 按项目两种对象模式；评审链接是外部 MR / 仓库的唯一入口。
 * 列表在 ReviewCenterLists，发起编排在 useReviewStartFlow，详情动作在 useReviewDetailActions。
 */
export function ReviewCenterPage({
  workspacePath,
  workspaceIdentity,
  isDesktop,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** §7.4 克隆入口宿主门禁：克隆目录暂无项目归属方案，仅 Desktop 开放「自己处理」自动克隆。 */
  isDesktop?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const services = useServices();
  const center = useReviewCenter({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  // 按项目视图的数据面独立加载（项目 roots 探测），与仓库集合互不阻塞。
  const { projectGroups, loadProjectGroups } = useProjectRepoGroups();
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

  const [mode, setMode] = useState<"repos" | "projects">("repos");
  const [repoQuery, setRepoQuery] = useState("");
  const [repoStarOnly, setRepoStarOnly] = useState(false);
  const [mrQuery, setMrQuery] = useState("");
  const [mrStarOnly, setMrStarOnly] = useState(false);
  const [selectedRepoKey, setSelectedRepoKey] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [detailObj, setDetailObj] = useState<ReviewObject | null>(null);

  const [comments, setComments] = useState<PullRequestComment[]>([]);
  const [commentFixes, setCommentFixes] = useState<Record<string, GitCommentFix>>({});
  const [mrFiles, setMrFiles] = useState<Awaited<ReturnType<typeof center.loadMrFiles>> | null>(
    null,
  );
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [selectedFindings, setSelectedFindings] = useState<Record<string, boolean>>({});
  const [selectedComments, setSelectedComments] = useState<Record<string, boolean>>({});
  const [issueFinding, setIssueFinding] = useState<ReviewFinding | null>(null);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const detailSeq = useRef(0);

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
  /** 归属某张仓库卡的运行中评审数（本地按 repoRoot，远程/外部按身份键）。 */
  const runningCountForGroup = useCallback(
    (group: (typeof center.repoGroups)[number]): number =>
      center.records.filter((record) => {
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
  const openObject = useCallback(
    async (obj: ReviewObject) => {
      setDetailObj(obj);
      setSelectedFindings({});
      setSelectedComments({});
      setCommentDrafts({});
      setComments([]);
      setCommentFixes({});
      setMrFiles(null);
      const seq = ++detailSeq.current;
      const records = recordsForObject(center.records, obj);
      const location = locationOfObject(obj);
      setLoadingRemote(true);
      try {
        if (obj.kind === "pull-request" && location) {
          const [nextComments, nextFixes] = await Promise.all([
            center.loadMrComments(location).catch((thrown) => {
              logger.warn("[review-center] 拉取 Git 评论失败", { error: String(thrown) });
              return [] as PullRequestComment[];
            }),
            center.listCommentFixes(location),
          ]);
          if (seq === detailSeq.current) {
            setComments(nextComments);
            setCommentFixes(nextFixes);
          }
          const files = await center.loadMrFiles(location).catch(() => null);
          if (seq === detailSeq.current) setMrFiles(files);
        }
        // 修复懒推进（§8.4）：打开详情时检查 fixing 会话产出。
        await center.advanceFixProgress(location ? { location } : undefined);
      } finally {
        if (seq === detailSeq.current) setLoadingRemote(false);
      }
      // 记录懒回填（评审会话 ::code-comment → findings）。
      for (const record of records) {
        void center.backfillFindings(record);
      }
    },
    // openObject 是事件回调：依赖整包 center 即可，重建成本可接受。
    [center],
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
    void loadProjectGroups();
  }, [center, loadProjectGroups]);

  const activeRepo = useMemo(
    () => center.repoGroups.find((group) => group.key === selectedRepoKey) ?? null,
    [center.repoGroups, selectedRepoKey],
  );
  const activeProject = useMemo(
    () => projectGroups.find((group) => group.projectId === selectedProjectId) ?? null,
    [projectGroups, selectedProjectId],
  );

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
        <h1 className="text-sm font-medium text-foreground">
          {intl.formatMessage({ id: "reviewCenter.title" })}
        </h1>
        <div className="flex items-center gap-1 rounded-lg border border-border bg-background-secondary p-0.5">
          {(["repos", "projects"] as const).map((kind) => (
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
                setSelectedProjectId(null);
                setMrQuery("");
              }}
            >
              {kind === "repos" ? "按仓库" : "按项目"}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => startFlow.setLinkOpen(true)}
          >
            评审链接
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="刷新"
            onClick={() =>
              void (mode === "repos"
                ? center.loadRepoGroups().then(refreshDetail)
                : loadProjectGroups().then(() => undefined))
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
            <>
              <input
                className="mb-2 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
                placeholder="搜索仓库名 / 路径…"
                value={repoQuery}
                onChange={(event) => setRepoQuery(event.target.value)}
                aria-label="搜索仓库"
              />
              <label className="mb-2 flex cursor-pointer items-center gap-2 px-2 text-ui-xs text-foreground-subtle">
                <input
                  type="checkbox"
                  className="size-3.5"
                  checked={repoStarOnly}
                  onChange={(event) => setRepoStarOnly(event.target.checked)}
                />
                只看标星
              </label>
              {reposList().length === 0 ? (
                <p className="px-2 py-3 text-xs text-foreground-subtle">
                  {intl.formatMessage({ id: "reviewCenter.emptyRepos" })}
                </p>
              ) : (
                reposList().map((group) => (
                  <RepoCard
                    key={group.key}
                    group={group}
                    selected={group.key === selectedRepoKey}
                    starred={Boolean(center.starredRepos[group.key])}
                    runningCount={runningCountForGroup(group)}
                    onStar={() => center.toggleStarRepo(group.key)}
                    onSelect={() => {
                      setSelectedRepoKey(group.key);
                      setDetailObj(null);
                      setMrQuery("");
                      // LAZY-01：点谁加载谁——选中才查该仓库的 MR 列表（gh/glab 秒级网络调用
                      // 不进打开页面的路径）；重复选中 = 手动刷新。
                      void center.ensureRepoData(group.key);
                    }}
                    onEditConfig={() =>
                      // §7.4：合并卡（本地卡带 identity）配置作用域优先仓库身份 remote-repo，
                      // 与发起弹窗同一继承键；纯本地仓库仍落路径作用域。
                      startFlow.openConfigDialog(
                        group.identity
                          ? { kind: "remote-repo", identity: group.identity }
                          : { kind: "repo", repoRoot: group.repoRoot ?? group.path },
                        group.name,
                      )
                    }
                    onRemoveRepo={
                      group.kind === "remote" && group.identity
                        ? () => void center.removeRepo(group.identity!)
                        : undefined
                    }
                  />
                ))
              )}
              {externalRecords().length > 0 ? (
                <>
                  <div className="mt-3 px-2 text-ui-xs text-foreground-subtlest">
                    外部评审（链接）
                  </div>
                  {externalRecords().map((record) => (
                    <button
                      key={record.reviewId}
                      type="button"
                      className="mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                      onClick={() => openExternalRecord(record)}
                    >
                      <span className="w-full truncate text-xs font-medium text-foreground">
                        {record.title ?? "外部评审"}
                      </span>
                      <span className="w-full truncate text-ui-xs text-foreground-subtle">
                        {record.subtitle ?? "外部链接只读评审"} · 问题 {record.findings.length}
                      </span>
                    </button>
                  ))}
                </>
              ) : null}
            </>
          ) : projectGroups.length === 0 ? (
            <p className="px-2 py-3 text-xs text-foreground-subtle">
              暂无本地项目；项目 = 多个仓库的集合视图（§2 仓库 ≠ 项目）。
            </p>
          ) : (
            projectGroups.map((group) => {
              const counts = projectFindingsCounts(group);
              return (
                <button
                  key={group.projectId}
                  type="button"
                  className={cn(
                    "mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left",
                    group.projectId === selectedProjectId ? "bg-selected" : "hover:bg-hover",
                  )}
                  onClick={() => {
                    setSelectedProjectId(group.projectId);
                    setDetailObj(null);
                  }}
                >
                  <span className="flex w-full items-center gap-1 text-xs font-medium text-foreground">
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    <span
                      role="button"
                      tabIndex={0}
                      className="flex-none rounded border border-border px-1 text-[10px] text-foreground-subtle hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation();
                        startFlow.openConfigDialog(
                          { kind: "project", hostId: group.hostId, projectId: group.projectId },
                          group.name,
                        );
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.stopPropagation();
                          startFlow.openConfigDialog(
                            { kind: "project", hostId: group.hostId, projectId: group.projectId },
                            group.name,
                          );
                        }
                      }}
                    >
                      编辑 CR
                    </span>
                  </span>
                  <span className="text-ui-xs text-foreground-subtle">
                    {group.dirs.filter((dir) => dir.isRepository).length} 个仓库 ·{" "}
                    {group.dirs.filter((dir) => dir.isRepository && dir.isDirty).length} 个有变更
                  </span>
                  <span className="text-ui-xs text-foreground-subtlest">
                    问题 {counts.total} · 未解决 {counts.unresolved} · 已解决 {counts.fixed}
                  </span>
                </button>
              );
            })
          )}
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          {detailObj ? (
            <div className="flex min-h-0 flex-1 flex-col" key={reviewObjectKey(detailObj)}>
              <div className="flex-none px-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="返回"
                  onClick={() => setDetailObj(null)}
                >
                  ← 返回
                </Button>
              </div>
              <ReviewObjectDetail
                obj={detailObj}
                records={detailRecords}
                findings={detailFindings}
                comments={comments}
                commentFixes={commentFixes}
                mrFiles={mrFiles}
                loadingRemote={loadingRemote}
                canFix={canFixDetail}
                commentDrafts={detailActions.commentDrafts}
                selectedFindings={selectedFindings}
                selectedComments={selectedComments}
                onToggleFinding={(findingId) =>
                  setSelectedFindings((current) => ({
                    ...current,
                    [findingId]: !current[findingId],
                  }))
                }
                onToggleComment={(commentId) =>
                  setSelectedComments((current) => ({
                    ...current,
                    [commentId]: !current[commentId],
                  }))
                }
                onOpenIssue={setIssueFinding}
                onFixFindings={detailActions.openFixFindings}
                onPublishFindings={(ids) => detailActions.setPublishConfirmIds(ids)}
                onIgnoreFinding={(findingId) =>
                  void center.updateFindingState(findingId, "ignored")
                }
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
                onOpenPlanComment={(comment) => {
                  const fix = comment.discussionId ? commentFixes[comment.discussionId] : undefined;
                  detailActions.setPlanTarget({
                    id: comment.discussionId ?? comment.commentId,
                    source: "comment",
                    title: comment.author,
                    location:
                      comment.anchor && "path" in comment.anchor
                        ? `${comment.anchor.path}${comment.anchor.kind === "line" ? `:${comment.anchor.line}` : ""}`
                        : "PR 级",
                    stateLabel: fix ? fix.fixState : comment.resolved ? "已解决" : "待解决",
                    fixPlan: fix?.fixPlan ?? "",
                    ...(fix?.fixDiff ? { fixDiff: fix.fixDiff } : {}),
                    ...(fix?.userNote ? { userNote: fix.userNote } : {}),
                    canConfirm: fix?.fixState === "recheck",
                  });
                }}
                onFixComment={(comment) => detailActions.openFixComments([comment])}
                onFixComments={detailActions.openFixComments}
                onReplyComment={(comment, body) => {
                  const location = locationOfObject(detailObj);
                  if (!location) return;
                  void center
                    .replyToComment(
                      { ...location, replyTargetId: comment.discussionId ?? comment.commentId },
                      body,
                    )
                    .then(async (result) => {
                      setNotice(result.ok ? "回复已发送" : `回复失败：${result.message ?? ""}`);
                      if (result.ok) await refreshDetail();
                    });
                }}
                onResolveComment={(comment) => {
                  const location = locationOfObject(detailObj);
                  const discussionId = comment.discussionId;
                  if (!location || !discussionId) return;
                  void center
                    .setDiscussionResolved(location, discussionId, !comment.resolved)
                    .then(async (result) => {
                      setNotice(
                        result.ok ? "线程解决态已更新" : `操作失败：${result.message ?? ""}`,
                      );
                      if (result.ok) await refreshDetail();
                    });
                }}
                onCommentDraftChange={(findingId, text) =>
                  setCommentDrafts((current) => ({ ...current, [findingId]: text }))
                }
              />
            </div>
          ) : mode === "repos" && activeRepo ? (
            <RepoDetail
              group={activeRepo}
              mrQuery={mrQuery}
              mrStarOnly={mrStarOnly}
              starredMrs={center.starredMrs}
              records={center.records}
              runningSessionIds={runningSessionIds}
              onMrQuery={setMrQuery}
              onMrStarOnly={setMrStarOnly}
              onStarMr={(key) => center.toggleStarMr(key)}
              onOpenMr={(summary) => {
                void openObject(mrObjectOf(activeRepo, summary));
              }}
              onStartMr={(summary) => startFlow.openStartDialogFor(mrObjectOf(activeRepo, summary))}
              onStartLocal={() =>
                activeRepo.kind === "local" && activeRepo.repoRoot
                  ? startFlow.openStartDialogFor({
                      kind: "local",
                      repoRoot: activeRepo.repoRoot,
                      workspacePath: activeRepo.workspacePath ?? "",
                      name: activeRepo.name,
                    })
                  : undefined
              }
              onOpenLocal={() =>
                activeRepo.kind === "local" && activeRepo.repoRoot
                  ? void openObject({
                      kind: "local",
                      repoRoot: activeRepo.repoRoot,
                      workspacePath: activeRepo.workspacePath ?? "",
                      name: activeRepo.name,
                    })
                  : undefined
              }
            />
          ) : mode === "projects" && activeProject ? (
            <ProjectDetail
              group={activeProject}
              records={center.records}
              onOpenDir={(dir) => {
                if (!dir.isRepository || !dir.repoRoot) return;
                void openObject({
                  kind: "local",
                  repoRoot: dir.repoRoot,
                  workspacePath: dir.rootPath,
                  name: dir.name,
                });
              }}
              onStartDir={(dir) => {
                if (!dir.isRepository || !dir.repoRoot) return;
                startFlow.openStartDialogFor({
                  kind: "local",
                  repoRoot: dir.repoRoot,
                  workspacePath: dir.rootPath,
                  name: dir.name,
                });
              }}
              onStartJoint={() => {
                startFlow.openStartDialogFor(
                  {
                    kind: "local",
                    repoRoot: activeProject.projectId,
                    workspacePath: "",
                    name: activeProject.name,
                  },
                  {
                    joint: true,
                    jointProject: {
                      hostId: activeProject.hostId,
                      projectId: activeProject.projectId,
                    },
                  },
                );
              }}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center px-6 text-sm text-foreground-subtle">
              {mode === "repos"
                ? intl.formatMessage({ id: "reviewCenter.emptyRepos" })
                : "选择一个项目查看目录"}
            </div>
          )}
        </section>
      </div>

      {startFlow.startDialog?.open ? (
        <ReviewStartDialog
          open
          mode={startFlow.startDialog.mode}
          targetLabel={startFlow.startDialog.targetLabel}
          {...(startFlow.startDialog.targetSubtitle !== undefined
            ? { targetSubtitle: startFlow.startDialog.targetSubtitle }
            : {})}
          hasMr={startFlow.startDialog.hasMr}
          canFix={startFlow.startDialog.canFix}
          {...(startFlow.startDialog.canClone ? { canClone: true } : {})}
          workspacePath={workspacePath}
          joint={Boolean(startFlow.startDialog.joint)}
          sessionHint={startFlow.sessionHintRef.current}
          initialConfig={startFlow.initialConfigRef.current}
          {...(startFlow.startDialog.defaultHandling
            ? { initialHandlingMode: startFlow.startDialog.defaultHandling }
            : {})}
          // §7.4：克隆编排进行中弹窗保持 pending（禁确认按钮，防重复发起）。
          pending={reviewLauncher.pending || fixLauncher.pending || startFlow.clonePending}
          onConfirm={(result) => void startFlow.handleStartConfirm(result)}
          onOpenChange={(open) => (!open ? startFlow.setStartDialog(null) : undefined)}
        />
      ) : null}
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
      {startFlow.linkOpen ? (
        <LinkDialog
          value={startFlow.linkValue}
          target={startFlow.linkTarget}
          onValue={startFlow.setLinkValue}
          onClose={() => startFlow.setLinkOpen(false)}
          onReadonly={() => void startFlow.handleLinkConfirm("readonly")}
          onClone={() => void startFlow.handleLinkConfirm("clone")}
          onAddRepo={() => void startFlow.handleLinkConfirm("addRepo")}
        />
      ) : null}
    </div>
  );

  /** 仓库组的 MR 对象：本地仓库带 cwd / repoRoot，远程仓库带 identity。 */
  function mrObjectOf(group: ReviewRepoGroup, summary: PullRequestSummary): ReviewObject {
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

  function reposList(): ReviewRepoGroup[] {
    const query = repoQuery.trim().toLowerCase();
    const list = center.repoGroups.filter(
      (group) =>
        (!query ||
          group.name.toLowerCase().includes(query) ||
          group.path.toLowerCase().includes(query)) &&
        (!repoStarOnly || center.starredRepos[group.key]),
    );
    return [...list].sort(
      (a, b) =>
        Number(Boolean(center.starredRepos[b.key])) - Number(Boolean(center.starredRepos[a.key])),
    );
  }

  /** 外部评审记录（external-repo 作用）：链接评审的对象入口（§3.1 点对象加载已有状态）。 */
  function externalRecords(): ReviewRecord[] {
    return center.records.filter((record) => record.target.scope.kind === "external-repo");
  }

  /** 外部记录 → PR 对象（身份键解析远程仓库；无 ref 的记录不可打开，不猜）。 */
  function openExternalRecord(record: ReviewRecord) {
    if (record.target.source.kind !== "pull-request") return;
    const ref = record.target.source.ref;
    const identity =
      record.target.scope.kind === "external-repo"
        ? (repoIdentityFromRepoRoot(record.target.scope.repoRoot) ?? undefined)
        : undefined;
    void openObject({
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
    });
  }

  /** 项目聚合问题计数（PROJ-01：项目卡直接可见，不点进详情）。 */
  function projectFindingsCounts(group: ReviewProjectGroup) {
    const roots = new Set(group.dirs.filter((dir) => dir.repoRoot).map((dir) => dir.repoRoot!));
    const findings = center.records
      .filter((record) =>
        record.target.scope.kind === "repo" ? roots.has(record.target.scope.repoRoot) : false,
      )
      .flatMap((record) => record.findings);
    return countFindings(findings);
  }
}
