# 新建任务定时执行（一次性）

# 目标

新建任务草稿态支持「定时执行一次」：用户在输入框写好首条消息后，点 composer 顶栏的时钟按钮选择一个未来时刻，到点由现有桌面调度器自动创建任务并执行这条消息。与自动化定时任务的唯一区别是只执行一次；不引入新的调度概念，不新建持久化。

# 产品语义

- 入口位于新建任务草稿态 composer 顶栏（workspace 选择器 / 分支选择器同排）的时钟按钮；仅在桌面环境的草稿态显示。Web/server 模式没有调度器（scheduler 是 desktop main 的 utilityProcess），不提供该入口。
- 弹层时刻选择使用应用内控件（复用定时任务主视图的 pill 触发 + 滚动列习语，见 `scheduled-tasks-main-view.md` 的菜单交互语义）：快捷 chips + 日期 pill（年/月/日滚动列）+ 时间 pill（时/分滚动列）。禁止原生 `datetime-local`/`date`/`time` 输入——其系统弹层为亮色主题，与应用设计体系脱节。
- 输入框正文为空时按钮禁用；定时执行的内容就是草稿正文的纯文本（`composerDraft.text`）。附件、@mention、代码评论等富上下文不带入定时任务；模型选型与权限模式不保存，执行时走 workspace 默认。
- 排期即创建一条一次性自动化任务（`ZCodeAutomation`）：`recurring=false`、`maxRuns=1`、五段固定日历 cron（`分 时 日 月 *`，本地时区）、不带 `scheduleRule`。到点执行一次后进入终态。
- 目标时刻必须严格晚于当前时刻，UI 在确认前校验；更早的陈旧目标由服务层 `StaleOneShotAutomationScheduleError` 兜底拒绝。
- 离线语义与自动化一致：到点时 ZCode 必须处于运行状态；错过触发窗口（5 分钟宽限）后按既有 misfire 规则终态化，不补跑、不跨重启补执行。
- 排期成功后立即清空 composer 正文（与消息提交结算后的清空同一路径），并以 toast 告知排期结果与查看入口；toast 展示的时刻以创建响应的 `nextRunAt`（调度权威）为准，与反馈胶囊一致，不直接回显用户所选时刻（一次性 cron 不含年份，两者可能不一致）。草稿组织意图（项目绑定）不因排期改变。
- 排期成功后顶栏头部行下方显示反馈胶囊（独占一行，h-7 圆角胶囊；不与项目/分支/worktree 同排——胶囊含「取消/查看/关闭」后过宽，挤入同排会把 worktree 复选框按 flex-wrap 换行）：默认展示「将于 {time} 执行」+ 待执行内容首行预览（回源 `prompt`，多行取首行、空则不渲染、超长截断），状态变化后跟随权威回源展示「已暂停，到点不执行」/「已执行」/「执行失败」。非终态胶囊提供「取消」（直接删除该一次性记录，session-scheduled-send.md 验收 7）、「查看」（跳转自动化主视图，复用侧栏入口路由）与「关闭」（仅隐藏胶囊，不删除任务）。解决「toast 转瞬即逝、排期后看不到什么时候执行」的问题。
- 反馈胶囊是会话级 UI 反馈：shell 只持有 automationId 指针与创建响应的首帧投影；展示内容以 `agentService.listAutomations` 回源为准（挂载立即 + 窗口 focus + 非终态每 30 秒），终态后停止轮询。回源按记录自身的落库 scope（创建响应的 `workspacePath`/`workspaceIdentity`）查询：草稿绑定项目时 `prepareProjectExecution` 会剥掉 identity 并以项目主 root 落库，记录 scope 与 shell 工作区可能不同（桌面远程 workspace 必然不同），按 shell scope 查询会把 scope 不匹配误判成删除。
- 「记录被删除」与「切换 workspace」是两种独立判定：前者是记录同 scope 回源 miss，后者比较当前 shell 与排期时 shell 的 identity key 快照（`workspaceIdentity?.trim() || workspacePath`）；两者都自动隐藏并清指针。不能用 shell key 与记录 key 比较判定切换——项目覆写使两者创建时就可能合法不等。新排期覆盖旧胶囊；不跨重启持久化。取消任务本身仍在列表暂停/删除。
- 排期产生的条目出现在侧栏「定时任务」列表（复用一次性卡片展示），用户可在列表中暂停/删除以取消执行；composer 不保留第二个任务列表，不复制调度状态。
- 创建走 `agentService.createAutomation`（host 内 `AutomationService`），不经 `automationManagementStore`：该 store 面向管理页视图 state，其 `workspacePath` 依赖管理页初始化，composer 场景不能依赖它。20 条上限等服务校验以服务层事务为权威，UI 捕获错误码 toast。
- workspace 绑定使用当前草稿上下文：`workspacePath` / `workspaceIdentity` / `projectId`（有项目绑定时），保证到点在当前项目目录创建任务。
- 定时任务上限、misfire、工具隔离（`toolDenylist`）、来源标识（「由定时任务发送」）等执行语义全部沿用 `docs/ui/scheduled-tasks-main-view.md`，本 spec 不重复定义。

