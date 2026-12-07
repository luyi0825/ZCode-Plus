// 查看修复方案弹层（docs/git/code-review-menu-design.md §8.4、FIX-03 待确认人工闸门）。
// 修复执行只推进到「待确认」并落地方案 + diff；人查看后确认 → 已修复
// （Git 评论确认时自动回复原线程 + 平台 resolve），不满意退回重修。
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";

export interface ReviewPlanTarget {
  /** findingId 或 discussionId。 */
  id: string;
  source: "finding" | "comment";
  title: string;
  location: string;
  stateLabel: string;
  fixPlan: string;
  fixDiff?: string;
  userNote?: string;
  /** recheck 态才出现确认 / 退回（闸门）。 */
  canConfirm: boolean;
}

interface ReviewPlanDialogProps {
  target: ReviewPlanTarget | null;
  pending?: boolean;
  /** Git 评论确认后由页面编排：回复原线程 + resolve + fixState fixed。 */
  onConfirm: (target: ReviewPlanTarget) => void;
  onReopen: (target: ReviewPlanTarget) => void;
  onClose: () => void;
}

export function ReviewPlanDialog({
  target,
  pending = false,
  onConfirm,
  onReopen,
  onClose,
}: ReviewPlanDialogProps) {
  if (!target) {
    return null;
  }
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-xl gap-0 overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="gap-1 px-6 pt-5">
          <div className="flex items-center gap-2">
            <DialogTitle className="min-w-0 flex-1 text-lg font-medium text-foreground">
              修复方案 · {target.title}
            </DialogTitle>
            <span className="flex-none rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
              {target.stateLabel}
            </span>
          </div>
          <div className="font-mono text-ui-xs text-foreground-subtlest">
            {target.source === "finding" ? "AI 发现项" : "Git 评论"} · {target.location}
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3 px-6 py-4">
          <div className="rounded-xl border border-border/60 p-3">
            <div className="mb-1 text-ui-xs text-foreground-subtle">
              修复方案（已落地到该问题，可追溯）
            </div>
            <div className="whitespace-pre-wrap text-ui-base text-foreground">{target.fixPlan}</div>
          </div>
          {target.userNote ? (
            <div className="rounded-xl border border-border/60 p-3">
              <div className="mb-1 text-ui-xs text-foreground-subtle">
                我的补充 / 修改要求（已随修复会话执行）
              </div>
              <div className="whitespace-pre-wrap text-ui-base text-foreground-subtle">
                {target.userNote}
              </div>
            </div>
          ) : null}
          <div>
            <div className="mb-1 text-ui-xs text-foreground-subtle">
              代码改动（本地工作区，未 push）
            </div>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-background-secondary p-2 font-mono text-ui-xs text-foreground-subtle">
              {target.fixDiff || "（无本地 diff：外部 / 远程对象或修复未产生改动）"}
            </pre>
          </div>
          <div className="rounded-xl border border-border/60 bg-background-secondary p-3 text-ui-xs text-foreground-subtlest">
            {target.canConfirm
              ? target.source === "comment"
                ? "确认后自动回复该评论并 Resolve（平台态翻成已解决）；不满意可退回重修。"
                : "确认后置「已修复」；不满意可退回重修。"
              : "该问题已修复，方案与改动已落地，可追溯。"}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/50 px-6 py-4">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={onClose}
          >
            关闭
          </Button>
          {target.canConfirm ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="h-9 px-4"
                disabled={pending}
                onClick={() => onReopen(target)}
              >
                退回重修
              </Button>
              <Button
                type="button"
                size="lg"
                className="h-9 px-4"
                disabled={pending}
                onClick={() => onConfirm(target)}
              >
                确认修复
              </Button>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
