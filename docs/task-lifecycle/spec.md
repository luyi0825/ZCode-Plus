# 任务状态（Task Lifecycle）扩展规格

状态：已实现（v1，2026-11-20；v2 任务列表升级，2026-11-28）。所有者：Renderer
`packages/ui/src/task-lifecycle` 模块。入口：左侧主导航「插件市场」之后的「任务列表」
菜单项（v1 名称「任务状态」，v2 更名；Web 与桌面；手机远控不显示）。

## 1. 产品规则

1. 任务状态是**扩展功能**：为现有任务附加一条业务生命周期状态轴，供人工管理（受理、阻塞、审核、归档）。
   它**不替换、不写回**任何现有状态：`ZCodeTaskMeta.status`、V4 `SessionControl.phase`、
   session 持久化、tasks-index、自动化/闲时状态机均保持原样。
2. 生命周期状态集合（7 态）：

   | key               | 中文   | 语义                                                                        |
   | ----------------- | ------ | --------------------------------------------------------------------------- |
   | `pending_confirm` | 待确认 | 入口态：尚未受理且无执行结果。无记录任务的初始态按运行时证据派生（见 §1.6） |
   | `in_progress`     | 处理中 | 已受理，正在推进                                                            |
   | `blocked`         | 阻塞中 | 无法推进，必须携带阻塞原因                                                  |
   | `in_review`       | 待审核 | 产出已提交，等待审核裁决                                                    |
   | `completed`       | 已完成 | 业务终态                                                                    |
   | `cancelled`       | 已取消 | 业务终态：显式废弃                                                          |
   | `archived`        | 已归档 | 只读封存；可恢复回档案前状态                                                |

3. 迁移表（唯一合法边；其余一律拒绝）：

   | 动作                     | 从                                                  | 到           | 必须携带          |
   | ------------------------ | --------------------------------------------------- | ------------ | ----------------- |
   | `accept` 受理            | pending_confirm                                     | in_progress  | —                 |
   | `block` 标记阻塞         | in_progress                                         | blocked      | 原因分类 + 说明   |
   | `unblock` 解除阻塞       | blocked                                             | in_progress  | —                 |
   | `submit_review` 提交审核 | in_progress                                         | in_review    | —                 |
   | `approve` 审核通过       | in_review                                           | completed    | —                 |
   | `reject` 审核驳回        | in_review                                           | in_progress  | 驳回意见          |
   | `complete` 免审完成      | in_progress                                         | completed    | —                 |
   | `cancel` 取消            | pending_confirm / in_progress / blocked / in_review | cancelled    | 取消原因          |
   | `archive` 归档           | completed / cancelled                               | archived     | 记录 archivedFrom |
   | `restore` 恢复           | archived                                            | archivedFrom | —                 |

4. 不变量：
   - 阻塞原因分类：`waiting_user / waiting_dependency / execution_error / interrupted`，说明非空。
   - 驳回意见、取消原因非空（trim 后）。
   - 归档只从终态进入；归档后只读，唯一出口是 `restore`。
   - 每次迁移做 `expectedFrom` 前置校验：当前状态与动作来源不符时拒绝，不覆盖。
   - 迁移留痕：记录追加 `{action, from, to, at, note?}` 审计条目（保留最近 50 条）。
5. 任务行数据只读消费共享目录 owner（`useProjectDirectory`，project-sidebar 公开入口；
   2026-11-20 晚 CR F5 修订：不得自行实例化 `useProjectTree`，其自带未读信号写入，
   第二实例会形成重复写入路径），排除宿主归档任务，按 `updatedAt` 倒序。扩展不创建、不删除、不改名任务；
   点击标题回到对话打开该任务（**按任务自身的 workspacePath/workspaceIdentity 路由**，
   跨项目筛选时不得按页面当前工作区路由）。
   **项目维度筛选**（2026-11-20 增补）：`current`（当前工作区，默认，保持原行为）/
   `all`（全部项目）/ 指定项目（复合 key `hostId:projectId`，id 仅 Host 内唯一）。
   生命周期记录按任务自身 workspaceKey 隔离读取与迁移；页面按可见任务的 key 集合
   批量水合 store。跨项目展示时行内附项目名。
   **current 匹配规则**（2026-11-20 晚增补，修复 identity 发布后的默认视图回归）：
   先按 workspaceKey（`identity?.trim() || path`）精确相等；不等时仅当**恰好一侧
   携带 identity**（另一侧为存量 path-keyed 历史行）且两侧 host 相同（identity 经
   `remoteHostIdFromWorkspaceIdentity` 推导 hostId，缺省 `local`；任务侧取 `hostId`）、
   原生 `workspacePath` 相等时视为同一工作区。两侧都有 identity 而不等＝不同身份，
   不匹配；两侧都无 identity 时 path 键不编码 host，仅同 host 且同路径才匹配
   （跨 Host 同路径历史行不混入，身份隔离不变）。
   根因：独立 Web 握手发布 server-kind identity 后，当前工作区 key 变为 identity，
   存量任务行 `workspace_identity=null` 仍按 path 键，精确相等把历史任务全部漏掉
   （默认视图空列表）。别名只用于**展示筛选**，生命周期记录仍按任务自身 key 读写，
   不写存储、不改路由。裁决纯函数位于 `domain/workspaceScope.ts`。
   **读模型选型根因**：`windowControllerService` 仅桌面 Host 装配
   （`desktop/src/host` 的 `createWindowHostControllerRuntime`），Web 服务端共享装配
   （`services/node.ts`）没有它，`useGlobalTaskList` 在 Web 恒为空列表
   （2026-11-20 用户反馈"新增任务搜不到"的根因）。`useProjectTree` 在 Web 无 Controller
   时回退 `zcodeTaskService.onDynamicWorkspaceEvent` + `state:projects` 广播刷新，
   桌面有 Controller 时走 delta 失效，两端新增任务都能即时出现。
