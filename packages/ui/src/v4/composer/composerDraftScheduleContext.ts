import { createContext, useContext } from "react";

/**
 * 新建任务定时执行的 composer 通道：ConversationComposer 在草稿态 contextHeader 外提供，
 * 顶栏定时按钮经它读取正文并在排期成功后清空编辑器（与提交结算后的清空同一路径）。
 * 见 docs/ui/draft-composer-scheduled-task.md。
 */
export interface ComposerDraftScheduleApi {
  /**
   * 响应式的「正文非空」信号，随输入同步更新。不能读持久化草稿的 text：输入正文
   * 故意不走配置 setState（避免整页刷新），composerDraft.text 在输入期间不变化。
   */
  hasDraftText: boolean;
  /** 编辑器正文实时纯文本（ref 读取，含未持久化的输入）。 */
  getDraftText(): string;
  /** 清空编辑器与持久化草稿正文，不动其他草稿字段。 */
  clearDraftText(): void;
}

export const ComposerDraftScheduleContext =
  createContext<ComposerDraftScheduleApi | null>(null);

export function useComposerDraftSchedule(): ComposerDraftScheduleApi | null {
  return useContext(ComposerDraftScheduleContext);
}
