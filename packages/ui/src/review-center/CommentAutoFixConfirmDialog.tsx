// PR 评论自动修复的按批确认弹层（docs/git/code-review-menu-design.md §8.7 功能二）。
// 修复停在「待确认」；人在这里按批确认 → 应用提交、推送、回复并 resolve，或整批退回重修。
import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import type { CommentAutoBatch } from "./useCommentAutoFix.js";

interface CommentAutoFixConfirmDialogProps {
  batch: CommentAutoBatch;
  /** MR 编号，用于默认提交信息。 */
  number: number;
  pending: boolean;
  /** 条目已推送时为 true：确认只重试回复，不再提交推送。 */
  pushed: boolean;
  onConfirm: (message: string) => void;
  onReopen: (note: string) => void;
  onClose: () => void;
}

export function CommentAutoFixConfirmDialog({
  batch,
  number,
  pending,
  pushed,
  onConfirm,
  onReopen,
  onClose,
}: CommentAutoFixConfirmDialogProps) {
  const [message, setMessage] = useState(
    `fix: 根据 PR 评审意见修复 ${batch.fixes.length} 条评论 (#${number})`,
  );
  const [note, setNote] = useState("");
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-xl gap-0 overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="gap-1 px-6 pt-5">
          <DialogTitle className="text-lg font-medium text-foreground">
            确认本批自动修复（{batch.fixes.length} 条评论）
          </DialogTitle>
          <DialogDescription className="text-ui-sm text-foreground-subtle">
            {pushed
              ? "代码已推送到 PR 分支，这次只重试回复并标记已解决。"
              : "确认后会提交并推送到 PR 源分支，再回复每条评论并标记已解决。"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 px-6 py-4">
          <ol className="flex flex-col gap-2">
            {batch.fixes.map((fix, index) => (
              <li key={fix.discussionId} className="rounded-xl border border-border/60 p-3">
                <div className="mb-1 text-ui-xs text-foreground-subtle">
                  评论 {index + 1} 的改法
                </div>
                <div className="whitespace-pre-wrap text-ui-base text-foreground">
                  {fix.fixPlan}
                </div>
              </li>
            ))}
          </ol>
          {pushed ? null : (
            <label className="flex flex-col gap-1 text-ui-xs text-foreground-subtle">
              提交信息
              <Input
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                aria-label="提交信息"
              />
            </label>
          )}
          <label className="flex flex-col gap-1 text-ui-xs text-foreground-subtle">
            修改要求（只在退回重修时带给下一轮修复）
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              aria-label="修改要求"
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/50 px-6 py-4">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={() => onReopen(note)}
          >
            退回整批重修
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            disabled={pending || (!pushed && message.trim().length === 0)}
            onClick={() => onConfirm(message)}
          >
            {pushed ? "重试回复" : "确认、提交并推送"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
