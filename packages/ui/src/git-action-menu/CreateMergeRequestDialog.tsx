// 创建 MR / PR 弹窗（docs/git/create-merge-request.md）。
//
// 源分支 = 当前分支，不让用户选（MR 的对象是分支，宿主已经知道）。目标分支从
// `listBranchTargets` 候选里选，默认仓库默认分支。平台状态（CLI 可用 / 当前分支是否已有 MR）
// 只在弹窗打开时探测——浮层与胶囊渲染都不跑网络。
import { useEffect, useMemo, useState } from "react";
import type { GitBranchTargets, PullRequestSummary } from "@zcode/shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { ConfigRow, selectClass } from "./crRunOptions.js";

export interface CreateMergeRequestParams {
  title: string;
  description?: string;
  baseBranch: string;
  draft: boolean;
  /** 源分支不在远端时先推送再创建（由宿主编排；本模块不做 git 写操作）。 */
  pushFirst: boolean;
}

interface CreateMergeRequestDialogProps {
  open: boolean;
  workspacePath: string;
  /** 分支候选（宿主按需拉取）；null = 未就绪，此时目标分支只能手填当前已知项。 */
  branchTargets: GitBranchTargets | null;
  currentBranch: string | null;
  /** 本地有未提交改动：提示这些改动不会进本次 MR。 */
  hasUncommittedChanges: boolean;
  pending: boolean;
  error: string | null;
  onConfirm: (params: CreateMergeRequestParams) => void;
  onOpenChange: (open: boolean) => void;
}

/** 平台前置检查结果：CLI 不可用 / 当前分支已有 MR 都不该走到创建。 */
type PlatformCheck =
  | { kind: "checking" }
  | { kind: "unavailable"; reason: string }
  | { kind: "exists"; summary: PullRequestSummary }
  | { kind: "ready" };

