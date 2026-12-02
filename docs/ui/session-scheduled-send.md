# 会话定时发送与自动化分层（两层语义）

> 状态：两层语义已实现（快捷 chips / 存为自动化 / 会话定时发送 / 胶囊取消 / 转为自动化）；
> 反馈胶囊（草稿独立行 + 会话内横幅 + 内容预览）、应用内滚动列时间控件、执行完成/失败
> 桌面通知、misfire 补发/丢弃提示均已实现。

# 目标

把 composer 定时入口从单一「一次性自动化」升级为两层语义，解决"延迟 5 分钟发条消息"被
迫走完整自动化实体链路、而"长期周期执行"又没有会话内入口的错配：

- **A 会话延迟发送（默认）**：一次性、绑定会话语境。用户大概率还在屏幕前，期望"这条消息
  在会话里发生"，轻、即时、结果直接可见。
- **B 存为自动化（次级入口）**：周期/长期执行，结果聚合在自动化体系，复用现有管理页。

调度底座零新增概念：A 仍落 `AutomationRepo` 一次性 automation，差别全部在 UI 分型与投递
目标。到点执行复用同一 scheduler（`claimDue` / misfire / 退避 / 终态全套可靠性）。

# 产品语义

## 两层定义

| 维度 | A 会话延迟发送 | B 存为自动化 |
| --- | --- | --- |
| 周期 | 仅一次性（`recurring=false` + `maxRuns=1`） | `recurring` + `scheduleRule` / `maxRuns` / `endAt` |
| 投递目标 | 进行中会话 → 绑定该会话（`targetTaskId`）；草稿态 → 新建任务（现链路） | 不绑定会话，到点新建任务（现状不变） |
| 展示 | 胶囊直控 + 列表「会话排期」分组/badge | 自动化管理页（现状不变） |
| 取消 | 点胶囊直接删除，不跳列表 | 列表暂停/删除（现状不变） |

## 入口

- **草稿态**（新建任务页，桌面）：现有时钟按钮升级。弹层默认区为快捷 chips
  （「5 分钟后」「1 小时后」「明早 9:00」+ 自定义时刻兜底），次级入口
  「存为自动化…」展开周期配置（每天/每周/工作日/自定义 + 结束条件）。
- **进行中会话**（桌面）：composer 新增时钟入口（本次扩展点）。排期内容 = 输入框当前
  草稿正文；创建时携带 `targetTaskId = 当前 task`，到点投递回本会话。
- **Web / 手机**：沿用现有约束——无调度器不显示入口；手机可查看桌面排期的记录，不能新增。
- **弹层时间控件**：应用内控件，复用定时任务主视图的 pill 触发 + 滚动列习语（时/分列来自
  `draft-schedule` 模块共享导出，与自动化编辑页同一实现）；一次性时刻 = 日期 pill（年/月/日列）
  + 时间 pill（时/分列）。禁止原生 `datetime-local`/`date`/`time` 输入（系统弹层亮色，脱节）。

## 排期内容完整性

- 排期时携带当前会话/草稿的 `modelSelection` 与 `mode`（`createAutomation` 参数现成，
  现 UI 未传属接线缺口）。到点执行以排期快照为准，不回退 workspace 默认。
- 附件、@mention 等富上下文本期仍不带入（正文纯文本），与现状一致；缺口如实展示在弹层提示中，
  不静默丢弃——但弹层保持精简：说明压缩为一行短语，会话弹层不重复入口语义说明（标题已表达），
  也不复述模型/权限快照细节。

## 到点投递与 busy 红线

- **绑定投递**：`targetTaskId` 链路已存在（`automation-types.ts:84`；repo 持久化
  `automationRepo.ts:408`；scheduler 透传 `scheduler/index.ts:191`）。绑定投递沿用
  automation 工具面隔离（`toolDenylist`，`zcodeTaskService.ts:429`）与
  `setAutomationSessionConfig` 的模型/权限盖章。
- **busy/running 输入必须经 CLI/runtime `CommandInbox` 串行 admission**（AGENTS.md 红线），
  Renderer 不旁路、不新增第二写入路径。派发遇运行中会话的行为对齐绑定首跑的
  transient 退避语义（`host/index.ts` 绑定首跑：先探测运行态再写配置，避免 -32010
  悄悄改掉用户会话权限模式）。admission 拒绝时 CommandInbox 返回显式 rejected ACK
  （`verdict="reject"` + `reasonCode`，`command-inbox.ts:22/468`），run 据此结算 failed
  并触发失败通知；不静默丢弃、不引入超时兜底。
