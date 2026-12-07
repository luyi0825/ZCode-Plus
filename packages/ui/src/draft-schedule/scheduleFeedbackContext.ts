import { createContext, useContext } from "react";
import type { ZCodeAutomation } from "@zcode/shared";

/**
 * 排期反馈胶囊指针的 shell 通道（draft-composer-scheduled-task.md / session-scheduled-send.md）：
 * WorkspaceShellLayout 在顶层提供（指针是其会话级 UI state，不持久化、不广播），会话侧
 * SessionPane / ConversationComposer 经 hook 消费——避免沿 V4ChatPane → V4WorkspaceChatArea
 * → SessionPane 逐层穿 props。调度事实仍归 AutomationRepo，胶囊展示以回源为准。
 */
export interface ScheduleFeedbackApi {
  /**
   * 当前胶囊指针 + 首帧投影；surface 标注归属（"draft" 或会话 id）。
   * 展示方各自过滤：草稿头部行只认 surface="draft"，会话 composer 只认 surface 等于自身 id。
   */
  pointer: { automation: ZCodeAutomation; surface: string } | null;
  /** 排期成功登记：草稿入口传 "draft"，会话入口传当前会话 id；新排期覆盖旧指针。 */
  schedule(automation: ZCodeAutomation, surface: string): void;
  /** 仅隐藏胶囊（清指针），不删除任务。 */
  dismiss(): void;
}

export const ScheduleFeedbackContext = createContext<ScheduleFeedbackApi | null>(null);

export function useScheduleFeedback(): ScheduleFeedbackApi | null {
  return useContext(ScheduleFeedbackContext);
}
