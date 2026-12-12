// 对象详情面板（docs/git/code-review-menu-design.md §3.1、§8 S5 问题工作台）。
// 结构统一：所有对象都有「代码变更 + CR问题」；有 MR 的对象额外有「Git评论 / MR评论」。
// 状态双行：Git 评论（平台解决态 + 本地修复态）与 CR 问题（本地修复状态机）分行计数（§10.5）。
// 分页跨页保留勾选（PAGE-01）；批量按钮统计所有页的已选项。
import { useMemo, useState, type ReactNode } from "react";
import type {
  GitCommentFix,
  PullRequestComment,
  PullRequestFileSnapshot,
  ReviewFinding,
  ReviewRecord,
} from "./contract.js";
import type { ReviewObject } from "./reviewCenterModel.js";
import {
  COMMENT_FIX_STATE_LABEL,
  FINDING_STATE_LABEL,
  PRIORITY_LABEL,
  countComments,
  countFindings,
  findingCommentText,
  isFindingOpen,
  isFindingResolved,
  reviewObjectTitle,
} from "./reviewCenterModel.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ReviewLocalDiffPane } from "./ReviewLocalDiffPane.js";
import { ReviewMrDiffPane, type ReviewMrDiffPublishHandler } from "./ReviewMrDiffPane.js";
import { FindingsEmptyState, RemoteStateBlock } from "./ReviewDetailStates.js";

const PAGE_SIZE = 20;

export type DetailTab = "diff" | "comments" | "findings" | "publish";
export type DetailFilter = "all" | "unres" | "res";

interface ReviewObjectDetailProps {
  obj: ReviewObject;
  records: ReviewRecord[];
  findings: ReviewFinding[];
  comments: PullRequestComment[];
  commentFixes: Record<string, GitCommentFix>;
  mrFiles: PullRequestFileSnapshot[] | null;
  /** MR diff 行级评论直达发布（§8.1）；缺省（会话记录详情等）时评论按钮不可用。 */
  onPublishDiffComment?: ReviewMrDiffPublishHandler;
  loadingRemote: boolean;
  canFix: boolean;
  /** 编辑中的 MR 评论草稿（findingId → text），未保存前不落库。 */
  commentDrafts: Record<string, string>;
  /** v7.3：MR 的 PR 评论自动修复面板，渲染在 Git 评论状态行下方。 */
  commentAutoFixBar?: ReactNode;
  selectedFindings: Record<string, boolean>;
  selectedComments: Record<string, boolean>;
  onToggleFinding: (findingId: string) => void;
  onToggleComment: (commentId: string) => void;
  onOpenIssue: (finding: ReviewFinding) => void;
  onFixFindings: (findingIds: string[]) => void;
  onPublishFindings: (findingIds: string[]) => void;
  onIgnoreFinding: (findingId: string) => void;
  onToggleDisposition: (finding: ReviewFinding) => void;
  onOpenPlanFinding: (finding: ReviewFinding) => void;
  onOpenPlanComment: (comment: PullRequestComment) => void;
  onFixComment: (comment: PullRequestComment) => void;
  onFixComments: (comments: PullRequestComment[]) => void;
  onReplyComment: (comment: PullRequestComment, body: string) => void;
  onResolveComment: (comment: PullRequestComment) => void;
  onCommentDraftChange: (findingId: string, text: string) => void;
  /** Git 评论拉取失败原因（null = 未失败）；加载中与失败时页签、状态行不显示 0。 */
  commentsError?: string | null;
  /** MR diff 拉取失败原因（null = 未失败）。 */
  mrFilesError?: string | null;
  /** 拉取失败后重试（重新拉评论与 diff）。 */
  onRetryDetail?: () => void;
  /** 该对象有评审会话在跑（发现项空态与发起入口据此分流）。 */
  reviewRunning?: boolean;
  /** 运行中的评审会话 id（空态里跳转用）。 */
  runningSessionId?: string | null;
  onJumpSession?: (sessionId: string) => void;
  /** 详情内发起 CR（沿用列表同一弹窗）；会话记录详情不传。 */
  onStartReview?: () => void;
  /** 发起入口禁用原因（评审进行中 / 正在创建评审会话）；有值即禁用。 */
  startDisabledReason?: string | null;
}

