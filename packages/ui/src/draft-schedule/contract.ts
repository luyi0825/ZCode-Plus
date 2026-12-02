import type { DraftScheduleButton } from "@/v4/composer/DraftScheduleButton.js";
import type { DraftScheduleFeedbackCapsule } from "@/v4/composer/DraftScheduleFeedbackCapsule.js";

/** 展示输入以实际组件为唯一类型源；调度事实归 AutomationRepo，组件只做创建与投影展示。 */
export type DraftScheduleButtonProps = Parameters<typeof DraftScheduleButton>[0];
export type DraftScheduleFeedbackCapsuleProps = Parameters<typeof DraftScheduleFeedbackCapsule>[0];
export type { ComposerDraftScheduleApi } from "@/v4/composer/composerDraftScheduleContext.js";

/**
 * 应用内时间选择滚动列（pill 触发 + 时/分列、通用数值列），自 AutomationEditView 抽出共享；
 * 供本模块 composer 定时弹层与 settings 模块的自动化编辑页复用，替代亮色原生 datetime 控件。
 */
export { ScrollNumberColumn, TimeOfDayPicker } from "@/draft-schedule/schedulePickers.js";

/**
 * 排期反馈胶囊指针通道（shell 顶层 Provider，会话侧消费）：UI 反馈指针归 shell 会话级 state，
 * 展示过滤在消费方完成；调度事实归 AutomationRepo，胶囊展示一律回源。
 */
export {
  ScheduleFeedbackContext,
  useScheduleFeedback,
} from "@/draft-schedule/scheduleFeedbackContext.js";
export type { ScheduleFeedbackApi } from "@/draft-schedule/scheduleFeedbackContext.js";

/** 离线错过（misfire）补发/丢弃提示：shell/App 挂载，检测与选择权交互自包含。 */
export { MissedScheduleFeedback } from "@/draft-schedule/MissedScheduleFeedback.js";



