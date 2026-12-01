import type { DraftScheduleButton } from "@/v4/composer/DraftScheduleButton.js";
import type { DraftScheduleFeedbackCapsule } from "@/v4/composer/DraftScheduleFeedbackCapsule.js";

/** 展示输入以实际组件为唯一类型源；调度事实归 AutomationRepo，组件只做创建与投影展示。 */
export type DraftScheduleButtonProps = Parameters<typeof DraftScheduleButton>[0];
export type DraftScheduleFeedbackCapsuleProps = Parameters<typeof DraftScheduleFeedbackCapsule>[0];
export type { ComposerDraftScheduleApi } from "@/v4/composer/composerDraftScheduleContext.js";
