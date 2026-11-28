# 新建任务草稿定时执行（一次性）

模块公开现有 `v4/composer` 的四个入口：定时按钮（DraftScheduleButton）、排期反馈胶囊
（DraftScheduleFeedbackCapsule）、composer 正文通道（composerDraftScheduleContext）与
目标时刻纯函数（draftScheduleTime）。

调度事实唯一所有者是 `AutomationRepo`（tasks-index.sqlite）：按钮只经
`agentService.createAutomation` 创建一次性任务；胶囊只持有创建响应首帧投影，展示内容以
`listAutomations` 回源为准，终态后停止轮询。shell 持有胶囊指针（会话级 UI state，不持久化），
新排期覆盖旧胶囊时按 automationId 重挂载。

`contract.ts` 从实际组件推导输入类型，避免另一份手写 props 漂移。依赖 `ui` 的既有组件/hooks
与 `shared` 的自动化类型；不访问 Repo、Runtime 或持久化，不改变桌面 continuous / 手机 replayable 链路。

行为依据：[新建任务定时执行规格](../../../../docs/ui/draft-composer-scheduled-task.md)。
