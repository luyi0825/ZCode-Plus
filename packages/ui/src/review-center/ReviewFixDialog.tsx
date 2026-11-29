// 让 AI 修复确认弹窗（docs/git/code-review-menu-design.md §8.4 PLAN-EDIT-01）。
// AI 建议可直接修改，也可保留建议并填写补充要求；确认后按修改后的内容执行。
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";

export interface FixDraftItem {
  /** findingId 或 Git 评论 discussionId。 */
  id: string;
  /** 列表展示：标题 · 位置。 */
  label: string;
  plan: string;
  note: string;
}

interface ReviewFixDialogProps {
  open: boolean;
  /** Git 评论修复（确认后回复 + 平台 resolve）还是 AI 发现项。 */
  source: "finding" | "comment";
  targets: FixDraftItem[];
  pending?: boolean;
  onConfirm: (drafts: FixDraftItem[]) => void;
  onOpenChange: (open: boolean) => void;
}

const textareaClass =
  "min-h-16 w-full resize-y rounded-lg border border-border bg-background p-2 text-ui-base text-foreground outline-none";

export function ReviewFixDialog({
  open,
  source,
  targets,
  pending = false,
  onConfirm,
  onOpenChange,
}: ReviewFixDialogProps) {
  const [drafts, setDrafts] = useState<FixDraftItem[]>(targets);

  useEffect(() => {
    if (open) {
      setDrafts(targets);
    }
  }, [open, targets]);

  const updateDraft = (id: string, patch: Partial<FixDraftItem>) => {
    setDrafts((current) =>
      current.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl gap-0 overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="gap-1 px-6 pt-5">
          <DialogTitle className="text-lg font-medium text-foreground">让 AI 修复</DialogTitle>
          <div className="text-ui-base text-foreground-subtle">
            将修复 {targets.length} 个{source === "comment" ? "评论问题" : "问题"}
            ；建议可直接修改，也可补充要求。
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3 px-6 py-4">
          {drafts.map((draft) => (
            <div key={draft.id} className="rounded-xl border border-border/60 p-3">
              <div className="mb-2 text-ui-base font-medium text-foreground">{draft.label}</div>
              <div className="mb-1 text-ui-xs text-foreground-subtle">修复方案（确认后执行）</div>
              <textarea
                className={textareaClass}
                value={draft.plan}
                onChange={(event) => updateDraft(draft.id, { plan: event.target.value })}
                aria-label={`修复方案 ${draft.label}`}
              />
              <div className="mb-1 mt-2 text-ui-xs text-foreground-subtle">
                我的补充 / 修改要求（可选）
              </div>
              <textarea
                className={textareaClass}
                value={draft.note}
                placeholder="例如：不要改公共接口；补并发场景测试；按团队规范处理错误…"
                onChange={(event) => updateDraft(draft.id, { note: event.target.value })}
                aria-label={`补充修复要求 ${draft.label}`}
              />
            </div>
          ))}
          <div className="rounded-xl border border-border/60 bg-background-secondary p-3 text-ui-xs text-foreground-subtlest">
            修复只落本地工作区，不 push / merge / 建
            MR。无论哪种模式，修复后都会把方案落地到每个问题（可追溯）。
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/50 px-6 py-4">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={() => onConfirm(drafts)}
          >
            确认方案并执行
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