6. **初始态派生（2026-11-20 增补，回应用户"AI 做完应为待审核"；2026-11-30 修订运行时证据来源）**：
   无人工记录时，按运行时证据派生初始生命周期：`running→in_progress`、`completed→in_review`、
   `error→blocked`（原因视为 `execution_error`）、无结果→`pending_confirm`。
   **运行时证据 = 实时活动优先**：sessions-index 行活动 phase ∈ {prewarming, running} 或
   hasBackgroundWork（复用侧栏运行层同口径 `isTaskListRowActive`）视为 `running`；
   无实时活动时回退 `meta.status` 终态镜像。
   根因（2026-11-30 用户反馈"任务在跑但状态不是处理中"）：`meta.status` 只在终态收敛写入
   （task-facts 仅按 `lastOutcome` 落 completed/error），运行相位按设计不写 tasks-index
   （防残留 running 置顶历史任务）；仅按 `meta.status` 派生会让运行中任务恒显示
   待确认（首轮）或待审核（非首轮），与页面说明"执行中=处理中"矛盾。
   派生只影响展示与**首次人工迁移的 from/审计起点**（store 以 seed 记录承接），
   **不自动写存储**；人工记录一旦存在始终优先，运行时变化不再覆盖人工意图。
   行内仍保留运行时提示文案。该规则避免事件订阅自动写记录带来的第二写入路径与
   覆盖人工意图风险。
7. 持久化：扩展自有 localStorage，key = `zcode.task-lifecycle.v1:<workspaceKey>`，
   `workspaceKey = workspaceIdentity?.trim() || workspacePath`（复用 `buildTaskWorkspaceKey`）。
   读取失败/损坏时回退空记录，不抛错、不影响主功能。sanitize 逐条校验：非法
   status/原因丢弃；audit 条目形状损坏丢弃；blockNote 仅字符串；archived 记录的
   archivedFrom 损坏时整条丢弃（防 restore 静默篡改档案）。跨窗口不同步（v1 非目标）。
8. 菜单与导航：复用 plugin-store 的主视图模式（`WorkspaceMainView` 增加 `task-status`、
   导航历史增加 `task-status` 条目、后退回到对话）。手机远控与「插件市场」一同隐藏并在
   残留时回落 chat。扩展导航插槽 `nav.primary` 位置不变（仍紧随「插件市场」），
   「任务状态」行渲染在插槽之后。
9. **任务列表升级（v2，2026-11-28）**：页面更名为「任务列表」。视图 id `task-status`、
   `task-status-*` testid 与导航历史协议保持不变（仅用户可见文案改名）。在原有
   项目/生命周期筛选之上新增：
   - **时间排序**：排序选择器——更新时间降序（默认，与 v1 行为一致）/更新时间升序/
     创建时间降序/创建时间升序。纯前端排序，不改读模型与刷新触发器。
   - **关注标记**：行内星标开关 + 「仅看关注」筛选（与状态/项目筛选叠加，AND 语义）。
     关注是人工标注事实，**不是生命周期状态**：不写入 `TaskLifecycleRecord`
     （避免给无迁移记录的任务落人工记录、冻结派生态）。所有者与事件顺序：

     ```text
     星标开关(页面) → useTaskWatch(adapters) → taskWatchStore(app，唯一写入者)
        → localStorage 持久化（adapters）
     ```

     持久化 key = `zcode.task-watch.v1:<workspaceKey>`（workspaceKey 同 §1.7），
     value = `{version: 1, watched: { "<taskId>": <watchedAt> }}`；读取损坏回退空、
     写失败静默（同 §1.7 约束）。v1 同样仅本浏览器本窗口可见。
   - **分页**：客户端分页，每页 20 条；页码控件含上一页/下一页与「当前页/总页数 · 总条数」指示；
     筛选（项目/状态/关注）或排序变更后回到第 1 页。任务树整份加载后切片，
     不新增服务端查询；当前页内任务实时更新（updatedAt 变化）会原地重排，可接受。