# 状态所有者

- 定时任务的调度事实唯一所有者：`AutomationRepo`（tasks-index.sqlite）。UI 只创建与展示，不缓存调度状态。
- composer 正文与其持久化草稿的所有者不变：ConversationComposer 编辑器 + `composerDraftStore`。排期只读取正文与清空，不写其他草稿字段。
- 反馈胶囊指针与首帧投影归 WorkspaceShellLayout 会话级 UI state（不持久化、不广播），指针携带 surface 标签（`"draft"` 或会话 id，见 session-scheduled-send.md）：草稿头部行只渲染 `surface="draft"` 的胶囊，会话 composer 只渲染 `surface` 等于自身会话的胶囊；`nextRunAt` / `lifecycleStatus` 等调度事实仍以 `AutomationRepo` 为唯一权威，胶囊展示以回源读取为准。

# 事件顺序

```text
新建任务草稿（draft 态，桌面）
  UI: 时钟按钮 → 选时刻 → 确认
  -> UI 校验 目标时刻 > now（否则提示，不发请求）
  -> agentService.createAutomation（一次性 params；host: AutomationService.create 写库 + 校验上限/陈旧目标）
  -> 成功：清空 composer 正文（inputApiRef.clear + updateComposerContent({text:""})）+ toast
  -> 失败：保留正文与弹层输入，toast 错误（上限/陈旧目标/服务错误）

排期成功后的反馈胶囊
  createAutomation 返回 ZCodeAutomation（含 nextRunAt / lifecycleStatus）
  -> shell 记录指针（surface="draft"）+ 首帧投影，头部行下方独立一行渲染反馈胶囊（将于 {time} 执行）
  -> 胶囊 挂载/focus/30s：按记录落库 scope listAutomations 回源刷新展示（active 显示时间；paused/completed/failed 显示对应状态）
  -> 记录同 scope 回源 miss（已删除）：清指针，胶囊自动消失
  -> 当前 shell identity key ≠ 排期时快照（切换 workspace）：清指针，胶囊自动消失
  -> 「查看」：handleOpenAutomations；「关闭」：仅清指针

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
7. 排期成功后头部行下方出现反馈胶囊（独占一行，workspace/分支/worktree 复选框保持原头部一行不被换行），含目标时刻且不随 toast 消失；点「查看」进入自动化主视图并可见对应卡片。
8. 回到草稿胶囊仍在；在列表暂停该任务后回到草稿，胶囊跟随展示暂停态（`data-lifecycle=paused`）。
9. 在列表删除该任务后回到草稿，胶囊自动消失。
10. 点「关闭」胶囊消失，但列表任务仍在（关闭 ≠ 删除）。
11. 记录落库 scope 与 shell 工作区不同（草稿绑定项目且项目主 root ≠ shell 目录，或桌面远程 workspace）：排期后胶囊持续存在、不因 scope 不匹配消失；切换到其他 workspace 后胶囊消失。现有 E2E 仅覆盖本地单 root（scope 重合）；scope 不匹配路径需远程/多 root fixture，本轮以代码链路验证，自动化覆盖待补。
