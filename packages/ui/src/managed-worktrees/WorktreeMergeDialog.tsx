// worktree 任务的「合并回分支」对话框（docs/git/worktree.md §3.13/§3.14）。
// 目标分支可选（默认主 checkout 当前检出分支）；无冲突直接合并，冲突时可让 AI
// 在隔离现场解冲突（AI 会话），完成后回来「完成合入」。每次打开实时读取，不缓存。
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { GitMerge, Sparkles } from "lucide-react";
import type {
  ManagedWorktreeAiMerge,
  ManagedWorktreeMergeTarget,
  MergeManagedWorktreeResult,
} from "@zcode/shared";
import type { IManagedWorktreeService } from "./contract.js";
import { describeMergeError, type RowError } from "./mergeErrors.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { Textarea } from "@/components/ui/textarea.js";
import { toast } from "@/components/ui/toast.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

interface WorktreeMergeDialogProps {
  service: IManagedWorktreeService;
  projectId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  /** 发起合并的受管 worktree 根目录（任务 cwd 所在）。 */
  worktreePath: string;
  onClose(): void;
  /** 打开 AI 合并会话（同 workspace 下导航）。 */
  onOpenSession(sessionId: string): void;
}

/** 冲突处理步骤持有的是失败分支（merge-conflict 带 conflictFiles，§3.14）。 */
type MergeConflictResult = Extract<MergeManagedWorktreeResult, { ok: false }>;

/** 目标分支单选行：主 checkout 检出的默认选中，被其他 worktree 检出的禁用。 */
function BranchOption({
  target,
  selected,
  onSelect,
  label,
}: {
  target: ManagedWorktreeMergeTarget;
  selected: boolean;
  onSelect(): void;
  label: string;
}) {
  const disabled = Boolean(target.checkedOutPath) && !target.isMainCheckout;
  return (
    <label
      data-testid="worktree-merge-branch-option"
      data-branch={target.branch}
      className={disabled ? "flex cursor-not-allowed items-center gap-2 opacity-50" : "flex items-center gap-2"}
    >
      <input
        type="radio"
        name="worktree-merge-target"
        className="size-4 shrink-0 accent-[var(--foreground)]"
        checked={selected}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="min-w-0 flex-1 truncate font-mono text-ui-base">{target.branch}</span>
      {target.isMainCheckout ? (
        <Badge className="h-5 shrink-0 rounded-lg bg-tag px-2 text-ui-xs font-medium text-foreground-subtle">
          {label}
        </Badge>
      ) : disabled ? (
        <span className="shrink-0 text-ui-xs text-foreground-subtlest">{label}</span>
      ) : null}
    </label>
  );
}