export function CreateMergeRequestDialog({
  open,
  workspacePath,
  branchTargets,
  currentBranch,
  hasUncommittedChanges,
  pending,
  error,
  onConfirm,
  onOpenChange,
}: CreateMergeRequestDialogProps) {
  const { intl } = useZCodeIntl();
  const { pullRequestService } = useServices();
  const [check, setCheck] = useState<PlatformCheck>({ kind: "checking" });
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [draft, setDraft] = useState(false);

  // 打开时重置输入并探测平台状态（网络 / CLI 调用只在弹窗打开时跑）。
  useEffect(() => {
    if (!open) {
      return;
    }
    setTitle(currentBranch ?? "");
    setDescription("");
    setBaseBranch("");
    setDraft(false);
    setCheck({ kind: "checking" });
    if (!pullRequestService) {
      setCheck({
        kind: "unavailable",
        reason: intl.formatMessage({ id: "git.actionMenu.createMr.noService" }),
      });
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const state = await pullRequestService.getProviderState({ workspacePath });
        if (cancelled) {
          return;
        }
        if (!state.available) {
          setCheck({ kind: "unavailable", reason: state.reason ?? "" });
          return;
        }
        const existing = await pullRequestService.getCurrentPullRequest({ workspacePath });
        if (cancelled) {
          return;
        }
        setCheck(existing ? { kind: "exists", summary: existing } : { kind: "ready" });
      } catch (probeError: unknown) {
        if (cancelled) {
          return;
        }
        logger.warn("[create-mr] 平台状态探测失败", {
          workspacePath,
          error: probeError instanceof Error ? probeError.message : String(probeError),
        });
        setCheck({
          kind: "unavailable",
          reason: probeError instanceof Error ? probeError.message : String(probeError),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentBranch, intl, open, pullRequestService, workspacePath]);

  // 目标分支候选：MR 目标必须在远端存在，所以只列远端分支；默认分支置顶。
  const baseOptions = useMemo(() => {
    if (!branchTargets) {
      return [];
    }
    const options = [...branchTargets.remoteBranches];
    const preferred = branchTargets.defaultBranch;
    if (preferred && !options.includes(preferred)) {
      options.unshift(preferred);
    }
    return options.filter((name) => name !== branchTargets.currentBranch);
  }, [branchTargets]);

  // 候选到达后解析默认目标分支（仓库默认分支优先）；用户已选过不覆盖。
  useEffect(() => {
    if (!open || baseBranch || baseOptions.length === 0) {
      return;
    }
    const preferred = branchTargets?.defaultBranch;
    const [first] = baseOptions;
    const next = preferred && baseOptions.includes(preferred) ? preferred : first;
    if (next) {
      setBaseBranch(next);
    }
  }, [baseBranch, baseOptions, branchTargets, open]);

  // 源分支是否已在远端：不在则创建前先推送（硬前提是远端有源分支，本地提交不是前提）。
  const sourceNeedsPush = useMemo(() => {
    const branch = branchTargets?.currentBranch;
    if (!branch) {
      return false;
    }
    if (branchTargets?.upstreamBranch) {
      return false;
    }
    return !branchTargets?.remoteBranches.some((name) => name.endsWith(`/${branch}`));
  }, [branchTargets]);

  const ready = check.kind === "ready";
  const canSubmit = ready && !pending && title.trim().length > 0 && baseBranch.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md gap-0 overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="gap-2 px-6 py-5 pb-0">
          <DialogTitle className="text-lg font-medium text-foreground">
            {intl.formatMessage({ id: "git.actionMenu.createMr.title" })}
          </DialogTitle>
          <DialogDescription className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "git.actionMenu.createMr.description" })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 py-5">
          {check.kind === "checking" ? (
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "git.actionMenu.createMr.checking" })}
            </p>
          ) : null}
          {check.kind === "unavailable" ? (
            <p className="text-ui-base text-destructive">
              {intl.formatMessage(
                { id: "git.actionMenu.createMr.unavailable" },
                { reason: check.reason },
              )}
            </p>
          ) : null}
          {check.kind === "exists" ? (
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage(
                { id: "git.actionMenu.createMr.exists" },
                { number: check.summary.ref.number, title: check.summary.title },
              )}
            </p>
          ) : null}

          <ConfigRow label={intl.formatMessage({ id: "git.actionMenu.createMr.sourceBranch" })}>
            <span className="text-ui-base text-foreground">{currentBranch ?? "-"}</span>
          </ConfigRow>

          <ConfigRow label={intl.formatMessage({ id: "git.actionMenu.createMr.baseBranch" })}>
            <select
              className={selectClass}
              value={baseBranch}
              disabled={!ready || pending || baseOptions.length === 0}
              onChange={(event) => setBaseBranch(event.target.value)}
              aria-label={intl.formatMessage({ id: "git.actionMenu.createMr.baseBranch" })}
            >
              {baseOptions.length === 0 ? (
                <option value="">
                  {intl.formatMessage({ id: "git.actionMenu.createMr.baseEmpty" })}
                </option>
              ) : null}
              {baseOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </ConfigRow>

          <ConfigRow label={intl.formatMessage({ id: "git.actionMenu.createMr.titleLabel" })}>
            <input
              className="w-full rounded-lg border border-border bg-background p-2 text-ui-base text-foreground outline-none"
              value={title}
              disabled={!ready || pending}
              placeholder={intl.formatMessage({
                id: "git.actionMenu.createMr.titlePlaceholder",
              })}
              onChange={(event) => setTitle(event.target.value)}
              aria-label={intl.formatMessage({ id: "git.actionMenu.createMr.titleLabel" })}
            />
          </ConfigRow>

          <div>
            <textarea
              className="min-h-20 w-full rounded-lg border border-border bg-background p-2 text-ui-base text-foreground outline-none"
              value={description}
              disabled={!ready || pending}
              placeholder={intl.formatMessage({
                id: "git.actionMenu.createMr.descriptionPlaceholder",
              })}
              onChange={(event) => setDescription(event.target.value)}
              aria-label={intl.formatMessage({ id: "git.actionMenu.createMr.descriptionLabel" })}
            />
          </div>

          <label className="flex items-center gap-2 text-ui-base text-foreground">
            <input
              type="checkbox"
              checked={draft}
              disabled={!ready || pending}
              onChange={(event) => setDraft(event.target.checked)}
            />
            {intl.formatMessage({ id: "git.actionMenu.createMr.draft" })}
          </label>

          {sourceNeedsPush ? (
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "git.actionMenu.createMr.needPush" })}
            </p>
          ) : null}
          {hasUncommittedChanges ? (
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "git.actionMenu.createMr.dirtyHint" })}
            </p>
          ) : null}
          {error ? <p className="text-ui-base text-destructive">{error}</p> : null}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/50 px-6 py-4">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 min-w-0 px-4"
            onClick={() => onOpenChange(false)}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 min-w-0 px-4"
            disabled={!canSubmit}
            onClick={() =>
              onConfirm({
                title: title.trim(),
                ...(description.trim() ? { description: description.trim() } : {}),
                baseBranch,
                draft,
                pushFirst: sourceNeedsPush,
              })
            }
          >
            {intl.formatMessage({
              id: sourceNeedsPush
                ? "git.actionMenu.createMr.confirmWithPush"
                : "git.actionMenu.createMr.confirm",
            })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
