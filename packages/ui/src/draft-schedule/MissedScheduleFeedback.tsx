import type { ZCodeAutomation } from "@zcode/shared";
import {
  TID_MISSED_SCHEDULE_DIALOG,
  TID_MISSED_SCHEDULE_DISCARD,
  TID_MISSED_SCHEDULE_RESEND,
} from "@zcode/shared/test-ids";
import { useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import { toast as showToast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatScheduleTargetTime } from "@/v4/composer/draftScheduleTime.js";

/**
 * 离线错过（misfire）补发/丢弃提示（session-scheduled-send.md「离线错过」）：ZCode 未运行
 * 导致一次性会话排期错过触发窗口时，调度器把该轮 run 记 skipped；本组件在 shell 挂载与
 * 窗口 focus 时检测本 scope 内「最新一轮 run 为 skipped」的一次性会话排期（tier=
 * session-delayed），行内弹窗给 补发（runAutomationNow 既有 manual run 通道，不改原计划）
 * / 丢弃（删除该记录，与胶囊「取消」同一 deleteAutomation 通道）选择权，也可稍后处理
 * （本 shell 生命周期内不再提示该条）。不静默丢失、不超时伪造补发。
 */
export function MissedScheduleFeedback({
  workspacePath,
  workspaceIdentity,
  enabled,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  enabled: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const { zcodeAgentService } = useServices();
  const [missed, setMissed] = useState<{ automation: ZCodeAutomation; scheduledAt?: number } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  // 「稍后」只关闭本次提示：本 shell 生命周期内不再提示该条，避免 focus 检测反复打扰。
  const dismissedIdsRef = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled || !zcodeAgentService) return;
    let disposed = false;
    const detect = async () => {
      try {
        const list = await zcodeAgentService.listAutomations({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
        });
        if (disposed) return;
        const candidates = list.filter(
          (item) =>
            item.tier === "session-delayed" &&
            !item.recurring &&
            item.lifecycleStatus === "active" &&
            !dismissedIdsRef.current.has(item.automationId),
        );
        // 每个候选回源 runs，最新一轮 skipped = 错过触发窗口未处理；取最早的一条先提示。
        let earliest: { automation: ZCodeAutomation; scheduledAt?: number } | null = null;
        for (const candidate of candidates) {
          // 回源按记录自身落库 scope（项目覆写可能 ≠ shell scope，与胶囊回源同一规则）。
          const runs = await zcodeAgentService.listAutomationRuns({
            automationId: candidate.automationId,
            workspacePath: candidate.workspacePath,
            ...(candidate.workspaceIdentity ? { workspaceIdentity: candidate.workspaceIdentity } : {}),
          });
          if (disposed || runs.length === 0) continue;
          const latest = runs.reduce((acc, run) =>
            (run.scheduledAt ?? run.createdAt) > (acc.scheduledAt ?? acc.createdAt) ? run : acc,
          );
          if (latest.dispatchStatus !== "skipped") continue;
          const scheduledAt = latest.scheduledAt;
          if (!earliest || (scheduledAt ?? 0) < (earliest.scheduledAt ?? 0)) {
            earliest = { automation: candidate, scheduledAt };
          }
        }
        if (!disposed && earliest) setMissed(earliest);
      } catch {
        // 回源瞬时失败等下一次 focus，不误弹。
      }
    };
    void detect();
    const onFocus = () => void detect();
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, zcodeAgentService, workspacePath, workspaceIdentity]);

  if (!missed) return null;
  const { automation } = missed;
  const scheduledAt = missed.scheduledAt ?? automation.lastRunAt;
  const timeText =
    scheduledAt !== undefined
      ? formatScheduleTargetTime(new Date(scheduledAt), locale)
      : intl.formatMessage({ id: "automations.missedPrompt.timeUnknown" });

  const handleResend = async () => {
    if (!zcodeAgentService || busy) return;
    setBusy(true);
    try {
      await zcodeAgentService.runAutomationNow({
        automationId: automation.automationId,
        // 按记录自身落库 scope 派发（项目覆写可能 ≠ shell scope）。
        workspacePath: automation.workspacePath,
        ...(automation.workspaceIdentity ? { workspaceIdentity: automation.workspaceIdentity } : {}),
      });
      showToast(intl.formatMessage({ id: "automations.missedPrompt.resendToast" }));
      setMissed(null);
    } catch {
      // 失败保留弹窗，记录仍处 skipped，重试入口就是按钮本身。
      showToast(intl.formatMessage({ id: "automations.missedPrompt.resendFailedToast" }));
    } finally {
      setBusy(false);
    }
  };
  const handleDiscard = async () => {
    if (!zcodeAgentService || busy) return;
    setBusy(true);
    try {
      // 与胶囊「取消」同一删除通道；按记录自身落库 scope 删除（项目覆写可能 ≠ shell scope）。
      await zcodeAgentService.deleteAutomation({
        automationId: automation.automationId,
        workspacePath: automation.workspacePath,
        ...(automation.workspaceIdentity ? { workspaceIdentity: automation.workspaceIdentity } : {}),
      });
      showToast(intl.formatMessage({ id: "automations.draftSchedule.feedback.cancelledToast" }));
      setMissed(null);
    } catch {
      showToast(intl.formatMessage({ id: "automations.missedPrompt.resendFailedToast" }));
    } finally {
      setBusy(false);
    }
  };
  const handleLater = () => {
    dismissedIdsRef.current.add(automation.automationId);
    setMissed(null);
  };

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) handleLater();
      }}
    >
      <AlertDialogContent data-testid={TID_MISSED_SCHEDULE_DIALOG}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {intl.formatMessage({ id: "automations.missedPrompt.title" })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {intl.formatMessage(
              { id: "automations.missedPrompt.description" },
              {
                title: automation.title || automation.prompt,
                time: timeText,
              },
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={handleLater}>
            {intl.formatMessage({ id: "automations.missedPrompt.later" })}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            data-testid={TID_MISSED_SCHEDULE_DISCARD}
            onClick={() => void handleDiscard()}
          >
            {intl.formatMessage({ id: "automations.missedPrompt.discard" })}
          </Button>
          <Button
            type="button"
            disabled={busy}
            data-testid={TID_MISSED_SCHEDULE_RESEND}
            onClick={() => void handleResend()}
          >
            {intl.formatMessage({ id: "automations.missedPrompt.resend" })}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