export function WorktreeMergeDialog({
  service,
  projectId,
  workspacePath,
  workspaceIdentity,
  worktreePath,
  onClose,
  onOpenSession,
}: WorktreeMergeDialogProps) {
  const { intl } = useZCodeIntl();
  const msg = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `git.managedWorktree.mergeDialog.${id}` }, values);
  const [targets, setTargets] = useState<ManagedWorktreeMergeTarget[] | null>(null);
  const [selectedBranch, setSelectedBranch] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [conflict, setConflict] = useState<MergeConflictResult | null>(null);
  const [prompt, setPrompt] = useState("");
  const [startingAi, setStartingAi] = useState(false);
  const [aiMerge, setAiMerge] = useState<ManagedWorktreeAiMerge | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [error, setError] = useState<RowError | null>(null);
  // 读取失败的诊断信息（文案在渲染层格式化）：保持 reload 依赖稳定，避免每次渲染重发请求。
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [listed, aiMerges] = await Promise.all([
        service.listMergeTargetBranches({ projectId }),
        service.listAiMerges({ projectId }),
      ]);
      setLoadError(null);
      setTargets(listed);
      setAiMerge(aiMerges[0] ?? null);
      setSelectedBranch((previous) => {
        if (previous && listed?.some((item) => item.branch === previous)) return previous;
        return listed?.find((item) => item.isMainCheckout)?.branch ?? listed?.[0]?.branch ?? null;
      });
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      logger.warn("[worktree-merge] 读取合并目标失败", { projectId, error: detail });
      setLoadError(detail);
    }
  }, [service, projectId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const merge = async () => {
    if (!selectedBranch || merging) return;
    setMerging(true);
    setError(null);
    try {
      const result = await service.mergeWorktree({
        projectId,
        path: worktreePath,
        targetBranch: selectedBranch,
      });
      if (result.ok) {
        logger.info("[worktree-merge] 已合并", { worktreePath, branch: selectedBranch });
        toast(msg("mergedToast", { count: String(result.mergedCount) }));
        onClose();
        return;
      }
      if (result.error.code === "merge-conflict" && (result.conflictFiles?.length ?? 0) > 0) {
        // 冲突进入「冲突处理」步骤（§3.14）：让 AI 合并或手动。
        setConflict(result);
        await reload();
        return;
      }
      setError(describeMergeError(intl, result.error));
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      logger.warn("[worktree-merge] 合并失败", { worktreePath, error: detail });
      setError({ message: msg("errorGeneric"), detail });
    } finally {
      setMerging(false);
    }
  };

  const startAi = async () => {
    if (!selectedBranch || startingAi || !conflict) return;
    setStartingAi(true);
    setError(null);
    try {
      const result = await service.startAiMerge({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        projectId,
        worktreePath,
        targetBranch: selectedBranch,
        prompt: prompt.trim() || null,
      });
      if (result.ok) {
        logger.info("[worktree-merge] AI 合并任务已创建", {
          sessionId: result.aiMerge.sessionId,
          targetBranch: selectedBranch,
        });
        toast(msg("aiStartedToast"));
        onOpenSession(result.aiMerge.sessionId);
        onClose();
        return;
      }
      setError(describeMergeError(intl, result.error));
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      logger.warn("[worktree-merge] 创建 AI 合并失败", { worktreePath, error: detail });
      setError({ message: msg("errorGeneric"), detail });
    } finally {
      setStartingAi(false);
    }
  };

  const finalize = async () => {
    if (!aiMerge || finalizing) return;
    setFinalizing(true);
    setError(null);
    try {
      const result = await service.finalizeAiMerge({
        projectId,
        aiMergeId: aiMerge.id,
      });
      if (result.ok) {
        logger.info("[worktree-merge] AI 合并已合入", { aiMergeId: aiMerge.id });
        toast(msg("aiFinalizedToast", { count: String(result.mergedCount) }));
        onClose();
        return;
      }
      setError(describeMergeError(intl, result.error));
      await reload();
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      logger.warn("[worktree-merge] 完成合入失败", { aiMergeId: aiMerge.id, error: detail });
      setError({ message: msg("errorGeneric"), detail });
    } finally {
      setFinalizing(false);
    }
  };

  const conflictFiles = conflict?.conflictFiles ?? [];

  const errorBlock: ReactNode = error ? (
    <p role="alert" className="break-words text-ui-sm text-destructive">
      {error.message}
      {error.detail ? (
        <span className="mt-0.5 block break-all font-mono text-ui-sm text-foreground-subtle">
          {error.detail}
        </span>
      ) : null}
    </p>
  ) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-testid="worktree-merge-dialog"
        className="flex max-h-[85vh] flex-col gap-4 sm:max-w-xl"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{msg("title")}</DialogTitle>
          <DialogDescription className="break-words">{msg("description")}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          {aiMerge ? (
            <div
              data-testid="worktree-merge-ai-card"
              data-phase={aiMerge.scenePhase}
              className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface px-3 py-2.5"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Sparkles className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
                <span className="text-ui-base font-medium">{msg("aiCardTitle")}</span>
                <Badge className="h-5 rounded-lg bg-tag px-2 text-ui-xs font-medium text-foreground-subtle">
                  {aiMerge.targetBranch}
                </Badge>
                {aiMerge.scenePhase === "committed" ? (
                  <Button
                    type="button"
                    size="sm"
                    className="ml-auto shrink-0 rounded-lg"
                    data-testid="worktree-merge-finalize"
                    disabled={finalizing}
                    onClick={() => void finalize()}
                  >
                    {finalizing ? <Spinner className="size-3.5" /> : null}
                    {msg("aiFinalize")}
                  </Button>
                ) : null}
                {aiMerge.scenePhase === "conflicted" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="ml-auto shrink-0 rounded-lg"
                    onClick={() => onOpenSession(aiMerge.sessionId)}
                  >
                    {msg("aiCardOpenSession")}
                  </Button>
                ) : null}
              </div>
              <p className="text-ui-sm text-foreground-subtle">
                {aiMerge.scenePhase === "committed"
                  ? msg("aiCardReady")
                  : aiMerge.scenePhase === "conflicted"
                    ? msg("aiCardWaiting")
                    : msg("aiCardMissing")}
              </p>
              {aiMerge.prompt ? (
                <p className="break-words text-ui-sm text-foreground-subtlest">
                  {msg("aiCardPrompt")}：{aiMerge.prompt}
                </p>
              ) : null}
            </div>
          ) : null}
          {conflict ? (
            <div className="flex min-w-0 flex-col gap-3">
              <p className="text-ui-base font-medium">
                {msg("conflictTitle", { count: String(conflictFiles.length) })}
              </p>
              <ul data-testid="worktree-merge-conflict-files" className="min-w-0 break-all font-mono text-ui-sm text-foreground-subtle">
                {conflictFiles.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
              <div className="flex min-w-0 flex-col gap-2">
                <label className="text-ui-sm text-foreground-subtle" htmlFor="worktree-merge-prompt">
                  {msg("aiPromptLabel")}
                </label>
                <Textarea
                  id="worktree-merge-prompt"
                  value={prompt}
                  placeholder={msg("aiPromptPlaceholder")}
                  className="min-h-20"
                  onChange={(event) => setPrompt(event.target.value)}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-lg"
                    data-testid="worktree-merge-start-ai"
                    disabled={startingAi}
                    onClick={() => void startAi()}
                  >
                    {startingAi ? <Spinner className="size-3.5" /> : null}
                    {msg("aiStart")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-lg"
                    onClick={() => {
                      setConflict(null);
                      void reload();
                    }}
                  >
                    {msg("backToSelect")}
                  </Button>
                </div>
              </div>
              {conflict.error.detail ? (
                <p className="break-all font-mono text-ui-sm text-foreground-subtlest">
                  {conflict.error.detail}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2">
              <span className="text-ui-sm text-foreground-subtle">{msg("targetLabel")}</span>
              <div
                role="radiogroup"
                aria-label={msg("targetLabel")}
                className="flex min-h-0 max-h-64 flex-col gap-1 overflow-y-auto rounded-xl border border-border bg-surface p-2"
              >
                {targets === null ? (
                  <div className="flex items-center gap-2 py-2 text-ui-base text-foreground-subtle">
                    <Spinner />
                    {intl.formatMessage({ id: "common.loading" })}
                  </div>
                ) : null}
                {targets?.map((target) => (
                  <BranchOption
                    key={target.branch}
                    target={target}
                    selected={selectedBranch === target.branch}
                    label={
                      target.isMainCheckout
                        ? msg("mainCheckoutTag")
                        : target.checkedOutPath
                          ? msg("targetCheckedOut")
                          : ""
                    }
                    onSelect={() => setSelectedBranch(target.branch)}
                  />
                ))}
              </div>
              <Button
                type="button"
                size="sm"
                className="w-fit rounded-lg"
                data-testid="worktree-merge-action"
                disabled={!selectedBranch || merging}
                onClick={() => void merge()}
              >
                {merging ? <Spinner className="size-3.5" /> : <GitMerge className="size-3.5" />}
                {msg("mergeAction")}
              </Button>
            </div>
          )}
          {loadError ? (
            <p role="alert" className="break-words text-ui-sm text-destructive">
              {msg("loadFailed")}
              <span className="mt-0.5 block break-all font-mono text-ui-sm text-foreground-subtle">
                {loadError}
              </span>
            </p>
          ) : null}
          {errorBlock}
        </div>
      </DialogContent>
    </Dialog>
  );
}
