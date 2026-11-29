// 评审对象选择器（docs/git/code-review-menu-design.md §4.1）。
//
// 「发起代码评审」不直接开跑，先选评审对象：作用域（覆盖哪些仓库）× 变更来源（跟什么比）。
// 「发起代码评审…」与「评审整个项目…」是同一个选择器的两个入口，只是默认作用域不同。
// 范围计数必须在确认前可见（§4.1）：项目作用域右侧显示「N 个仓库 · M 个有变更」，
// 全部无变更时确认禁用（SCOPE-08 零变更不空跑）。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ReviewScope } from "@zcode/shared";
// 服务接口经本模块 contract 层收口（ui 层不直接依赖 services 实现）。
import type { IReviewScopeService } from "./contract.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { LoaderCircle, CheckIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
// 类型源在 contract 层（ReviewTargetDialog 不再自定义作用域类型）。
import type { ReviewTargetScopeKind, ReviewTargetSelection } from "./contract.js";

interface ReviewTargetDialogProps {
  open: boolean;
  /** 打开时的默认作用域；「发起代码评审」落仓库级，「评审整个项目…」落项目级。 */
  initialScopeKind: ReviewTargetScopeKind;
  /** 当前 workspace 路径；repo 作用域的服务端探测入参（§6.3 要点 1）。 */
  workspacePath: string;
  /** 当前 workspace 所属项目；不在任何项目时项目作用域禁用（§4 菜单状态规则）。 */
  project: { hostId: string; projectId: string; name: string } | null;
  /** 旧 Host / 远端 scope 不提供；项目范围探测时 fail-fast。 */
  reviewScopeService: IReviewScopeService | undefined;
  onConfirm: (request: ReviewTargetSelection) => void;
  onOpenChange: (open: boolean) => void;
}

const REVIEW_SOURCE_OPTIONS = [
  { sourceId: "unstaged", labelId: "git.actionMenu.review.source.unstaged" },
  { sourceId: "staged", labelId: "git.actionMenu.review.source.staged" },
  { sourceId: "branch-comparison", labelId: "git.actionMenu.review.source.branch" },
] as const;

interface ScopeOptionRowProps {
  selected: boolean;
  disabled?: boolean;
  label: string;
  /** 右侧补充信息：项目作用域是范围计数文本，探测中是 spinner。 */
  detail?: ReactNode;
  onSelect: () => void;
}

function ScopeOptionRow({ selected, disabled, label, detail, onSelect }: ScopeOptionRowProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-ui-base font-medium transition-colors",
        disabled
          ? "cursor-default text-foreground-subtlest"
          : "cursor-pointer text-foreground hover:bg-menu-hover",
      )}
    >
      <span
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border",
          selected ? "border-primary" : "border-border bg-background",
        )}
      >
        {selected ? <CheckIcon className="size-3 text-primary" /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail ? (
        <span className="shrink-0 text-ui-base font-normal text-foreground-subtle">{detail}</span>
      ) : null}
    </button>
  );
}

