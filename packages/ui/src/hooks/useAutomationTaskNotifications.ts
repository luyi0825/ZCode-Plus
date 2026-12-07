import { useEffect, useRef } from "react";
import type { IPlatformService, ZCodeAutomation } from "@zcode/shared";
import type { IntlInstance } from "@/i18n/index.js";
import { logger } from "@/logger.js";

// 会话排期（tier=session-delayed 一次性）执行完成/失败桌面系统通知（session-scheduled-send.md
// 「完成通知」）：权威路径是应用内胶囊回源，系统通知只做桌面可达性补偿；B 层长期自动化不通知
// （管理页已有 run 历史）。复用闲时通知范式（useOffPeakTaskNotifications）：全局挂载（每窗口
// 一份）、轮询 + 边沿触发；main 进程 dispatchTaskNotification 按 (status:taskId) 3s 去重，
// 多窗口重复触发只显示一条。轮询独立于 host sync（renderer 无 sqlite 访问）。

const AUTOMATION_NOTIFICATION_POLL_MS = 30_000;

type AutomationLifecycle = ZCodeAutomation["lifecycleStatus"];

/** 只在「活跃/暂停 → 终态」转换时通知；首次见到即终态（存量）不补发历史。 */
function isNotifiableTransition(
  previous: AutomationLifecycle | undefined,
  current: AutomationLifecycle,
): current is "completed" | "failed" {
  if (previous === undefined || previous === current) return false;
  return current === "completed" || current === "failed";
}

export function useAutomationTaskNotifications(params: {
  /** 本 workspace scope 的排期列表读取（scoped 回源）；无服务（Web 等）传 null。 */
  listAutomations: (() => Promise<ZCodeAutomation[]>) | null | undefined;
  platform: Pick<IPlatformService, "showTaskNotification"> | null | undefined;
  enabled: boolean;
  formatMessage: IntlInstance["formatMessage"];
}): void {
  const { listAutomations, platform, enabled, formatMessage } = params;
  // automationId → 上次见到的生命周期；只在「新 → 终态」边沿触发，避免每轮重发。
  const seenLifecycleRef = useRef(new Map<string, AutomationLifecycle>());

  useEffect(() => {
    if (!enabled || !platform || !listAutomations) return;
    let disposed = false;

    const tick = async () => {
      try {
        const automations = await listAutomations();
        if (disposed) return;
        const seen = seenLifecycleRef.current;
        const alive = new Set<string>();
        for (const automation of automations) {
          // 两层语义分型：仅 A 层一次性排期通知；B 层与旧数据（缺 tier）不通知。
          if (automation.tier !== "session-delayed" || automation.recurring) continue;
          alive.add(automation.automationId);
          const previous = seen.get(automation.automationId);
          seen.set(automation.automationId, automation.lifecycleStatus);
          if (!isNotifiableTransition(previous, automation.lifecycleStatus)) continue;
          const completed = automation.lifecycleStatus === "completed";
          const title = automation.title || automation.prompt;
          try {
            platform.showTaskNotification({
              // 点击回落到 automation 维度（一次性任务执行会新建 session，此处不做跳转映射）。
              taskId: automation.automationId,
              status: completed ? "completed" : "failed",
              title: formatMessage({
                id: completed
                  ? "automations.notify.sessionCompleted.title"
                  : "automations.notify.sessionFailed.title",
              }),
              body: formatMessage(
                {
                  id: completed
                    ? "automations.notify.sessionCompleted.body"
                    : "automations.notify.sessionFailed.body",
                },
                { title },
              ),
            });
          } catch (error) {
            logger.warn("[automation] notification dispatch failed", error);
          }
        }
        // 清理已消失（删除）的任务，防 Map 无限增长。
        for (const id of seen.keys()) {
          if (!alive.has(id)) seen.delete(id);
        }
      } catch (error) {
        logger.warn("[automation] notification poll failed", error);
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), AUTOMATION_NOTIFICATION_POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [enabled, platform, listAutomations, formatMessage]);
}