/** 详情内本地状态（页签 / 筛选 / 分页 / 回复框），随对象切换由父级重挂（key=对象键）。 */
export function ReviewObjectDetail({
  obj,
  records,
  findings,
  comments,
  commentFixes,
  mrFiles,
  onPublishDiffComment,
  loadingRemote,
  canFix,
  commentDrafts,
  commentAutoFixBar,
  selectedFindings,
  selectedComments,
  onToggleFinding,
  onToggleComment,
  onOpenIssue,
  onFixFindings,
  onPublishFindings,
  onIgnoreFinding,
  onToggleDisposition,
  onOpenPlanFinding,
  onOpenPlanComment,
  onFixComment,
  onFixComments,
  onReplyComment,
  onResolveComment,
  onCommentDraftChange,
  commentsError = null,
  mrFilesError = null,
  onRetryDetail,
  reviewRunning = false,
  runningSessionId = null,
  onJumpSession,
  onStartReview,
  startDisabledReason = null,
}: ReviewObjectDetailProps) {
  const [tab, setTab] = useState<DetailTab>("diff");
  const [filter, setFilter] = useState<DetailFilter>("all");
  const [findingPage, setFindingPage] = useState(1);
  const [commentPage, setCommentPage] = useState(1);
  const [replyFor, setReplyFor] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");

  const hasMr = obj.kind === "pull-request";
  // 本地 / worktree 对象的「代码变更」整块交给 Git 面板视图（worktree 是真实检出目录，
  // §3.1b：面板切「分支差异」即分支 vs base）；其它页签仍走带内边距的滚动容器。
  const isLocalDiffTab =
    tab === "diff" && (obj.kind === "local" || obj.kind === "worktree");
  const { title, subtitle } = reviewObjectTitle(obj);
  const fCounts = useMemo(() => countFindings(findings), [findings]);
  const cCounts = useMemo(() => countComments(comments, commentFixes), [comments, commentFixes]);
  const latestRecord = records[0];
  const runConfig = latestRecord?.runConfig;
  const hasRecords = records.length > 0;

  const pager = (total: number, page: number, onPage: (page: number) => void) => {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (pages <= 1) return null;
    return (
      <div className="flex items-center justify-center gap-3 py-3 text-ui-xs text-foreground-subtle">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          上一页
        </Button>
        <span>
          第 {page} / {pages} 页 · 共 {total} 条
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          下一页
        </Button>
      </div>
    );
  };

  const switchTab = (next: DetailTab) => {
    setTab(next);
    setFilter("all");
    setFindingPage(1);
    setCommentPage(1);
  };

  // ── CR 问题 / MR评论页签数据（未解决项排前，勾选跨页保留）──
  const ownFindings = findings.filter((finding) => finding.disposition !== "pub");
  const publishFindings = findings.filter(
    (finding) =>
      finding.disposition === "pub" &&
      finding.state !== "published" &&
      finding.state !== "ignored" &&
      finding.state !== "dismissed",
  );
  const tabFindings = tab === "publish" ? publishFindings : ownFindings;
  const filteredFindings = tabFindings.filter((finding) =>
    filter === "all"
      ? true
      : filter === "unres"
        ? isFindingOpen(finding)
        : isFindingResolved(finding),
  );
  const orderedFindings = [
    ...filteredFindings.filter((finding) => finding.state === "open"),
    ...filteredFindings.filter((finding) => finding.state !== "open"),
  ];
  const findingSlice = orderedFindings.slice(
    (findingPage - 1) * PAGE_SIZE,
    findingPage * PAGE_SIZE,
  );

  const threadComments = comments.filter((comment) => !comment.inReplyTo);
  // 评论还在拉取：整段远端加载期间都算，评论已到（有条目）就不再显示加载态。
  const commentsLoading = loadingRemote && !commentsError && threadComments.length === 0;
  const filteredComments = threadComments.filter((comment) =>
    filter === "all" ? true : filter === "unres" ? !comment.resolved : comment.resolved === true,
  );
  const commentSlice = filteredComments.slice(
    (commentPage - 1) * PAGE_SIZE,
    commentPage * PAGE_SIZE,
  );

  const selectedFindingCount = tabFindings.filter(
    (finding) => selectedFindings[finding.findingId] && isFindingOpen(finding),
  ).length;
  const selectedPubCount = publishFindings.filter(
    (finding) => selectedFindings[finding.findingId] && isFindingOpen(finding),
  ).length;
  const selectedCommentCount = threadComments.filter(
    (comment) => selectedComments[comment.commentId],
  ).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-2 border-b border-border px-4 py-2">
        <h2 className="min-w-0 truncate text-sm font-medium text-foreground">{title}</h2>
        {subtitle ? (
          <span className="truncate text-ui-xs text-foreground-subtle">{subtitle}</span>
        ) : null}
        <span className="ml-auto flex-none rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
          {obj.kind === "pull-request"
            ? "MR"
            : obj.kind === "local"
              ? "本地"
              : obj.kind === "worktree"
                ? "worktree"
                : "非仓库"}
        </span>
      </div>

      {/* 状态双行（§10.5）：Git 评论按平台 API，CR 问题按本地状态机；筛选作用于当前页签。 */}
      <div className="flex flex-none flex-col gap-1.5 border-b border-border px-4 py-2">
        {hasMr ? (
          <div className="flex flex-wrap items-center gap-2 text-ui-xs">
            <span className="font-medium text-foreground">Git 评论</span>
            {/* 加载中 / 失败时不显示 0（0 会被读成「没有评论」）。 */}
            {commentsError ? (
              <span className="text-foreground-subtlest">拉取失败</span>
            ) : commentsLoading ? (
              <span className="text-foreground-subtlest">拉取中…</span>
            ) : (
              <>
                <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
                  待解决 {cCounts.unresolved}
                </span>
                <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
                  已解决 {cCounts.resolved}
                </span>
                <span className="text-foreground-subtlest">
                  修复态 待修复 {cCounts.open} / 修复中 {cCounts.fixing} / 待确认 {cCounts.recheck}{" "}
                  / 已修复 {cCounts.fixed}
                </span>
              </>
            )}
          </div>
        ) : null}
        {/* v7.3：MR 的 PR 评论自动修复面板（§8.7 功能二），由页面渲染后传入。 */}
        {commentAutoFixBar}
        <div className="flex flex-wrap items-center gap-2 text-ui-xs">
          <span className="font-medium text-foreground">CR 问题</span>
          <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
            待修复 {fCounts.open}
          </span>
          {fCounts.fixing > 0 ? (
            <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
              修复中 {fCounts.fixing}
            </span>
          ) : null}
          <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
            待确认 {fCounts.recheck}
          </span>
          <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
            已修复 {fCounts.fixed}
          </span>
          {fCounts.published > 0 ? (
            <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
              已发布 {fCounts.published}
            </span>
          ) : null}
          {fCounts.closed > 0 ? (
            <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
              已关闭 {fCounts.closed}
            </span>
          ) : null}
          <span className="ml-auto flex items-center gap-1 text-foreground-subtlest">
            筛选
            {(["all", "unres", ...(hasMr ? (["res"] as const) : [])] as const).map((key) => (
              <button
                key={key}
                type="button"
                className={cn(
                  "rounded-md px-1.5 py-0.5",
                  filter === key ? "bg-selected text-foreground" : "hover:text-foreground",
                )}
                onClick={() => {
                  setFilter(key);
                  setFindingPage(1);
                  setCommentPage(1);
                }}
              >
                {key === "all"
                  ? "全部"
                  : key === "unres"
                    ? tab === "publish"
                      ? "MR评论"
                      : "未解决"
                    : "已解决"}
              </button>
            ))}
          </span>
        </div>
        {runConfig ? (
          <div className="text-ui-xs text-foreground-subtlest">
            上次评审配置：{runConfig.acp ? `ACP ${runConfig.acp} · ` : ""}
            {runConfig.model ? `${runConfig.model} · ` : ""}
            {runConfig.thinking ? `思考 ${runConfig.thinking} · ` : ""}
            {runConfig.customPrompt ? "含自定义提示词" : "无自定义提示词"}
          </div>
        ) : null}
      </div>

      <div className="flex flex-none gap-1 border-b border-border px-4">
        {(
          [
            ["diff", "代码变更"],
            ...(hasMr
              ? ([
                  [
                    "comments",
                    commentsLoading || commentsError
                      ? "Git评论"
                      : `Git评论 (${threadComments.length})`,
                  ],
                ] as const)
              : []),
            ["findings", `CR问题(${ownFindings.length})`],
            ...(hasMr ? ([["publish", `MR评论(${publishFindings.length})`]] as const) : []),
          ] as Array<[DetailTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={cn(
              "border-b-2 px-3 py-1.5 text-ui-base",
              tab === key
                ? "border-current font-medium text-foreground"
                : "border-transparent text-foreground-subtle hover:text-foreground",
            )}
            onClick={() => switchTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className={cn("min-h-0 flex-1", isLocalDiffTab ? "flex" : "overflow-y-auto px-4 py-3")}>
        {isLocalDiffTab ? (
          <div className="h-full min-h-0 w-full">
            <ReviewLocalDiffPane
              workspacePath={obj.kind === "worktree" ? obj.worktreePath : obj.workspacePath}
            />
          </div>
        ) : null}
        {tab === "diff" && obj.kind !== "local" && obj.kind !== "worktree" ? (
          obj.kind === "not-repo" ? (
            <div className="px-2 py-10 text-center text-ui-base text-foreground-subtle">
              非 git 目录：结构与其他目录一致，但没有 diff 可评审，也没有 CR / MR 能力。
            </div>
          ) : mrFiles && mrFiles.length > 0 ? (
            // MR patch 折叠列表 + 行级评论（§8.1）；渲染复用 DiffViewer，不在本文件自绘。
            <ReviewMrDiffPane files={mrFiles} onPublishComment={onPublishDiffComment} />
          ) : (
            <RemoteStateBlock
              loading={loadingRemote}
              error={mrFilesError}
              loadingText="读取 MR diff…"
              errorText="读取 MR diff 失败"
              emptyText="无变更内容"
              {...(onRetryDetail ? { onRetry: onRetryDetail } : {})}
            />
          )
        ) : null}

        {tab === "comments" && hasMr ? (
          <div className="flex flex-col gap-2">
            <div className="text-ui-xs text-foreground-subtle">
              Git 评论有两个状态维度：平台解决态（API
              事实）与本地修复态（待修复→修复中→待确认→已修复）。修复确认后自动回复并 Resolve。
            </div>
            {commentsLoading || commentsError || commentSlice.length === 0 ? (
              <RemoteStateBlock
                loading={commentsLoading}
                error={commentsError}
                loadingText="正在拉取 Git 评论…"
                errorText="拉取 Git 评论失败"
                emptyText={threadComments.length === 0 ? "暂无 Git 评论" : "无符合筛选的 Git 评论"}
                {...(onRetryDetail ? { onRetry: onRetryDetail } : {})}
              />
            ) : null}
            {commentSlice.map((comment) => {
              const fix = comment.discussionId ? commentFixes[comment.discussionId] : undefined;
              const replies = comments.filter(
                (candidate) => candidate.inReplyTo === comment.commentId,
              );
              return (
                <div key={comment.commentId} className="rounded-xl border border-border/60 p-3">
                  <div className="flex flex-wrap items-center gap-2 text-ui-xs text-foreground-subtle">
                    <span className="font-medium text-foreground">{comment.author}</span>
                    <span className="rounded bg-background-secondary px-1.5">
                      {comment.anchor && "path" in comment.anchor
                        ? `${comment.anchor.path}${comment.anchor.kind === "line" ? `:${comment.anchor.line}` : ""}`
                        : "PR 级"}
                    </span>
                    <span
                      className={cn(
                        "rounded px-1.5",
                        comment.resolved ? "text-green-600" : "text-orange-600",
                      )}
                    >
                      {comment.resolved ? "已解决" : "待解决"}
                    </span>
                    {fix ? (
                      <span className="rounded bg-background-secondary px-1.5 text-foreground-subtle">
                        修复：{COMMENT_FIX_STATE_LABEL[fix.fixState]}
                      </span>
                    ) : null}
                    {comment.outdated ? (
                      <span className="rounded px-1.5 text-foreground-subtlest">行已失效</span>
                    ) : null}
                  </div>
                  <div className="mt-1.5 whitespace-pre-wrap text-ui-base text-foreground">
                    {comment.body}
                  </div>
                  {replies.map((reply) => (
                    <div
                      key={reply.commentId}
                      className="mt-2 rounded-lg bg-background-secondary px-2.5 py-1.5 text-ui-base text-foreground-subtle"
                    >
                      <span className="mr-2 font-medium text-foreground">{reply.author}</span>
                      <span className="whitespace-pre-wrap">{reply.body}</span>
                    </div>
                  ))}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {fix?.fixState === "fixing" ? (
                      <span className="text-ui-xs text-orange-600">AI 修复中…</span>
                    ) : fix?.fixState === "recheck" ? (
                      <Button type="button" size="sm" onClick={() => onOpenPlanComment(comment)}>
                        查看修复方案 · 待确认
                      </Button>
                    ) : fix?.fixState === "fixed" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onOpenPlanComment(comment)}
                      >
                        查看修复方案
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!canFix}
                        onClick={() => onFixComment(comment)}
                      >
                        {canFix ? "让 AI 修复" : "需可写工作区"}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setReplyFor(replyFor === comment.commentId ? null : comment.commentId);
                        setReplyText("");
                      }}
                    >
                      回复
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!comment.discussionId}
                      onClick={() => onResolveComment(comment)}
                    >
                      {comment.resolved ? "取消解决" : "Resolve（API）"}
                    </Button>
                    <input
                      type="checkbox"
                      className="ml-auto size-4"
                      aria-label="选择评论"
                      checked={Boolean(selectedComments[comment.commentId])}
                      onChange={() => onToggleComment(comment.commentId)}
                    />
                  </div>
                  {replyFor === comment.commentId ? (
                    <div className="mt-2">
                      <textarea
                        className="min-h-16 w-full rounded-lg border border-border bg-background p-2 text-ui-base outline-none"
                        placeholder="回复这条评论（调 API 发新评论）…"
                        value={replyText}
                        onChange={(event) => setReplyText(event.target.value)}
                        aria-label="回复内容"
                      />
                      <div className="mt-1.5 flex gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={replyText.trim().length === 0}
                          onClick={() => {
                            onReplyComment(comment, replyText.trim());
                            setReplyFor(null);
                            setReplyText("");
                          }}
                        >
                          发送回复
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setReplyFor(null)}
                        >
                          取消
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
            {pager(filteredComments.length, commentPage, setCommentPage)}
            <div className="flex items-center gap-2 border-t border-border/60 pt-2.5">
              <span className="text-ui-xs text-foreground-subtle">勾选评论批量修复</span>
              <span className="flex-1" />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={selectedCommentCount === 0 || !canFix}
                onClick={() =>
                  onFixComments(
                    filteredComments.filter((comment) => selectedComments[comment.commentId]),
                  )
                }
              >
                修复选中（{selectedCommentCount}）
              </Button>
            </div>
          </div>
        ) : null}

        {tab === "findings" || tab === "publish" ? (
          <div className="flex flex-col gap-2">
            {findings.length === 0 ? (
              <FindingsEmptyState
                hasRecords={hasRecords}
                reviewRunning={reviewRunning}
                runningSessionId={runningSessionId}
                {...(onJumpSession ? { onJumpSession } : {})}
                {...(onStartReview ? { onStartReview } : {})}
                startDisabledReason={startDisabledReason}
              />
            ) : filteredFindings.length === 0 ? (
              <div className="px-2 py-10 text-center text-ui-base text-foreground-subtle">
                {tab === "publish"
                  ? "暂无 MR评论。已发布内容请查看「Git 评论」。"
                  : "无符合筛选的 CR 问题"}
              </div>
            ) : null}
            <div className="text-ui-xs text-foreground-subtle">
              {tab === "publish"
                ? "MR评论：发现项即评论，内容可直接修改，勾选后确认发布；发布成功转入 Git 评论。"
                : "CR问题：需要自己修复的发现项，勾选后直接修复或出方案，修复确认前都可修改建议并补充要求。"}
            </div>
            {findingSlice.map((finding) => {
              const fix = Boolean(finding.fixPlan);
              return (
                <div
                  key={finding.findingId}
                  className="cursor-pointer rounded-xl border border-border/60 p-3 hover:border-border"
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("button,textarea,input")) return;
                    onOpenIssue(finding);
                  }}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4"
                      aria-label={`选择 ${finding.title}`}
                      checked={Boolean(selectedFindings[finding.findingId])}
                      onChange={() => onToggleFinding(finding.findingId)}
                      onClick={(event) => event.stopPropagation()}
                    />
                    <span className="rounded border border-border px-1 text-ui-xs text-foreground-subtle">
                      {PRIORITY_LABEL[finding.priority]}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
                      {finding.title}
                    </span>
                    <span className="flex-none rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
                      {FINDING_STATE_LABEL[finding.state]}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-ui-xs text-foreground-subtlest">
                    {finding.repoRoot ? `${finding.repoRoot} · ` : ""}
                    {finding.file}
                    {finding.startLine ? `:${finding.startLine}` : ""}
                  </div>
                  <div className="mt-1 text-ui-xs text-foreground-subtle">{finding.detail}</div>
                  {fix ? (
                    <div className="mt-1 text-ui-xs text-green-700">
                      修复方案：{finding.fixPlan}
                    </div>
                  ) : null}
                  {finding.userNote ? (
                    <div className="mt-1 text-ui-xs text-blue-600">
                      我的补充：{finding.userNote}
                    </div>
                  ) : null}
                  {tab === "publish" && finding.state === "open" ? (
                    <textarea
                      className="mt-2 min-h-14 w-full rounded-lg border border-border bg-background p-2 text-ui-xs outline-none"
                      aria-label="编辑MR评论"
                      value={commentDrafts[finding.findingId] ?? findingCommentText(finding)}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) =>
                        onCommentDraftChange(finding.findingId, event.target.value)
                      }
                    />
                  ) : null}
                  <div
                    className="mt-2 flex flex-wrap items-center gap-1.5"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {finding.state === "open" ? (
                      <>
                        {finding.disposition === "fix" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={!canFix}
                            onClick={() => onFixFindings([finding.findingId])}
                          >
                            {canFix ? "让 AI 修复" : "需可写工作区"}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => onPublishFindings([finding.findingId])}
                          >
                            发布到 MR
                          </Button>
                        )}
                        {hasMr ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onToggleDisposition(finding)}
                          >
                            {finding.disposition === "fix" ? "改为发布评论" : "改为自己修复"}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onIgnoreFinding(finding.findingId)}
                        >
                          忽略
                        </Button>
                      </>
                    ) : finding.state === "fixing" ? (
                      <span className="text-ui-xs text-orange-600">AI 修复中…</span>
                    ) : finding.state === "recheck" || finding.state === "fixed" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onOpenPlanFinding(finding)}
                      >
                        {finding.state === "recheck" ? "查看修复方案 · 待确认" : "查看修复方案"}
                      </Button>
                    ) : finding.state === "published" && finding.publishedCommentUrl ? (
                      <span className="text-ui-xs text-foreground-subtlest">
                        已发布：{finding.publishedCommentUrl}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {pager(orderedFindings.length, findingPage, setFindingPage)}
            {tab === "publish" ? (
              <div className="flex items-center gap-2 border-t border-border/60 pt-2.5">
                <span className="text-ui-xs text-foreground-subtle">
                  {latestRecord?.publishMode === "auto" ? "自动发表" : "确认后发表（默认）"}
                </span>
                <span className="flex-1" />
                <Button
                  type="button"
                  size="sm"
                  disabled={selectedPubCount === 0}
                  onClick={() =>
                    onPublishFindings(
                      publishFindings
                        .filter((f) => selectedFindings[f.findingId] && isFindingOpen(f))
                        .map((f) => f.findingId),
                    )
                  }
                >
                  发布到 MR（{selectedPubCount}）
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2 border-t border-border/60 pt-2.5">
                <span className="text-ui-xs text-foreground-subtle">
                  {obj.kind === "local" || obj.kind === "worktree"
                    ? obj.kind === "local"
                      ? "本地变更未关联 MR · 不发表评论"
                      : "worktree 分支评审 · 不发表评论，问题清零后合并"
                    : "自己处理 · 修复只落本地工作区"}
                </span>
                <span className="flex-1" />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={selectedFindingCount === 0 || !canFix}
                  onClick={() =>
                    onFixFindings(
                      ownFindings
                        .filter((f) => selectedFindings[f.findingId] && f.state === "open")
                        .map((f) => f.findingId),
                    )
                  }
                >
                  直接修复（{selectedFindingCount}）
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={selectedFindingCount === 0 || !canFix}
                  onClick={() =>
                    onFixFindings(
                      ownFindings
                        .filter((f) => selectedFindings[f.findingId] && f.state === "open")
                        .map((f) => f.findingId),
                    )
                  }
                >
                  出方案（{selectedFindingCount}）
                </Button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
