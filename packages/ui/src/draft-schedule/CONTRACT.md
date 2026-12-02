# 新建任务草稿定时执行（一次性）与两层定时入口

模块公开现有 `v4/composer` 的入口：定时按钮（DraftScheduleButton，含草稿一次性与会话
定时发送两个组件）、排期反馈胶囊（DraftScheduleFeedbackCapsule，variant 分草稿/会话文案）、
composer 正文通道（composerDraftScheduleContext）与目标时刻纯函数（draftScheduleTime）。
另经 `contract.ts` 公开三组共享件：

- `schedulePickers`（TimeOfDayPicker / ScrollNumberColumn）：应用内时间滚动列，自
  AutomationEditView 抽出共享，settings 模块经 contract 复用；替代亮色原生 datetime 控件。
- `scheduleTargetPicker`（ScheduleTargetPicker / OptionalEndDatePicker）：定时弹层的
  日期/时刻 pill 组合，仅模块内消费。
- `scheduleFeedbackContext`（ScheduleFeedbackContext / useScheduleFeedback）：shell 顶层
  提供的胶囊指针通道（surface = "draft" 或会话 id），会话侧消费，避免逐层穿 props。

调度事实唯一所有者是 `AutomationRepo`（tasks-index.sqlite）：按钮只经
`agentService.createAutomation` 创建一次性任务；胶囊只持有创建响应首帧投影，展示内容以
`listAutomations` 回源为准，终态后停止轮询。shell 持有胶囊指针（会话级 UI state，不持久化），
新排期覆盖旧胶囊时按 automationId 重挂载。

`contract.ts` 从实际组件推导输入类型，避免另一份手写 props 漂移。依赖 `ui` 的既有组件/hooks
与 `shared` 的自动化类型；不访问 Repo、Runtime 或持久化，不改变桌面 continuous / 手机 replayable 链路。

行为依据：[新建任务定时执行规格](../../../../docs/ui/draft-composer-scheduled-task.md)、
[会话定时发送与自动化分层](../../../../docs/ui/session-scheduled-send.md)。
