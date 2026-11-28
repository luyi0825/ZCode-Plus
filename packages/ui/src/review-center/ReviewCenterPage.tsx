import { useCallback, useEffect, useMemo, useState } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useReviewCenter } from "./useReviewCenter.js";
import { parseReviewUrl } from "./parseReviewUrl.js";
import type {
  PullRequestSummary,
  ReviewCommentDraft,
  ReviewFindingState,
  ReviewRecord,
} from "./contract.js";

const PRIORITY_LABEL = { 0: "P0", 1: "P1", 2: "P2", 3: "P3" } as const;
const FINDING_STATE_NEXT = {
  open: "fixing",
  fixing: "recheck",
  recheck: "fixed",
  fixed: "open",
  ignored: "open",
  dismissed: "open",
} as const;

function prLabel(draft: ReviewCommentDraft): string {
  return `${draft.ref.owner}/${draft.ref.repo} #${draft.ref.number}`;
}

/**
 * 审查中心（docs/git/code-review-menu-design.md §4）。
 * 左侧是评审记录或按仓库的 PR 列表，右侧是发现、评论与发布。
 */
export function ReviewCenterPage({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  const { intl } = useZCodeIntl();
  const center = useReviewCenter({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  const [page, setPage] = useState<"records" | "prs">("records");
  const [recordId, setRecordId] = useState<string | null>(null);
  const [view, setView] = useState<"findings" | "drafts">("findings");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmDraftId, setConfirmDraftId] = useState<string | null>(null);
  const [repoPath, setRepoPath] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const linkTarget = useMemo(() => (linkOpen ? parseReviewUrl(linkValue) : null), [linkOpen, linkValue]);

  const record = useMemo(
    () => center.records.find((candidate) => candidate.reviewId === recordId) ?? center.records[0] ?? null,
    [center.records, recordId],
  );

  // 记录首次出现时做一次懒回填（评审会话的 ::code-comment 指令 → reviewHistory）。
  // 依赖用稳定的回调引用 + record，避免把每次渲染重建的 center 对象放进依赖。
  const { backfillFindings, loadRepoGroups } = center;
  useEffect(() => {
    if (record && record.findings.length === 0) void backfillFindings(record);
  }, [backfillFindings, record, record?.findings.length]);

  useEffect(() => {
    if (page === "prs" && center.repoGroups.length === 0) void loadRepoGroups();
  }, [center.repoGroups.length, loadRepoGroups, page]);

  const activeRepo = useMemo(
    () => center.repoGroups.find((group) => group.workspacePath === repoPath) ?? center.repoGroups[0] ?? null,
    [center.repoGroups, repoPath],
  );

  const saveDraft = useCallback(async () => {
    if (!record || body.trim().length === 0) return;
    setBusy("save");
    const saved = await center.saveDraft({ record, body: body.trim() });
    setBusy(null);
    if (saved) {
      setBody("");
      setNote(intl.formatMessage({ id: "reviewCenter.draftSaved" }));
    }
  }, [body, center, intl, record]);

  const publish = useCallback(
    async (draft: ReviewCommentDraft) => {
      setBusy(draft.draftId);
      const result = await center.publishDraft(draft);
      setBusy(null);
      setConfirmDraftId(null);
      setNote(
        result.ok
          ? intl.formatMessage({ id: "reviewCenter.published" })
          : intl.formatMessage({ id: "reviewCenter.publishFailed" }, { reason: result.message ?? "" }),
      );
    },
    [center, intl],
  );

  if (!center.available) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-sm text-foreground-subtle">
        {intl.formatMessage({ id: "reviewCenter.unavailable" })}
      </div>
    );
  }

  // 无工作区不阻断：外部 PR / 仓库评审的记录落在 external 作用域，照常列出；
  // 需要本地 git 的能力（PR 列表、当前 PR 解析、发布 cwd）在下方各自降级。
  const hasWorkspace = workspacePath.trim().length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex flex-none items-center gap-3 border-b border-border px-4 py-2">
        <h1 className="text-sm font-medium text-foreground">
          {intl.formatMessage({ id: "reviewCenter.title" })}
        </h1>
        <span className="text-xs text-foreground-subtle">
          {page === "records"
            ? intl.formatMessage({ id: "reviewCenter.recordCount" }, { count: center.records.length })
            : intl.formatMessage({ id: "reviewCenter.repoCount" }, { count: center.repoGroups.length })}
        </span>
        <div className="ml-auto flex items-center gap-1 rounded-lg border border-border bg-background-secondary p-0.5">
          {(["records", "prs"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={`h-6 rounded-md px-2 text-xs ${
                page === kind
                  ? "border border-border bg-background text-foreground"
                  : "text-foreground-subtle hover:text-foreground"
              }`}
              aria-pressed={page === kind}
              onClick={() => setPage(kind)}
            >
              {intl.formatMessage({
                id: kind === "records" ? "reviewCenter.tabRecords" : "reviewCenter.tabPullRequests",
              })}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="h-6 rounded-md border border-border px-2 text-xs text-foreground-subtle hover:text-foreground"
          aria-pressed={linkOpen}
          onClick={() => setLinkOpen((open) => !open)}
        >
          + {intl.formatMessage({ id: "reviewCenter.addLink" })}
        </button>
        <button
          type="button"
          className="h-6 rounded-md border border-border px-2 text-xs text-foreground-subtle hover:text-foreground"
          onClick={() => void (page === "records" ? center.refresh() : center.loadRepoGroups())}
        >
          {intl.formatMessage({ id: "reviewCenter.refresh" })}
        </button>
      </header>

      {linkOpen ? (
        <div className="flex-none border-b border-border bg-background-secondary px-4 py-2">
          <input
            className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
            placeholder={intl.formatMessage({ id: "reviewCenter.linkPlaceholder" })}
            value={linkValue}
            onChange={(event) => setLinkValue(event.target.value)}
            aria-label={intl.formatMessage({ id: "reviewCenter.linkPlaceholder" })}
          />
          {linkValue.trim().length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              {linkTarget && linkTarget.kind !== "invalid" ? (
                <>
                  <span className="font-mono text-foreground">
                    {linkTarget.owner}/{linkTarget.repo}
                    {linkTarget.kind === "pull-request" ? ` #${linkTarget.number}` : ""}
                  </span>
                  <span className="rounded-full bg-background px-1.5 text-[10px] text-foreground-subtle">
                    {intl.formatMessage({
                      id:
                        linkTarget.kind === "pull-request"
                          ? "reviewCenter.linkPr"
                          : "reviewCenter.linkRepo",
                    })}
                  </span>
                  <span className="flex-1" />
                  <button
                    type="button"
                    className="h-6 rounded-md border border-border px-2 text-[11px] text-foreground-subtle hover:text-foreground"
                    onClick={() => setNote(intl.formatMessage({ id: "reviewCenter.linkPending" }))}
                  >
                    {intl.formatMessage({ id: "reviewCenter.readonlyReview" })}
                  </button>
                  <button
                    type="button"
                    className="h-6 rounded-md border border-border px-2 text-[11px] text-foreground-subtle hover:text-foreground"
                    onClick={() => setNote(intl.formatMessage({ id: "reviewCenter.linkPending" }))}
                  >
                    {intl.formatMessage({ id: "reviewCenter.cloneAndReview" })}
                  </button>
                </>
              ) : (
                <span className="text-destructive">
                  {intl.formatMessage({ id: "reviewCenter.linkInvalid" })}
                </span>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {center.error ? (
        <div className="flex-none border-b border-border px-4 py-2 text-xs text-destructive">
          {center.error}
        </div>
      ) : null}
      {note ? (
        <div className="flex-none border-b border-border px-4 py-2 text-xs text-foreground-subtle">
          {note}
        </div>
      ) : null}

      {!hasWorkspace ? (
        <div className="flex-none border-b border-border bg-background-secondary px-4 py-2 text-xs text-foreground-subtle">
          {intl.formatMessage({ id: "reviewCenter.needsWorkspaceHint" })}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="w-64 flex-none overflow-y-auto border-r border-border p-2">
          {page === "records" ? (
            center.records.length === 0 ? (
              <p className="px-2 py-3 text-xs text-foreground-subtle">
                {intl.formatMessage({ id: "reviewCenter.emptyRecords" })}
              </p>
            ) : (
              center.records.map((item) => (
                <button
                  key={item.reviewId}
                  type="button"
                  className={`mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left ${
                    item.reviewId === record?.reviewId ? "bg-selected" : "hover:bg-hover"
                  }`}
                  onClick={() => {
                    setRecordId(item.reviewId);
                    setView("findings");
                    setSelected({});
                  }}
                >
                  <span className="text-xs font-medium text-foreground">
                    {intl.formatMessage({ id: "reviewCenter.recordTarget" }, {
                      source: item.target.source.kind === "pull-request"
                        ? `PR #${item.target.source.ref.number}`
                        : item.target.source.sourceId,
                    })}
                  </span>
                  <span className="text-ui-xs text-foreground-subtle">
                    {intl.formatMessage({ id: "reviewCenter.recordMeta" }, {
                      count: item.findings.length,
                      time: new Date(item.createdAt).toLocaleString(),
                    })}
                  </span>
                </button>
              ))
            )
          ) : center.repoGroups.length === 0 ? (
            <p className="px-2 py-3 text-xs text-foreground-subtle">
              {intl.formatMessage({ id: "reviewCenter.emptyRepos" })}
            </p>
          ) : (
            center.repoGroups.map((group) => (
              <button
                key={group.workspacePath}
                type="button"
                className={`mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left ${
                  group.workspacePath === activeRepo?.workspacePath ? "bg-selected" : "hover:bg-hover"
                }`}
                onClick={() => setRepoPath(group.workspacePath)}
              >
                <span className="text-xs font-medium text-foreground">{group.name}</span>
                <span className="text-ui-xs text-foreground-subtle">
                  {group.error
                    ? group.error
                    : intl.formatMessage({ id: "reviewCenter.repoPrCount" }, { count: group.prs.length })}
                </span>
              </button>
            ))
          )}
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          {page === "records" ? (
            record ? (
              <RecordDetail
                record={record}
                view={view}
                selected={selected}
                drafts={center.drafts}
                body={body}
                busy={busy}
                confirmDraftId={confirmDraftId}
                onViewChange={setView}
                onToggleFinding={(findingId) =>
                  setSelected((current) => {
                    const next = { ...current };
                    if (next[findingId]) delete next[findingId];
                    else next[findingId] = true;
                    return next;
                  })
                }
                onCycleState={(findingId, state) => void center.updateFindingState(findingId, state)}
                onBodyChange={setBody}
                onSaveDraft={() => void saveDraft()}
                onAskPublish={setConfirmDraftId}
                onCancelPublish={() => setConfirmDraftId(null)}
                onConfirmPublish={(draft) => void publish(draft)}
                onDeleteDraft={(draftId) => void center.deleteDraft(draftId)}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center px-6 text-sm text-foreground-subtle">
                {intl.formatMessage({ id: "reviewCenter.emptyRecords" })}
              </div>
            )
          ) : (
            <PullRequestPanel repo={activeRepo} />
          )}
        </section>
      </div>
    </div>
  );
}

function RecordDetail({
  record,
  view,
  selected,
  drafts,
  body,
  busy,
  confirmDraftId,
  onViewChange,
  onToggleFinding,
  onCycleState,
  onBodyChange,
  onSaveDraft,
  onAskPublish,
  onCancelPublish,
  onConfirmPublish,
  onDeleteDraft,
}: {
  record: ReviewRecord;
  view: "findings" | "drafts";
  selected: Record<string, boolean>;
  drafts: ReviewCommentDraft[];
  body: string;
  busy: string | null;
  confirmDraftId: string | null;
  onViewChange: (view: "findings" | "drafts") => void;
  onToggleFinding: (findingId: string) => void;
  onCycleState: (findingId: string, state: ReviewFindingState) => void;
  onBodyChange: (value: string) => void;
  onSaveDraft: () => void;
  onAskPublish: (draftId: string) => void;
  onCancelPublish: () => void;
  onConfirmPublish: (draft: ReviewCommentDraft) => void;
  onDeleteDraft: (draftId: string) => void;
}) {
  const { intl } = useZCodeIntl();
  const sourceLabel =
    record.target.source.kind === "pull-request"
      ? `${record.target.source.ref.owner}/${record.target.source.ref.repo} #${record.target.source.ref.number}`
      : record.target.source.sourceId;
  const selectedCount = record.findings.filter((finding) => selected[finding.findingId]).length;

  return (
    <>
      <div className="flex flex-none items-center gap-2 border-b border-border px-4 py-2">
        <span className="text-sm font-medium text-foreground">
          {intl.formatMessage({ id: "reviewCenter.recordTitle" }, { source: sourceLabel })}
        </span>
        <span className="text-ui-xs text-foreground-subtle">
          {intl.formatMessage({ id: "reviewCenter.recordRepos" }, { count: record.repos.length })}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {(["findings", "drafts"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={`h-6 rounded-md px-2 text-xs ${
                view === kind ? "bg-selected text-foreground" : "text-foreground-subtle hover:text-foreground"
              }`}
              aria-pressed={view === kind}
              onClick={() => onViewChange(kind)}
            >
              {intl.formatMessage(
                { id: kind === "findings" ? "reviewCenter.tabFindings" : "reviewCenter.tabDrafts" },
                {
                  count:
                    kind === "findings" ? record.findings.length : drafts.length,
                },
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {view === "findings" ? (
          record.findings.length === 0 ? (
            <p className="px-4 py-6 text-xs text-foreground-subtle">
              {intl.formatMessage({ id: "reviewCenter.emptyFindings" })}
            </p>
          ) : (
            record.findings.map((finding) => (
              <div key={finding.findingId} className="border-b border-border px-4 py-2.5 hover:bg-hover">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={Boolean(selected[finding.findingId])}
                    aria-label={finding.title}
                    className={`flex size-4 flex-none items-center justify-center rounded border text-[10px] ${
                      selected[finding.findingId]
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border text-transparent"
                    }`}
                    onClick={() => onToggleFinding(finding.findingId)}
                  >
                    ✓
                  </button>
                  <span className="rounded border border-border px-1 text-[10px] text-foreground-subtle">
                    {PRIORITY_LABEL[finding.priority]}
                  </span>
                  <span className="text-xs font-medium text-foreground">{finding.title}</span>
                  <button
                    type="button"
                    className="ml-auto rounded-full bg-background-secondary px-1.5 text-[10px] text-foreground-subtle hover:text-foreground"
                    onClick={() => onCycleState(finding.findingId, FINDING_STATE_NEXT[finding.state])}
                  >
                    {intl.formatMessage({ id: `reviewCenter.state.${finding.state}` })}
                  </button>
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-foreground-subtle">
                  {finding.file}
                  {finding.startLine ? `:${finding.startLine}` : ""}
                  {finding.repoRoot ? ` · ${finding.repoRoot}` : ""}
                </div>
                <p className="mt-1 text-xs text-foreground-subtle">{finding.detail}</p>
              </div>
            ))
          )
        ) : (
          <div className="px-4 py-3">
            <div className="mb-2 text-xs text-foreground-subtle">
              {intl.formatMessage(
                { id: "reviewCenter.selectedFindings" },
                { count: selectedCount },
              )}
            </div>
            {drafts.map((draft) => (
              <div key={draft.draftId} className="mb-2 rounded-lg border border-border p-2.5">
                <p className="text-xs text-foreground">{draft.body}</p>
                <div className="mt-1 font-mono text-[11px] text-foreground-subtle">
                  {draft.anchor && "path" in draft.anchor
                    ? `${draft.anchor.path}${draft.anchor.kind === "line" ? `:${draft.anchor.line}` : ""}`
                    : ""}
                  {draft.anchor ? " · " : ""}
                  {prLabel(draft)}
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  {confirmDraftId === draft.draftId ? (
                    <>
                      <span className="text-[11px] text-destructive">
                        {intl.formatMessage({ id: "reviewCenter.publishConfirm" }, { target: prLabel(draft) })}
                      </span>
                      <button
                        type="button"
                        className="h-6 rounded-md bg-primary px-2 text-[11px] text-primary-foreground"
                        disabled={busy === draft.draftId}
                        onClick={() => onConfirmPublish(draft)}
                      >
                        {intl.formatMessage({ id: "reviewCenter.confirm" })}
                      </button>
                      <button
                        type="button"
                        className="h-6 rounded-md border border-border px-2 text-[11px]"
                        onClick={onCancelPublish}
                      >
                        {intl.formatMessage({ id: "reviewCenter.cancel" })}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="h-6 rounded-md border border-border px-2 text-[11px] text-foreground-subtle hover:text-foreground"
                        disabled={busy === draft.draftId}
                        onClick={() => onAskPublish(draft.draftId)}
                      >
                        {intl.formatMessage({ id: "reviewCenter.publish" })}
                      </button>
                      <button
                        type="button"
                        className="h-6 rounded-md border border-border px-2 text-[11px] text-foreground-subtle hover:text-foreground"
                        onClick={() => onDeleteDraft(draft.draftId)}
                      >
                        {intl.formatMessage({ id: "reviewCenter.discard" })}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}

            <textarea
              className="min-h-20 w-full rounded-lg border border-border bg-background p-2 text-xs text-foreground outline-none"
              placeholder={intl.formatMessage({ id: "reviewCenter.draftPlaceholder" })}
              value={body}
              onChange={(event) => onBodyChange(event.target.value)}
            />
            <div className="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                className="h-6 rounded-md border border-border px-2 text-[11px] text-foreground-subtle hover:text-foreground"
                disabled={busy === "save" || body.trim().length === 0}
                onClick={onSaveDraft}
              >
                {intl.formatMessage({ id: "reviewCenter.saveDraft" })}
              </button>
              <span className="text-[11px] text-foreground-subtle">
                {intl.formatMessage({ id: "reviewCenter.draftHint" })}
              </span>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function PullRequestPanel({
  repo,
}: {
  repo: {
    workspacePath: string;
    repoRoot: string;
    name: string;
    prs: PullRequestSummary[];
    error?: string;
  } | null;
}) {
  const { intl } = useZCodeIntl();
  if (!repo) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-sm text-foreground-subtle">
        {intl.formatMessage({ id: "reviewCenter.emptyRepos" })}
      </div>
    );
  }
  return (
    <>
      <div className="flex flex-none items-center gap-2 border-b border-border px-4 py-2">
        <span className="text-sm font-medium text-foreground">{repo.name}</span>
        <span className="font-mono text-[11px] text-foreground-subtle">{repo.repoRoot}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {repo.error ? (
          <p className="px-4 py-4 text-xs text-destructive">{repo.error}</p>
        ) : repo.prs.length === 0 ? (
          <p className="px-4 py-4 text-xs text-foreground-subtle">
            {intl.formatMessage({ id: "reviewCenter.emptyPullRequests" })}
          </p>
        ) : (
          repo.prs.map((pr) => (
            <div key={pr.ref.number} className="border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-foreground-subtle">#{pr.ref.number}</span>
                <span className="text-xs font-medium text-foreground">{pr.title}</span>
                <span className="rounded-full bg-background-secondary px-1.5 text-[10px] text-foreground-subtle">
                  {pr.isDraft ? intl.formatMessage({ id: "reviewCenter.prDraft" }) : pr.state}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-foreground-subtle">
                {pr.author} · {pr.ref.headBranch} · +{pr.additions} −{pr.deletions}
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}
