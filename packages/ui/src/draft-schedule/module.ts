/** 新建任务草稿「定时执行一次」入口与排期反馈胶囊的展示层归属；不拥有调度状态。 */
export const draftScheduleModule = {
  id: "draft-schedule",
  requires: ["ui", "shared"],
  provides: ["draft-schedule"],
  publicEntrypoints: [
    "contract.ts",
    "../v4/composer/DraftScheduleButton.tsx",
    "../v4/composer/DraftScheduleFeedbackCapsule.tsx",
    "../v4/composer/composerDraftScheduleContext.ts",
    "../v4/composer/draftScheduleTime.ts",
  ],
} as const;
