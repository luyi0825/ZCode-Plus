// MR 详情里的 PR 评论自动修复面板（docs/git/code-review-menu-design.md §8.7 功能二）：
// 按 MR 的开关、最近一次检查的结果、未完成批次的进度；按批确认的弹层由这里持有。
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { pullRequestRefKey } from "./contract.js";
import type { GitCommentFix } from "./contract.js";
import type { ReviewObject } from "./reviewCenterModel.js";
import { CommentAutoFixConfirmDialog } from "./CommentAutoFixConfirmDialog.js";
import {
  describeCommentAutoBatch,
  pendingCommentAutoBatches,
  type CommentAutoCheckResult,
  type useCommentAutoFix,
} from "./useCommentAutoFix.js";

interface CommentAutoFixPanelProps {
  obj: Extract<ReviewObject, { kind: "pull-request" }>;
  commentFixes: Record<string, GitCommentFix>;
  /** 有可写的本地工作区才能修复；没有时开关禁用并说明。 */
  canFix: boolean;
  autoFix: ReturnType<typeof useCommentAutoFix>;
  refreshDetail: () => Promise<void>;
  onJumpSession: (sessionId: string) => void;
}

function describeSwitch(input: {
  available: boolean;
  canFix: boolean;
  enabled: boolean;
  roundsCount: number;
  check: CommentAutoCheckResult;
}): string {
  if (!input.available) return "当前 Host 不支持";
  if (!input.canFix) return "需要本地克隆后才能开启";
  if (!input.enabled) return "开启后每 5 分钟检查新评论并自动修复";
  if (input.check.blocked) return `等待中：${input.check.blocked}`;
  if (input.check.error) return `检查失败：${input.check.error}`;
  return `已开启，每 5 分钟检查一次 · 今日已自动修复 ${input.roundsCount} 轮`;
}

export function CommentAutoFixPanel({
  obj,
  commentFixes,
  canFix,
  autoFix,
  refreshDetail,
  onJumpSession,
}: CommentAutoFixPanelProps) {
  const key = pullRequestRefKey(obj.ref, obj.repoIdentity?.hostname);
  const switchState = autoFix.switches.find((entry) => entry.key === key);
  const [check, setCheck] = useState<CommentAutoCheckResult>({});
  const [notice, setNotice] = useState<string | null>(null);
  const batches = pendingCommentAutoBatches(commentFixes);
  const { checkNow } = autoFix;

  // 打开 MR 详情时立即检查一次：有新评论且条件满足就直接派发，不满足则显示原因。
  useEffect(() => {
    if (!switchState?.enabled) {
      setCheck({});
      return;
    }
    let cancelled = false;
    void checkNow(key).then((result) => {
      if (cancelled) return;
      setCheck(result);
      void refreshDetail();
    });
    return () => {
      cancelled = true;
    };
  }, [checkNow, key, refreshDetail, switchState?.enabled]);

  const toggle = useCallback(
    async (enabled: boolean) => {
      if (!obj.workspacePath) return;
      try {
        await autoFix.toggle({
          key,
          enabled,
          number: obj.ref.number,
          workspacePath: obj.workspacePath,
          headBranch: obj.ref.headBranch,
        });
        setNotice(null);
      } catch (thrown) {
        setNotice(thrown instanceof Error ? thrown.message : String(thrown));
      }
    },
    [autoFix, key, obj.ref.headBranch, obj.ref.number, obj.workspacePath],
  );

  const batch = autoFix.confirmTarget;
  const location = {
    ref: obj.ref,
    ...(obj.workspacePath ? { workspacePath: obj.workspacePath } : {}),
  };
  const handleConfirm = async (message: string) => {
    if (!batch) return;
    const result = await autoFix.confirmBatch(location, batch, message);
    setNotice(result.message);
    if (result.ok) autoFix.openConfirm(null);
    await refreshDetail();
  };
  const handleReopen = async (note: string) => {
    if (!batch) return;
    await autoFix.reopenBatch(location, batch, note);
    autoFix.openConfirm(null);
    setNotice("已退回重修，下一轮检查会带着修改要求重新修复");
    await refreshDetail();
  };

  return (
    <div className="flex flex-col gap-1.5 text-ui-xs text-foreground-subtle">
      <div className="flex flex-wrap items-center gap-2">
        <Switch
          size="sm"
          aria-label="自动修复新评论"
          checked={Boolean(switchState?.enabled)}
          disabled={!autoFix.available || !canFix || !obj.workspacePath}
          onCheckedChange={(next) => void toggle(next)}
        />
        <span className="text-foreground">自动修复新评论</span>
        <span className="text-foreground-subtlest">
          {describeSwitch({
            available: autoFix.available,
            canFix,
            enabled: Boolean(switchState?.enabled),
            roundsCount: switchState?.roundsCount ?? 0,
            check,
          })}
        </span>
      </div>
      {notice ? <div className="text-foreground">{notice}</div> : null}
      {batches.map((entry) => {
        const described = describeCommentAutoBatch(entry);
        const fixingSessionId = described.sessionId;
        return (
          <div key={entry.fixSessionId} className="flex flex-wrap items-center gap-2">
            <span>{described.text}</span>
            {fixingSessionId ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onJumpSession(fixingSessionId)}
              >
                跳转修复会话 ↗
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => autoFix.openConfirm(entry)}
              >
                {entry.fixes.some((fix) => fix.pushedSha) ? "重试回复" : "查看并确认"}
              </Button>
            )}
          </div>
        );
      })}
      {batch ? (
        <CommentAutoFixConfirmDialog
          batch={batch}
          number={obj.ref.number}
          pending={autoFix.confirmPending}
          pushed={batch.fixes.some((fix) => fix.pushedSha)}
          onClose={() => autoFix.openConfirm(null)}
          onConfirm={(message) => void handleConfirm(message)}
          onReopen={(note) => void handleReopen(note)}
        />
      ) : null}
    </div>
  );
}