- 创建侧复用既有构造与归属校验路径（`automationService.ts` 的 targetTaskId 门禁），
  不在业务代码手写绑定格式。

## 离线错过（misfire）

- **A 层**：重启/唤醒后，App（每窗口 shell）在挂载与窗口 focus 时检测本 scope 内「最新一轮
  run 为 skipped」的一次性会话排期（tier=session-delayed）→ 弹窗提示「有一条排期消息未能
  发出」（含内容标题与原定时刻），给 **补发 / 丢弃** 选择权，另有「稍后」（本 shell 生命周期
  内不再提示该条，防 focus 反复打扰）：补发走既有 manual run 通道（`runAutomationNow`，
  不改原计划）；丢弃删除该记录（与胶囊「取消」同一 `deleteAutomation` 通道，按记录自身
  落库 scope）。不给选择、静默丢失是本设计明确反对的。
- **B 层**：维持现 misfire skipped 语义不变（长期自动化错过窗口按既有规则终态化）。

## 完成通知

A 层一次性排期执行完成 / 失败 → 桌面系统通知（经 `IPlatformService.showTaskNotification`，
UI 不直调 `window.zcode`）：App 级轮询 hook（复用闲时通知范式，30s 轮询 + 「活跃 → 终态」
边沿触发，首次见到即终态不补发历史；多窗口由 main 按 `status:taskId` 去重）。仅通知
tier=session-delayed 的一次性排期；B 层通知不做（管理页已有 run 历史）。通知点击不做
session 跳转映射（taskId 兜底 automationId）。

## 升级路径

列表中 A 层一次性条目提供「转为自动化」：补选周期规则后写入 `recurring`/`scheduleRule`
并迁移到自动化分组（`automationId` 不变，run 历史连续）。反向不提供。

## 展示分型字段

`ZCodeAutomation` 新增只读来源标识 `tier: "session-delayed" | "automation"`，由
service 层按创建入口写入；旧数据缺省归 `automation`（现状展示不变）。agent 会话内
CronCreate 工具创建的记录归 `automation` tier，展示沿用现状。不做内存推导，防多条
判断路径漂移。

## 排期反馈胶囊（两层各自持久反馈）

排期成功后 toast 之外提供持久胶囊（`DraftScheduleFeedbackCapsule` 复用，`variant`
分型文案）：

- **草稿态**：渲染在 composer 头部行下方独占一行（不与项目/分支/worktree 同排，见
  draft-composer-scheduled-task.md）。pending「将于 {time} 执行」/ completed「已执行」
  （到点新建任务语义）。
- **进行中会话**：渲染在会话 composer 输入框上方（横幅位，与队列/错误横幅同层），pill
  收缩到内容宽度（w-fit，flex 容器包裹），不拉通整行。pending「将于 {time} 发送」/
  completed「已发送」/ failed「发送失败」。此前会话侧只有一条 toast，切走即丢失排期感知，
  是本轮补齐的可见性缺口。
- **内容预览**：胶囊状态文字后带待执行/待发送内容首行预览（回源 `record.prompt`，首帧投影
  兜底；多行取首行，空内容不渲染，超长 CSS 截断），解决「排了什么内容」看不见的问题；
  两种 surface 同款。
- **指针与 surface 归属**：shell 单指针携带 surface 标签（`"draft"` 或会话 id）。草稿头部行
  只渲染 `surface="draft"` 的胶囊；会话 composer 只渲染 `surface` 等于自身会话 id 的胶囊，
  排期入口（草稿/会话）决定 surface。胶囊内的「取消」= 直接删除该一次性记录（非终态展示）；
  「关闭」仅隐藏；「查看」跳自动化主视图。

# 状态所有者

- 调度事实唯一所有者：`AutomationRepo`（tasks-index.sqlite），不变。UI 不缓存调度状态，
  胶囊展示一律回源（沿用 draft-composer-scheduled-task.md 的 scope 回源规则）。
