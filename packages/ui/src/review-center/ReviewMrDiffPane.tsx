// MR diff 折叠列表 + 行级评论（docs/git/code-review-menu-design.md §8.1，2026-12-02）。
// 渲染复用 DiffViewer（@pierre/diffs PatchDiff：shiki 高亮 / 行号 / word-diff），
// 不再裸 <pre> 直吐 patch 文本；MR 常见数百文件，卡片默认折叠、展开才挂载渲染。
// 行级评论与 §9.2 发现项同一条降级链：可锚定行 → 行级单行锚（多行选区取起始行，
// GitLab line_range 需 line_code）；不可锚定 → 文件级；平台拒锚 → PR 级（publishDiffComment 兜底）。
// 发布直达不落草稿（草稿页签已废 §8.3），发布成功由父级刷新 Git 评论。
import { useCallback, useMemo, useState } from "react";
import type { FileDiffOptions, SelectedLineRange } from "@pierre/diffs";
import type { CommentAnchor, PullRequestFileSnapshot } from "./contract.js";
import { countPatchLines, isLineAnchorable, parseAnchorableLines } from "./contract.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { CommitFileAdditions, CommitFileDeletions } from "@/components/ai-elements/commit.js";
import { DiffViewer, type DiffViewerSelectedLineRange } from "@/components/ui/diff-viewer.js";

export interface ReviewMrDiffPublishInput {
  body: string;
  anchor: CommentAnchor;
}

export type ReviewMrDiffPublishHandler = (
  input: ReviewMrDiffPublishInput,
) => Promise<{ ok: boolean; message?: string }>;

interface ReviewMrDiffPaneProps {
  files: PullRequestFileSnapshot[];
  /** 缺省（旧 Host / 会话记录详情未接 MR 发布链路）时评论按钮不可用。 */
  onPublishComment?: ReviewMrDiffPublishHandler;
}

/** 选中行 → 评论锚（§6.1 坐标系）：新侧=right / 旧侧=left；多行选区取起始行单行锚。 */
function buildDiffAnchor(file: PullRequestFileSnapshot, selection: DiffLineSelection): CommentAnchor {
  if (!file.patch || selection.start === null || selection.side === null) {
    return { kind: "file", path: file.path };
  }
  const anchorable = file.anchorableLines ?? parseAnchorableLines(file.patch);
  if (isLineAnchorable(anchorable, selection.start, selection.side)) {
    return { kind: "line", path: file.path, line: selection.start, side: selection.side };
  }
  return { kind: "file", path: file.path };
}

/** 拖选 / gutter 点选的行区间（@pierre/diffs SelectionSide 已归一为锚点侧别）。 */
interface DiffLineSelection {
  start: number | null;
  end: number | null;
  side: "left" | "right" | null;
}

interface DiffCommentDraft extends DiffLineSelection {
  text: string;
  /** 上次发布失败信息；内容保留可重试（与发现项发布失败不丢内容同口径）。 */
  error?: string;
}

export function ReviewMrDiffPane({ files, onPublishComment }: ReviewMrDiffPaneProps) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const filteredFiles = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? files.filter((file) => file.path.toLowerCase().includes(needle))
      : files;
  }, [files, query]);
  const lineStats = useMemo(() => countPatchLines(files), [files]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-ui-xs text-foreground-subtle">
        <span>
          MR diff（平台侧 patch）·{" "}
          {filteredFiles.length === files.length
            ? `${files.length} 个文件`
            : `${filteredFiles.length} / ${files.length} 个文件`}
        </span>
        {lineStats.additions > 0 || lineStats.deletions > 0 ? (
          <>
            <CommitFileAdditions count={lineStats.additions} />
            <CommitFileDeletions count={lineStats.deletions} />
          </>
        ) : null}
        <input
          className="ml-auto w-56 rounded-md border border-border bg-background px-2 py-1 text-ui-xs outline-none"
          placeholder="过滤文件路径…"
          aria-label="过滤 MR 文件路径"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {filteredFiles.map((file) => {
        const fileKey = `${file.path}-${file.status}`;
        return (
          <ReviewMrDiffFileCard
            key={fileKey}
            file={file}
            expanded={Boolean(expanded[fileKey])}
            onToggle={() =>
              setExpanded((current) => ({ ...current, [fileKey]: !current[fileKey] }))
            }
            onPublishComment={onPublishComment}
          />
        );
      })}
      {filteredFiles.length === 0 ? (
        <div className="px-2 py-10 text-center text-ui-base text-foreground-subtle">
          无匹配文件
        </div>
      ) : null}
    </div>
  );
}

interface ReviewMrDiffFileCardProps {
  file: PullRequestFileSnapshot;
  expanded: boolean;
  onToggle: () => void;
  onPublishComment?: ReviewMrDiffPublishHandler;
}