10. **token 消耗展示（v2，2026-11-28）**：每行展示该任务的累计模型 token 消耗。
    数据经 `IZCodeTaskService.getTaskTokenUsage`（服务实例取自
    `useZCodeTaskService`；服务端按参数携带的 workspacePath/workspaceIdentity 路由
    到任务所属 Host，跨项目任务可用同一实例查询）读取 agent usage 数据库
    （`model_usage` 表按 session 聚合），与摘要面板同一事实源。查询范围限定**当前页
    可见行**（分页天然限流），结果按 `workspaceKey:taskId` 缓存在页面实例；会话内
    不自动刷新（展示查询时刻快照，翻页/切筛选触发新行查询，重进页面重查）。
    查询失败或无数据的任务不显示数值，不阻塞列表渲染。只读展示：不写任务树、
    不写 tasks-index、不新增协议方法。

## 2. 状态所有者与事件顺序

```text
人工动作(页面) → useTaskLifecycle(adapters) → taskLifecycleStore(app，唯一写入者)
   → domain/lifecycleStateMachine 纯校验 → 记录更新 + 审计 → adapters/localStorage 持久化
任务行(只读) → useProjectTree(project-sidebar) → projectService.readTree
   （桌面：Controller delta 触发刷新；Web：workspace 事件 / state:projects 广播）
导航 → handleOpenTaskStatus → taskNavPushTaskStatus + setWorkspaceMainView("task-status")
```

- store 是生命周期记录的唯一所有者；domain 为纯函数（无 IO）；localStorage 只在 adapters。
- 页面（components/ui 层）只经 adapters hook 读写 store，经 contract 取类型。

## 3. 接口

- `contract.ts`：`TaskLifecycleStatus`、`TaskLifecycleAction`、`TaskLifecycleRecord`、
  `TaskLifecycleTransitionInput`、`TaskLifecycleTransitionResult`、状态/动作常量。
- `index.ts`：`TaskStatusPage`（props：workspacePath、workspaceIdentity、
  onOpenTask(task: TaskLifecycleTaskRef)）。
- Shell 接线：`ProjectSidebarProps.onOpenTaskStatus/taskStatusActive`、
  `WorkspaceShellLayoutProps.handleOpenTaskStatus`、`WorkspaceMainView` 联合类型扩展。

## 4. 验收场景

1. 菜单：Web/桌面侧栏「插件市场」下方出现「任务列表」；点击高亮（aria-pressed）并打开页面；
   顶部后退回到对话；前进可回到任务列表页。手机远控不显示该菜单。
2. 主链路：待确认→受理→处理中→标记阻塞（必填原因）→解除→提交审核→通过→已完成→归档→恢复回已完成。
3. 返工：待审核→驳回（必填意见）→处理中。
4. 非法迁移拒绝：待确认直接提交审核、终态受理、归档后除恢复外的动作，均不改变记录。
5. 必填校验：阻塞/驳回/取消原因为空时确认按钮不可用。
6. 持久化：迁移后刷新页面记录仍在；损坏的 localStorage 值回退空记录且页面可用。
7. 回归：插件市场、自动化入口与导航行为不变；`meta.status` 与 session 文件不被扩展写入。
8. 视觉：Zai Light / Zai Dark，zh-CN / en-US（及其余已发布语言不丢键），窄屏可用。
9. **任务列表（v2 增补）**：
   - 排序四种方向可切换，默认更新时间降序；切换后行序随之变化。
   - 行内星标可切换；「仅看关注」只显示已关注任务；刷新后关注标记保留；
     关注不改变该任务的生命周期派生态（无人工记录的任务标星后状态仍按运行时证据派生）。
   - 任务数超过 20 条时出现分页控件；翻页/页码跳转正确；变更筛选或排序后回到第 1 页；
     末页条数不足 20 条时正常截断。
   - 行内展示该任务 token 消耗；无数据任务不显示数值（见 §1.10 数据边界）。

## 5. 验证

- 工程门禁：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。
- E2E：`packages/desktop/test/e2e/ui-shell/navigation/task-status-navigation.test.ts`
  （菜单可见性、打开/高亮、后退回归，双主题双语言）。
- 浏览器验收：Web dev server 实测菜单、迁移、必填校验、持久化与主题。
  2026-11-20 读模型修复后已实测：server 工作区 14 行（含用户新增任务）、行级
  受理→阻塞→解除→提交→驳回→通过→归档→恢复 全链、刷新持久化、筛选计数。

## 6. 非目标（v1）

- 不自动写生命周期记录（初始态派生见 §1.6，迁移人工触发）；不做审核人/权限角色；不做跨窗口/跨设备同步；
- 不新增 side pane 标签类型；不改协议与持久化 schema；不做统计报表。
