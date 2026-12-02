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
import { useReviewWorktrees } from "./useReviewWorktrees.js";
import {
  externalRecordObject,
  findingsForObject,
  locationOfObject,
  mrObjectOf,
  recordsForObject,
  reviewObjectKey,
  type ReviewObject,
} from "./reviewCenterModel.js";
import { groupSessionRecords, SessionSidebar } from "./SessionPanel.js";
import { SessionRecordDetail } from "./SessionRecordDetail.js";
import {
  worktreeObjectOf,
  WorktreeMergeBar,
  WorktreeSidebar,
} from "./WorktreePanel.js";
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
  PublishConfirmDialog,
  RepoDetail,
} from "./ReviewCenterLists.js";
import { ReposSidebar } from "./ReposSidebar.js";
import type {
  GitCommentFix,
  PullRequestComment,
  ReviewFinding,
  ReviewRecord,
} from "./contract.js";

/**
 * 审查中心（docs/git/code-review-menu-design.md §3，v7 三 tab）：仓库 / worktree / 会话。
 * 对象工作台按发起来源分账（§3.1c）：菜单发起挂对象，会话发起归会话 tab。
 * 评审链接是外部 MR / 仓库的唯一入口。
 * 列表在 ReviewCenterLists / WorktreePanel / SessionPanel，发起编排在 useReviewStartFlow，
 * 详情动作在 useReviewDetailActions。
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
  // worktree tab 数据面（项目 → 受管 worktree 两层，点开才探测）；与仓库集合互不阻塞。
  const worktrees = useReviewWorktrees();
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
  // worktree tab 左列状态：点开的项目（探测触发）与选中的 worktree。
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [selectedWorktreePath, setSelectedWorktreePath] = useState<string | null>(null);
  // v7 仓库分组折叠状态（组名 → 折叠）；未分组段不折叠。
  const [collapsedRepoGroups, setCollapsedRepoGroups] = useState<Record<string, boolean>>({});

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
    void worktrees.loadProjects();
  }, [center, worktrees]);

  const activeRepo = useMemo(
    () => center.repoGroups.find((group) => group.key === selectedRepoKey) ?? null,
    [center.repoGroups, selectedRepoKey],
  );

  // 会话 tab 分组（origin=session）；切 tab / 选对象时清掉单记录选中。
  const sessionGroups = useMemo(() => groupSessionRecords(center.records), [center.records]);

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
                setSelectedWorktreePath(null);
              }}
            >
              {kind === "repos" ? "按仓库" : kind === "worktrees" ? "按 worktree" : "按会话"}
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
                : mode === "worktrees"
                  ? worktrees
                      .loadProjects()
                      .then(() => {
                        // 点开的项目重新探测（受管 worktree 可能增删）。
                        for (const projectId of Object.keys(expandedProjects)) {
                          void worktrees.loadProjectWorktrees(projectId);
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
              <WorktreeSidebar
                projects={worktrees.projects}
                worktreesByProject={worktrees.worktreesByProject}
                loadingProjects={worktrees.loadingProjects}
                expandedProjects={expandedProjects}
                selectedWorktreePath={selectedWorktreePath}
                records={center.records}
                onToggleProject={(projectId) => {
                  setExpandedProjects((current) => {
                    const next = { ...current, [projectId]: !current[projectId] };
                    return next;
                  });
                  // LAZY-01：点开才探测（不点不跑 git 子进程）；重复点开 = 手动刷新。
                  if (!expandedProjects[projectId]) {
                    void worktrees.loadProjectWorktrees(projectId);
                  }
                }}
                onSelectWorktree={(item) => {
                  setSelectedWorktreePath(item.path);
                  setSessionRecord(null);
                  void openObject(worktreeObjectOf(item));
                }}
                onStartWorktree={(item) => {
                  setSelectedWorktreePath(item.path);
                  setSessionRecord(null);
                  startFlow.openStartDialogFor(worktreeObjectOf(item));
                }}
              />
            ) : (
              <p className="px-2 py-3 text-xs text-foreground-subtle">
                当前 Host 未提供受管 worktree 服务（需升级），worktree 视图不可用。
              </p>
            )
          ) : (
            <SessionSidebar
              groups={sessionGroups}
              selectedRecordId={sessionRecord?.reviewId ?? null}
              runningSessionIds={runningSessionIds}
              onSelectRecord={(record) => {
                setSessionRecord(record);
                setDetailObj(null);
                setSelectedRepoKey(null);
                void center.backfillFindings(record);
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
              {detailObj.kind === "worktree" ? (
                <WorktreeMergeBar
                  obj={detailObj}
                  findings={detailFindings}
                  pending={worktreeMergePending}
                  onMerge={() => {
                    const projectId = worktreeProjectOf(detailObj);
                    if (!projectId) {
                      setNotice("未找到该 worktree 所属项目，无法合并");
                      return;
                    }
                    setWorktreeMergePending(true);
                    void worktrees
                      .mergeWorktree(projectId, detailObj.worktreePath)
                      .then((result) => {
                        setNotice(
                          result.ok
                            ? "合并完成（worktree 保留，按 worktree 管理规则自行删除）"
                            : `合并失败：${result.message}`,
                        );
                        if (result.ok) {
                          return worktrees
                            .loadProjectWorktrees(projectId)
                            .then(() => center.refresh());
                        }
                      })
                      .finally(() => setWorktreeMergePending(false));
                  }}
                />
              ) : null}
              <ReviewObjectDetail
                obj={detailObj}
                records={detailRecords}
                findings={detailFindings}
                comments={comments}
                commentFixes={commentFixes}
                mrFiles={mrFiles}
                onPublishDiffComment={detailActions.publishDiffComment}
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
          ) : (
            <div className="flex flex-1 items-center justify-center px-6 text-sm text-foreground-subtle">
              {mode === "repos"
                ? intl.formatMessage({ id: "reviewCenter.emptyRepos" })
                : mode === "worktrees"
                  ? "点开左侧项目，选择一个 worktree 查看详情"
                  : "选择一条会话发起的评审记录查看"}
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
          {...(startFlow.startDialog.worktreeBaseRef !== undefined &&
          startFlow.startDialog.obj?.kind === "worktree"
            ? {
                worktree: {
                  ...(startFlow.startDialog.obj.branch
                    ? { branch: startFlow.startDialog.obj.branch }
                    : {}),
                  baseRef: startFlow.startDialog.worktreeBaseRef,
                },
              }
            : {})}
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

  /** 外部记录 → PR 对象薄封装（构造在 reviewCenterModel.externalRecordObject）。 */
  function openExternalRecord(record: ReviewRecord) {
    const obj = externalRecordObject(record);
    if (obj) void openObject(obj);
  }

  /** worktree 详情 → 所属项目 id（左列两层导航的反查；找不到不猜，返回 null 由调用方提示）。 */
  function worktreeProjectOf(obj: Extract<ReviewObject, { kind: "worktree" }>): string | null {
    for (const [projectId, items] of Object.entries(worktrees.worktreesByProject)) {
      if (items.some((item) => item.path === obj.worktreePath)) {
        return projectId;
      }
    }
    return null;
  }
}