function ReviewMrDiffFileCard({ file, expanded, onToggle, onPublishComment }: ReviewMrDiffFileCardProps) {
  const [draft, setDraft] = useState<DiffCommentDraft | null>(null);
  const [publishing, setPublishing] = useState(false);
  const fileStats = useMemo(() => (file.patch ? countPatchLines([file]) : null), [file]);

  // 拖拽选行与 gutter 点选收敛到同一 range 处理（与 code-viewer 评论入口同策略）。
  const applySelection = useCallback((range: SelectedLineRange | null) => {
    if (!range || range.start <= 0) return;
    const side = range.side === "deletions" || range.endSide === "deletions" ? "left" : "right";
    setDraft({ start: range.start, end: range.end, side, text: "" });
  }, []);
  const diffOptions = useMemo<FileDiffOptions<undefined>>(
    () => ({
      enableLineSelection: true,
      enableGutterUtility: true,
      lineHoverHighlight: "both",
      onLineSelectionEnd: applySelection,
      onGutterUtilityClick: applySelection,
    }),
    [applySelection],
  );
  // 草稿在评的行区间回灌给 DiffViewer 保持高亮；侧别映射回 @pierre/diffs 坐标系。
  const selectedLines = useMemo<DiffViewerSelectedLineRange | null>(() => {
    if (!draft || draft.start === null) return null;
    return {
      start: draft.start,
      end: draft.end ?? draft.start,
      side: draft.side === "left" ? "deletions" : "additions",
    };
  }, [draft]);

  const anchor = draft ? buildDiffAnchor(file, draft) : null;
  const anchorLabel = (() => {
    if (!draft) return "";
    if (draft.start === null || draft.side === null) {
      return `${file.path}（文件级）`;
    }
    const rangeText = draft.end !== null && draft.end !== draft.start ? `-${draft.end}` : "";
    return `${file.path}:${draft.start}${rangeText}（${draft.side === "right" ? "新侧" : "旧侧"}${
      anchor?.kind === "file" ? " · 行不可锚定，降为文件级" : ""
    }）`;
  })();

  const publish = () => {
    const body = draft?.text.trim() ?? "";
    if (!body || !onPublishComment || publishing || !draft) return;
    setPublishing(true);
    void onPublishComment({ body, anchor: buildDiffAnchor(file, draft) })
      .then((result) => {
        if (result.ok) {
          setDraft(null);
        } else {
          setDraft((current) =>
            current ? { ...current, error: result.message ?? "发布失败" } : current,
          );
        }
      })
      .finally(() => setPublishing(false));
  };

  const openFileLevelDraft = () => {
    // 已有文件级草稿再点一次 = 收起；行级草稿在评时点击改为文件级。
    setDraft((current) =>
      current && current.start === null ? null : { start: null, end: null, side: null, text: "" },
    );
  };

  return (
    <div className="rounded-lg border border-border/60 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          aria-expanded={expanded}
          aria-label={`${expanded ? "折叠" : "展开"} ${file.path}`}
          onClick={onToggle}
        >
          <span className="flex-none text-ui-xs text-foreground-subtle">{expanded ? "▾" : "▸"}</span>
          <span className="min-w-0 truncate font-mono text-ui-base text-foreground">{file.path}</span>
        </button>
        <span className="rounded bg-background-secondary px-1.5 text-ui-xs text-foreground-subtle">
          {file.status}
        </span>
        {fileStats && (fileStats.additions > 0 || fileStats.deletions > 0) ? (
          <>
            <CommitFileAdditions count={fileStats.additions} />
            <CommitFileDeletions count={fileStats.deletions} />
          </>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!onPublishComment}
          title={onPublishComment ? "评论此文件（可选行级）" : "当前 Host 未提供评审发布服务"}
          onClick={openFileLevelDraft}
        >
          评论
        </Button>
      </div>
      {expanded ? (
        <div className="mt-2">
          {file.patch ? (
            <div className="max-h-96 overflow-auto rounded-lg border border-border/60 bg-background">
              <DiffViewer
                patch={file.patch}
                options={diffOptions}
                selectedLines={selectedLines}
                fontSizePx={12}
              />
            </div>
          ) : (
            <div className="rounded-lg bg-background-secondary p-2 text-ui-xs text-foreground-subtlest">
              二进制 / 超大文件，无 patch（评论只能文件级）
            </div>
          )}
          {draft ? (
            <div className="mt-2 rounded-lg border border-border bg-background-secondary p-2">
              <div className="text-ui-xs text-foreground-subtle">评论锚点：{anchorLabel}</div>
              <textarea
                className={cn(
                  "mt-1.5 min-h-16 w-full rounded-lg border border-border bg-background p-2 text-ui-base outline-none",
                  draft.error ? "border-red-500" : "",
                )}
                placeholder="对选中行发表 Git 评论（发布到平台 MR）…"
                aria-label="行级评论内容"
                value={draft.text}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, text: event.target.value } : current,
                  )
                }
              />
              {draft.error ? (
                <div className="mt-1 text-ui-xs text-red-600">
                  发布失败：{draft.error}（内容保留，可重试；平台拒锚会自动降为 PR 级）
                </div>
              ) : null}
              <div className="mt-1.5 flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={draft.text.trim().length === 0 || publishing}
                  onClick={publish}
                >
                  {publishing ? "发布中…" : "发布评论"}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setDraft(null)}>
                  取消
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