export function ReviewTargetDialog({
  open,
  initialScopeKind,
  workspacePath,
  project,
  reviewScopeService,
  onConfirm,
  onOpenChange,
}: ReviewTargetDialogProps) {
  const { intl } = useZCodeIntl();
  const [scopeKind, setScopeKind] = useState<ReviewTargetScopeKind>(initialScopeKind);
  const [sourceId, setSourceId] = useState<ReviewTargetSelection["sourceId"]>("unstaged");
  // 项目作用域的范围计数（§4.1）；只探测归属与 isDirty，不拉 diff 全文。
  const [preview, setPreview] = useState<{ repoCount: number; withChanges: number } | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setScopeKind(initialScopeKind);
    setSourceId("unstaged");
    setPreview(null);
    setPreviewError(null);
  }, [initialScopeKind, open]);

  const loadPreview = useCallback(async () => {
    if (!project || !reviewScopeService) {
      return;
    }
    setPreviewPending(true);
    setPreviewError(null);
    try {
      const result = await reviewScopeService.preview({
        scope: { kind: "project", hostId: project.hostId, projectId: project.projectId },
      });
      setPreview({ repoCount: result.repoCount, withChanges: result.withChanges });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("[ReviewTargetDialog] 项目范围探测失败", {
        projectId: project.projectId,
        error: message,
      });
      setPreviewError(message);
    } finally {
      setPreviewPending(false);
    }
  }, [project, reviewScopeService]);

  useEffect(() => {
    // 打开且默认落项目作用域时立即取范围计数；切到项目作用域时同样需要。
    if (open && scopeKind === "project" && project && preview === null && !previewError) {
      void loadPreview();
    }
  }, [loadPreview, open, preview, previewError, project, scopeKind]);

  const projectDisabled = !project;
  // SCOPE-08：项目内没有任何变更时确认禁用；preview 还没回来时不放行。
  const projectConfirmBlocked = scopeKind === "project" && (preview?.withChanges ?? 0) === 0;
  const sourceOptions = useMemo(
    () =>
      REVIEW_SOURCE_OPTIONS.map((option) => ({
        ...option,
        label: intl.formatMessage({ id: option.labelId }),
      })),
    [intl],
  );

  // 项目作用域右侧的范围计数（§4.1）；探测中显示 spinner，避免嵌套三元。
  const projectScopeDetail: ReactNode = (() => {
    if (scopeKind !== "project") {
      return undefined;
    }
    if (preview) {
      return intl.formatMessage(
        { id: "git.actionMenu.review.dialog.projectCount" },
        { repoCount: preview.repoCount, withChanges: preview.withChanges },
      );
    }
    if (previewPending) {
      return <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />;
    }
    return undefined;
  })();

  const handleConfirm = useCallback(() => {
    let scope: ReviewScope;
    if (scopeKind === "project") {
      if (!project) {
        return;
      }
      scope = { kind: "project", hostId: project.hostId, projectId: project.projectId };
    } else {
      // repo 作用域只传工作区路径；repoRoot 由服务端按该路径探测（§6.3 要点 1），UI 不猜测仓库根。
      scope = { kind: "repo", repoRoot: workspacePath, workspacePath };
    }
    onConfirm({
      scope,
      sourceId,
    });
    onOpenChange(false);
  }, [onConfirm, onOpenChange, project, scopeKind, sourceId, workspacePath]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-0 rounded-2xl p-0 overflow-hidden">
        <DialogHeader className="gap-2 px-6 py-5 pb-0">
          <DialogTitle className="text-lg font-medium text-foreground">
            {intl.formatMessage({ id: "git.actionMenu.review.dialog.title" })}
          </DialogTitle>
          <DialogDescription className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "git.actionMenu.review.dialog.description" })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 px-6 py-5">
          <section>
            <p className="mb-1.5 text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "git.actionMenu.review.dialog.scopeLabel" })}
            </p>
            <div
              role="radiogroup"
              aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.scopeLabel" })}
            >
              <ScopeOptionRow
                selected={scopeKind === "repo"}
                label={intl.formatMessage({ id: "git.actionMenu.review.dialog.scopeRepo" })}
                onSelect={() => setScopeKind("repo")}
              />
              <ScopeOptionRow
                selected={scopeKind === "project"}
                disabled={projectDisabled}
                label={
                  project?.name ||
                  intl.formatMessage({ id: "git.actionMenu.review.dialog.scopeProjectUnavailable" })
                }
                detail={projectScopeDetail}
                onSelect={() => setScopeKind("project")}
              />
            </div>
            {scopeKind === "project" && previewError ? (
              <p className="mt-1 px-2 text-ui-base text-destructive">
                {intl.formatMessage(
                  { id: "git.actionMenu.review.dialog.previewFailed" },
                  { error: previewError },
                )}
              </p>
            ) : null}
          </section>

          <section>
            <p className="mb-1.5 text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "git.actionMenu.review.dialog.sourceLabel" })}
            </p>
            <div
              role="radiogroup"
              aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.sourceLabel" })}
            >
              {sourceOptions.map((option) => (
                <ScopeOptionRow
                  key={option.sourceId}
                  selected={sourceId === option.sourceId}
                  label={option.label}
                  onSelect={() => setSourceId(option.sourceId)}
                />
              ))}
            </div>
            {/* 来源在项目级作用域下收敛为 diff 类（§4.1）：PR 来源只在仓库级可选，本轮不提供。 */}
          </section>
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
            disabled={projectConfirmBlocked || (scopeKind === "project" && previewPending)}
            onClick={handleConfirm}
          >
            {intl.formatMessage({ id: "git.actionMenu.review.dialog.confirm" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