- `tier` 字段所有者：service 层创建事务内写入，UI 只读。
- 反馈胶囊指针：WorkspaceShellLayout 会话级 UI state（不持久化、不广播），指针携带
  surface 标签（`"draft"` 或会话 id）；会话胶囊的展示与隐藏判定在 SessionPane/胶囊组件
  内完成，shell 不按会话过滤。调度事实仍归 `AutomationRepo`，展示一律回源。
- busy 投递的 admission：CLI/runtime `CommandInbox` 唯一所有；Renderer 只保留未提交
  草稿与 pending optimistic overlay。

# 事件顺序

```text
排期（草稿态，tier=A）
  时钟按钮 → 快捷 chips / 自定义 → 确认
  -> UI 校验 目标时刻 > now
  -> createAutomation(recurring=false, maxRuns=1, modelSelection/mode 快照, tier=session-delayed)
  -> 成功：清空正文 + 胶囊「{time} 执行」（草稿到点新建任务，独立一行）+ 列表会话排期分组出现条目
  -> 失败：保留正文与弹层输入，toast

排期（进行中会话，tier=A）
  时钟入口 → 同上，另带 targetTaskId=当前 task
  -> 成功：清空输入 + composer 上方横幅胶囊「{time} 发送」（surface=会话 id）
  -> 到点：scheduler claimDue → CronRun(targetTaskId) → 投递回本会话
     （busy 时 CommandInbox admission 串行；运行中 transient 退避对齐绑定首跑）

存为自动化（tier=B）
  「存为自动化…」→ 周期规则 → createAutomation(recurring+scheduleRule)
  -> 列表自动化分组，到点新建任务（现状不变）

离线错过（tier=A）
  claimDue 判 skipped → App 挂载/focus 检测最新 run=skipped → 弹窗「补发 / 丢弃 / 稍后」
  -> 补发：runAutomationNow（manual run 通道）派发；丢弃：deleteAutomation 删除；稍后：本 shell 不再提示

终态
  绑定投递 run 结束 → 结算 outcome → 系统通知（成功/失败）→ 胶囊「已发送」
```

# 验收场景

1. 草稿态点「5 分钟后」chip：排期成功，胶囊显示目标时刻，列表会话排期分组出现条目。
2. 进行中会话排期（tier=A）：到点消息出现在**本会话**中，不新建任务。
3. 会话 busy 时到点：消息经 CommandInbox admission 排队进入会话，不旁路；admission
   拒绝时收到显式 rejected ACK，run 结算 failed 并通知，不静默丢消息、不超时伪造成功。
4. 排期携带模型选型：到点执行使用排期时的 modelSelection/mode，不回退 workspace 默认。
5. 排期时弹层提示富上下文不带入；正文纯文本为准。
6. 关机错过（>5min 窗口）：重启后提示「有一条排期消息未能发出」，补发后正常执行；丢弃后记录终态。
7. 点胶囊取消：记录删除，列表消失；胶囊关闭 ≠ 删除的既有语义保持。
8. 一键「转为自动化」：补周期规则后 recurring=true，automationId 不变，进自动化分组。
9. 执行完成/失败：桌面系统通知到达；胶囊回源展示终态。
10. Web / 手机：不显示时钟入口（含进行中会话的新入口），回归验证。
11. 旧数据回归：无 tier 字段的既有记录按 automation 分组展示，draft-scheduled-task E2E
    （`packages/desktop/test/e2e/automations/schedule/draft-scheduled-task.test.ts`）保持通过；
    新增进行中会话投递与 busy admission 用例。
12. 会话内排期（桌面）：composer 上方出现持久胶囊「将于 {time} 发送」，切走再切回仍可见；
    非终态胶囊提供取消（删除记录）；执行完成后回源展示「已发送」。草稿页不显示这条胶囊
    （surface 归属会话）。
13. 草稿排期后胶囊独占一行，workspace/分支/worktree 复选框保持头部一行不被 flex-wrap 换行。

# 与现有 spec 的关系

- `draft-composer-scheduled-task.md`：其草稿一次性排期成为 tier=A 的草稿态特例；「排期即
  创建一次性自动化」底层表述不变，入口形态（chips + 次级入口）与展示分型以本 spec 为准。
- `scheduled-tasks-main-view.md`：执行语义（misfire、工具隔离、来源标识）继续沿用，本 spec
  不重复定义。
