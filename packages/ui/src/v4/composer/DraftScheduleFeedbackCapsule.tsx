import type { ZCodeAutomation } from "@zcode/shared";
import {
  TID_DRAFT_SCHEDULE_FEEDBACK,
  TID_DRAFT_SCHEDULE_FEEDBACK_DISMISS,
  TID_DRAFT_SCHEDULE_FEEDBACK_VIEW,
} from "@zcode/shared/test-ids";
import { CalendarClock, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatScheduleTargetTime } from "@/v4/composer/draftScheduleTime.js";

/** 非终态回源轮询间隔：本地 sqlite RPC 轻量，30s 足以跟随暂停/执行完成。 */
const REFRESH_INTERVAL_MS = 30_000;

/**
 * 草稿定时执行反馈胶囊（docs/ui/draft-composer-scheduled-task.md）：排期成功后在顶栏
 * 持续展示「将于 {time} 执行」，跟随权威回源展示 paused/completed/failed；「查看」跳转
 * 自动化主视图，「关闭」仅隐藏胶囊。shell 只持有指针与创建响应首帧投影，展示内容以
 * listAutomations 回源为准，不缓存调度状态（调度事实唯一所有者 AutomationRepo）。
 */
export function DraftScheduleFeedbackCapsule({
  automation,
  workspacePath,
  workspaceIdentity,
  onOpenAutomations,
  onDismiss,
}: {
  automation: ZCodeAutomation;
  workspacePath: string;
  workspaceIdentity?: string;
  onOpenAutomations(): void;
  onDismiss(): void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { zcodeAgentService } = useServices();
  const [record, setRecord] = useState<ZCodeAutomation>(automation);

  const automationId = automation.automationId;
  const lifecycleStatus = record.lifecycleStatus;
  // Bug 原因（CR 确认）：草稿绑定项目时 automationService.create 经 prepareProjectExecution
  // 覆写工作区——剥掉 workspaceIdentity、取项目主 root 落库，记录 scope 与 shell 工作区
  // 可能不同（桌面远程 workspace 必然不同）。回源若按 shell scope 查询，scoped miss 会被
  // 误判成「记录已删除」，胶囊排期后立即消失。回源必须按记录自身的权威落库 scope。
  const recordWorkspacePath = automation.workspacePath;
  const recordWorkspaceIdentity = automation.workspaceIdentity;
  // 切换 workspace 与「记录被删除」是两种语义，不能共用一个 scoped miss：前者比较当前
  // shell 与排期时 shell 的 identity key（挂载快照；shell 以 key=automationId 重挂载，
  // 每次排期重新取样），后者靠记录同 scope 回源 miss。不能用 shell key 与记录 key 比较——
  // 项目覆写使两者在创建时就可能合法不等。
  const [originShellWorkspaceKey] = useState(() => workspaceIdentity?.trim() || workspacePath);
  const shellWorkspaceKey = workspaceIdentity?.trim() || workspacePath;

  useEffect(() => {
    if (!zcodeAgentService) return;
    if (shellWorkspaceKey !== originShellWorkspaceKey) {
      // 已切换到其他 workspace：按 spec 隐藏并清指针。
      onDismiss();
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const list = await zcodeAgentService.listAutomations({
          workspacePath: recordWorkspacePath,
          ...(recordWorkspaceIdentity ? { workspaceIdentity: recordWorkspaceIdentity } : {}),
        });
        if (cancelled) return;
        const found = list.find((item) => item.automationId === automationId);
        if (!found) {
          // 记录同 scope 回源 miss = 已删除：清指针，胶囊自动消失。
          onDismiss();
          return;
        }
        setRecord(found);
      } catch {
        // 回源瞬时失败保留首帧投影等下一轮，不误删反馈。
      }
    };
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    // 终态（completed/failed）后停止轮询，避免无意义回源。
    const timer =
      lifecycleStatus === "active" || lifecycleStatus === "paused"
        ? setInterval(() => void refresh(), REFRESH_INTERVAL_MS)
        : null;
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      if (timer) clearInterval(timer);
    };
  }, [
    zcodeAgentService,
    automationId,
    recordWorkspacePath,
    recordWorkspaceIdentity,
    shellWorkspaceKey,
    originShellWorkspaceKey,
    lifecycleStatus,
    onDismiss,
  ]);

  const time = record.nextRunAt ?? automation.nextRunAt;
  let statusMessage: string;
  if (lifecycleStatus === "paused") {
    statusMessage = intl.formatMessage({ id: "automations.draftSchedule.feedback.paused" });
  } else if (lifecycleStatus === "completed") {
    statusMessage = intl.formatMessage({ id: "automations.draftSchedule.feedback.completed" });
  } else if (lifecycleStatus === "failed") {
    statusMessage = intl.formatMessage({ id: "automations.draftSchedule.feedback.failed" });
  } else if (time !== undefined) {
    statusMessage = intl.formatMessage(
      { id: "automations.draftSchedule.feedback.pending" },
      { time: formatScheduleTargetTime(new Date(time), locale) },
    );
  } else {
    // active 但首帧与回源都缺 nextRunAt 的瞬时态：不渲染误导内容，等下一轮回源。
    return null;
  }

  return (
    <div
      data-testid={TID_DRAFT_SCHEDULE_FEEDBACK}
      data-lifecycle={lifecycleStatus}
      className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-border bg-surface pl-2.5 pr-1 text-ui-sm text-foreground-subtle"
    >
      <CalendarClock aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 max-w-48 truncate tabular-nums">{statusMessage}</span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="shrink-0 text-foreground-subtle"
        data-testid={TID_DRAFT_SCHEDULE_FEEDBACK_VIEW}
        // Bug 原因：handleOpenAutomations 首参是 automationId?: string；直接 onClick={fn}
        // 会把 MouseEvent 当作 automationId 传入，内部 .trim() 抛 TypeError，导航静默失败。
        onClick={() => onOpenAutomations()}
      >
        {intl.formatMessage({ id: "automations.draftSchedule.feedback.view" })}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-foreground-subtle"
        aria-label={intl.formatMessage({ id: "automations.draftSchedule.feedback.dismiss" })}
        data-testid={TID_DRAFT_SCHEDULE_FEEDBACK_DISMISS}
        onClick={onDismiss}
      >
        <X className="size-3" />
      </Button>
    </div>
  );
}
