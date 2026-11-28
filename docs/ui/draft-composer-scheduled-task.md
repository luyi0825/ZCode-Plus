# 新建任务定时执行（一次性）

# 目标

新建任务草稿态支持「定时执行一次」：用户在输入框写好首条消息后，点 composer 顶栏的时钟按钮选择一个未来时刻，到点由现有桌面调度器自动创建任务并执行这条消息。与自动化定时任务的唯一区别是只执行一次；不引入新的调度概念，不新建持久化。

# 产品语义

- 入口位于新建任务草稿态 composer 顶栏（workspace 选择器 / 分支选择器同排）的时钟按钮；仅在桌面环境的草稿态显示。Web/server 模式没有调度器（scheduler 是 desktop main 的 utilityProcess），不提供该入口。
- 输入框正文为空时按钮禁用；定时执行的内容就是草稿正文的纯文本（`composerDraft.text`）。附件、@mention、代码评论等富上下文不带入定时任务；模型选型与权限模式不保存，执行时走 workspace 默认。
- 排期即创建一条一次性自动化任务（`ZCodeAutomation`）：`recurring=false`、`maxRuns=1`、五段固定日历 cron（`分 时 日 月 *`，本地时区）、不带 `scheduleRule`。到点执行一次后进入终态。
- 目标时刻必须严格晚于当前时刻，UI 在确认前校验；更早的陈旧目标由服务层 `StaleOneShotAutomationScheduleError` 兜底拒绝。
- 离线语义与自动化一致：到点时 ZCode 必须处于运行状态；错过触发窗口（5 分钟宽限）后按既有 misfire 规则终态化，不补跑、不跨重启补执行。
- 排期成功后立即清空 composer 正文（与消息提交结算后的清空同一路径），并以 toast 告知排期结果与查看入口；草稿组织意图（项目绑定）不因排期改变。
- 排期产生的条目出现在侧栏「定时任务」列表（复用一次性卡片展示），用户可在列表中暂停/删除以取消执行；composer 不保留第二个任务列表，不复制调度状态。
- 创建走 `agentService.createAutomation`（host 内 `AutomationService`），不经 `automationManagementStore`：该 store 面向管理页视图 state，其 `workspacePath` 依赖管理页初始化，composer 场景不能依赖它。20 条上限等服务校验以服务层事务为权威，UI 捕获错误码 toast。
- workspace 绑定使用当前草稿上下文：`workspacePath` / `workspaceIdentity` / `projectId`（有项目绑定时），保证到点在当前项目目录创建任务。
- 定时任务上限、misfire、工具隔离（`toolDenylist`）、来源标识（「由定时任务发送」）等执行语义全部沿用 `docs/ui/scheduled-tasks-main-view.md`，本 spec 不重复定义。

# 状态所有者

- 定时任务的调度事实唯一所有者：`AutomationRepo`（tasks-index.sqlite）。UI 只创建与展示，不缓存调度状态。
- composer 正文与其持久化草稿的所有者不变：ConversationComposer 编辑器 + `composerDraftStore`。排期只读取正文与清空，不写其他草稿字段。

# 事件顺序

```text
新建任务草稿（draft 态，桌面）
  UI: 时钟按钮 → 选时刻 → 确认
  -> UI 校验 目标时刻 > now（否则提示，不发请求）
  -> agentService.createAutomation（一次性 params；host: AutomationService.create 写库 + 校验上限/陈旧目标）
  -> 成功：清空 composer 正文（inputApiRef.clear + updateComposerContent({text:""})）+ toast
  -> 失败：保留正文与弹层输入，toast 错误（上限/陈旧目标/服务错误）

到点执行（复用现有链路，无改动）
  desktop scheduler claimDue 认领
  -> HostMessageTypes.CronRun -> host dispatchCronRun
  -> 未绑定会话：createTask(automationId) + sendPrompt(prompt, automationId)
  -> run 结束：一次性任务终态（completed）
```

# 验收场景

1. 草稿正文非空 → 点时钟 → 选未来时刻 → 确认：输入框清空，toast 提示已排期；侧栏「定时任务」出现一次性条目；到点自动新建任务并执行该消息。
2. 草稿正文为空：按钮禁用，无法打开时间选择。
3. 选择已过去的时刻：确认时提示必须选择未来时间，不发起创建。
4. 定时任务已达 20 条上限：toast 展示上限提示，草稿正文保留。
5. 排期后在「定时任务」列表删除该条目：到点不再执行。
6. Web / 手机远控模式：composer 顶栏不显示时钟入口。
