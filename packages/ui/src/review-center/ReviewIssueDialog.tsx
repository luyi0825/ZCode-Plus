// 问题详情弹窗（docs/git/code-review-menu-design.md §8.3 ISSUE-DLG-01）。
// 按处理路径分形态：CR问题（fix）展示【问题 / 修复建议 / 修复方案】；
// MR评论（pub）只展示【问题 + 可编辑评论】。修复状态徽章固定在标题右上角。
import { useEffect, useState } from "react";
import type { ReviewFinding } from "./contract.js";
import { FINDING_STATE_LABEL, PRIORITY_LABEL } from "./reviewCenterModel.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";

interface ReviewIssueDialogProps {
  finding: ReviewFinding | null;
  onClose: () => void;
  /** 待修复状态下保存修复建议（留痕，进入修复会话）。 */
  onSaveFixPlan: (findingId: string, fixPlan: string) => void;
  /** pub 路径保存 MR 评论内容。 */
  onSaveComment: (findingId: string, commentText: string) => void;
}

const textareaClass =
  "min-h-20 w-full resize-y rounded-lg border border-border bg-background p-2 text-ui-base text-foreground outline-none";

export function ReviewIssueDialog({
  finding,
  onClose,
  onSaveFixPlan,
  onSaveComment,
}: ReviewIssueDialogProps) {
  const [fixPlan, setFixPlan] = useState("");
  const [commentText, setCommentText] = useState("");

  useEffect(() => {
    if (finding) {
      setFixPlan(finding.fixPlan ?? finding.suggestion ?? "");
      setCommentText(finding.commentText ?? "");
    }
  }, [finding]);

  if (!finding) {
    return null;
  }
  const isPub = finding.disposition === "pub";
  const editable = finding.state === "open";
  const location = `${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`;

  return (
    <Dialog open={Boolean(finding)} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-2xl gap-0 overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="gap-1 px-6 pt-5">
          <div className="flex items-center gap-2">
            <DialogTitle className="min-w-0 flex-1 text-lg font-medium text-foreground">
              <span className="mr-2 rounded border border-border px-1 text-ui-xs text-foreground-subtle">
                {PRIORITY_LABEL[finding.priority]}
              </span>
              {finding.title}
            </DialogTitle>
            {/* 修复状态徽章固定在标题右上角（用户裁决）。 */}
            <span className="flex-none rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
              {FINDING_STATE_LABEL[finding.state]}
            </span>
          </div>
          <div className="font-mono text-ui-xs text-foreground-subtlest">
            {finding.repoRoot ? `${finding.repoRoot} · ` : ""}
            {location}
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3 px-6 py-4">
          <div className="rounded-xl border border-border/60 p-3">
            <div className="mb-1 text-ui-xs text-foreground-subtle">问题</div>
            <div className="whitespace-pre-wrap text-ui-base text-foreground">{finding.detail}</div>
          </div>

          {isPub ? (
            <div>
              <div className="mb-1 text-ui-xs text-foreground-subtle">MR评论</div>
              <textarea
                className={textareaClass}
                value={commentText}
                disabled={!editable}
                onChange={(event) => setCommentText(event.target.value)}
                aria-label="MR评论内容"
              />
              <div className="mt-1 text-ui-xs text-foreground-subtlest">
                这条问题要发给别人修；评论内容可直接修改，确认发布后转入 Git
                评论，与本地的修复方案无关。
              </div>
            </div>
          ) : (
            <>
              <div>
                <div className="mb-1 text-ui-xs text-foreground-subtle">修复建议</div>
                <textarea
                  className={textareaClass}
                  value={fixPlan}
                  disabled={!editable}
                  onChange={(event) => setFixPlan(event.target.value)}
                  aria-label="修复建议"
                />
                <div className="mt-1 text-ui-xs text-foreground-subtlest">
                  {editable
                    ? "可修改后保存，进入修复会话时以此为准。"
                    : "已进入修复流程；要修改方案请退回重修。"}
                </div>
              </div>
              <div>
                <div className="mb-1 text-ui-xs text-foreground-subtle">修复方案</div>
                <div className="rounded-lg border border-border/60 bg-background-secondary p-2 text-ui-base text-foreground-subtle">
                  {finding.fixPlan ?? "尚未生成修复方案；勾选后「出方案 / 直接修复」会落地到这里。"}
                </div>
                {finding.fixDiff ? (
                  <pre
                    className={cn(
                      "mt-2 max-h-56 overflow-auto rounded-lg border border-border/60 bg-background-secondary p-2",
                      "font-mono text-ui-xs",
                    )}
                  >
                    {finding.fixDiff}
                  </pre>
                ) : null}
              </div>
            </>
          )}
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
          {editable ? (
            <Button
              type="button"
              size="lg"
              className="h-9 px-4"
              onClick={() => {
                if (isPub) {
                  onSaveComment(finding.findingId, commentText.trim());
                } else {
                  onSaveFixPlan(finding.findingId, fixPlan.trim());
                }
                onClose();
              }}
            >
              {isPub ? "保存评论" : "保存建议"}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
