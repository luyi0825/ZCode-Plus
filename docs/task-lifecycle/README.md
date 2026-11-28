# 任务状态模块（task-lifecycle）开发指南

面向后续维护者：这个模块是什么、为什么这样设计、代码在哪、怎么改、怎么验。
产品规则与验收场景的权威规格见 [spec.md](./spec.md)；模块边界见
`packages/ui/src/task-lifecycle/CONTRACT.md`。本文不重复规格全文，只讲"怎么读懂和改动它"。

## 1. 模块做什么

给 ZCode 现有任务**附加一条业务生命周期状态轴**，供人工管理：
待确认 → 处理中 →（阻塞中）→ 待审核 → 已完成 / 已取消 → 已归档。

入口：左侧主导航「插件市场」之后的「任务列表」菜单（v1 名称「任务状态」，v2 更名；
Web 与桌面；手机远控隐藏）。
页面：项目筛选（当前工作区/全部项目/指定项目）+ 状态筛选 + 时间排序（v2）+
关注标记与「仅看关注」（v2）+ 每任务累计 token 消耗（v2）+ 分页（v2）+
任务行徽标 + 迁移操作菜单 + 必填说明对话框。跨项目打开任务按任务自身 workspace 身份路由。

**它不做什么（最重要的边界）**：

- 不写回任何现有状态：`ZCodeTaskMeta.status`、V4 `SessionControl.phase`、session 文件、
  tasks-index、协议 schema 一律不碰。运行时状态（执行中/上轮完成/上轮失败）只作行内提示。
- 不创建/删除/改名任务；不驱动执行；不自动写记录（初始态按运行时证据派生，
  迁移全部人工触发）、不做角色权限、不做跨窗口/跨设备同步。
- 任务行数据**只读**，来自侧栏同源项目树（见 §4 的读模型选型）。

因此关掉或删掉这个模块，主功能不受任何影响——这是"扩展功能"的承诺。

## 2. 代码地图

```
packages/ui/src/task-lifecycle/
├── contract.ts                  # 公开类型：7 态、10 动作、记录/审计/迁移结果、页面 props
├── index.ts                     # 公开入口：TaskStatusPage + 契约类型（Shell 只消费这里）
├── module.ts                    # 受管模块清单（requires: ui, project-sidebar, shared）
├── domain/
│   ├── lifecycleStateMachine.ts # 纯函数状态机：迁移表 + 守卫，唯一裁决处，无 IO
│   └── workspaceScope.ts        # current 筛选匹配：key 精确相等 + 存量 path-keyed 行同 host 别名（spec §5）
├── app/
│   ├── taskLifecycleStore.ts    # Zustand store 工厂：生命周期记录的唯一写入者；IO 经注入端口
│   └── taskWatchStore.ts        # Zustand store 工厂：关注标记的唯一写入者（v2；独立于生命周期记录）
├── adapters/
│   ├── localStoragePersistence.ts # 生命周期持久化端口实现：localStorage，损坏回退、写失败静默
│   ├── localStorageWatchPersistence.ts # 关注标记持久化端口实现（v2，同上约束）
│   ├── useTaskLifecycle.ts        # 生命周期唯一读写 hook：单例 store + 按 keys 批量水合 + transition( workspaceKey, …)
│   ├── useTaskWatch.ts            # 关注标记唯一读写 hook（v2）
│   └── useTaskTokenUsage.ts       # 每任务累计 token 查询 hook（v2）：复用 getTaskTokenUsage，按可见行增量查询
└── components/
    ├── TaskStatusPage.tsx         # 页面：读项目树、筛选、排序、关注、分页、token、行、操作菜单、说明对话框
    └── TaskLifecycleBadge.tsx     # 状态徽标（语义色 + 文本，DESIGN.md 约束）
```

层序 `domain → app → adapters → components(ui)`，由 `architecture-policy.yaml` 的
`task-lifecycle` 条目强制（`pnpm architecture:check --changed` 会查层向与模块依赖）。

Shell 接线点（都是增量，不改原有行为）：

| 文件                                                            | 增量                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `app-shell/types.ts`                                            | `WorkspaceMainView` 联合类型加 `"task-status"`；props 加 `handleOpenTaskStatus` |
| `lib/taskNavigationHistory.ts`                                  | `TaskStatusNavEntry` + `isTaskStatusNavEntry` + `pushTaskStatusNavEntry`        |
| `store/zcodeSessionStore{Types,Navigation}.ts`                  | `taskNavPushTaskStatus`                                                         |
| `app-shell/useWorkspaceTaskNavigation.ts`                       | `handleOpenTaskStatus` + 历史回放分支                                           |
| `App.tsx`                                                       | `handleNavigateToTaskStatusMain` + 后退语义 + 传 prop                           |
| `app-shell/WorkspaceShellLayout.tsx`                            | 两个布局分支渲染页面；header/终端隐藏、远控回落、侧栏 props                     |
| `project-sidebar/{contract,index,ProjectSidebarNavigation}.tsx` | 菜单行（nav.primary 插槽之后）+ 公开 `useProjectDirectory`（共享目录 owner）    |
| `i18n/locales/*.ts`                                             | `taskLifecycle.*` 键，5 个语言包                                                |

## 3. 状态机怎么读

`domain/lifecycleStateMachine.ts` 的 `TRANSITIONS` 表就是全部合法边：

- `resolveLifecycleStatus(record, runtime)`：**人工记录优先**；无记录按运行时证据派生
  （completed→待审核、running→处理中、error→阻塞中、无结果→待确认）。派生不写存储；
  首次人工迁移时页面把派生态作为 seed 传给 store，保证 from/审计正确。
- `getAllowedActions(status)`：页面操作菜单只渲染这些动作。
- `applyLifecycleTransition(current, input, now)`：先 `expectedFrom` 校验（非法 →
  `invalid_transition`），再必填守卫（block 要分类+说明，reject/cancel 要说明 →
  `missing_reason`），通过后产出新记录 + 审计条目（保留最近 50 条）。
- 特殊边：`archive` 记录 `archivedFrom`；`restore` 回到 `archivedFrom`；`unblock`/`cancel`
  清阻塞原因（contract 约定仅 blocked 态携带阻塞字段）。

改状态/动作时**只改这一张表**和 contract 的常量，页面菜单、徽标、i18n 随之派生；
不要在页面里写第二套判断。

## 4. 读模型选型（踩过的坑，勿回退）

页面任务行用 `useProjectDirectory()`（project-sidebar 公开入口，**共享目录 owner**），
排除宿主归档、按 updatedAt 倒序。**不得自行实例化 `useProjectTree`**：它自带未读信号
写入（mark-unread/mark-read），第二实例会形成重复写入路径与 unread CAS 竞态（CR F5）。
项目筛选 `current` 的匹配裁决在 `domain/workspaceScope.ts`：key 精确相等优先，仅一侧
携带 identity 时按同 host + 原生路径别名匹配存量 path-keyed 历史行；两侧皆 path 键时
补同 host 校验（spec §5 current 匹配规则）。`all`/指定项目时跨 workspace 展示
（记录仍按任务自身 key 隔离）。

**为什么不用 `useGlobalTaskList`**：它依赖 `windowControllerService`，而该服务只在桌面
Host 装配（`packages/desktop/src/host` 的 `createWindowHostControllerRuntime`）；Web 服务端
共享装配（`packages/services/src/node.ts`）没有它，Web 上列表恒空。2026-11-20 用户反馈
"新增任务在状态栏目搜不到"，根因即此。目录 owner（内部 `useProjectTree`）在 Web 无 Controller 时回退
`zcodeTaskService.onDynamicWorkspaceEvent` + `state:projects` 广播刷新，桌面走 Controller
delta 失效——两端新增任务都即时可见。刷新触发器与侧栏完全相同，不另造事件源。

## 5. 持久化格式

key：`zcode.task-lifecycle.v1:<workspaceKey>`（workspaceKey 复用 `buildTaskWorkspaceKey`，
远程身份隔离，同路径不同远端不串读）。value：

```json
{
  "version": 1,
  "records": {
    "<taskId>": {
      "status": "blocked",
      "blockReason": "waiting_user",
      "blockNote": "…",
      "archivedFrom": "completed",
      "updatedAt": 1760000000000,
      "audit": [
        {
          "action": "block",
          "from": "in_progress",
          "to": "blocked",
          "at": 1760000000000,
          "note": "…"
        }
      ]
    }
  }
}
```

读取 sanitize：version 不符/损坏 → 空记录；非法 status/原因丢弃；audit 逐条校验形状
（损坏条目丢弃）；blockNote 仅接受字符串；archived 记录的 archivedFrom 损坏时整条丢弃
（否则 restore 静默回落 completed 会篡改档案）。写入失败（配额/隐私模式）静默吞掉——
扩展持久化不得影响主功能。v1 仅本浏览器本窗口可见，不同步。

v2 关注标记独立持久化（key：`zcode.task-watch.v1:<workspaceKey>`）：

```json
{
  "version": 1,
  "watched": { "<taskId>": 1760000000000 }
}
```

value 为 taskId → 标星时间；损坏条目逐条丢弃。关注**不写**生命周期记录：
给无迁移记录的任务落人工记录会冻结其派生态（人工记录优先于运行时证据），
这是关注拆独立 store 的根本原因。

## 6. 怎么改（常见任务）

- **加一个状态**：contract 常量 + 徽标色映射 + i18n 五语言 + `TRANSITIONS` 边 + spec 迁移表。
- **加一个动作**：同上，另加 `NOTE_ACTIONS`（若需必填说明）与对话框分支。
- **换持久化（如同步到服务端）**：只换 adapters 端口实现；app/domain 不动。
- **自动迁移（如运行时事件驱动）**：先改 spec 明确事件→动作映射与幂等键，再在 adapters
  加订阅把事件转成 `transition` 调用；**不要**让页面或第二处直接写 store。
- **UI 调整**：遵守 DESIGN.md（`text-ui-*`、语义色、rounded 层级）；徽标必须色+文本。

## 7. 怎么验

- 门禁：`pnpm typecheck`、`pnpm lint`、`pnpm exec oxfmt --check <改动文件>`、
  `pnpm architecture:check --changed`。
- E2E：`packages/desktop/test/e2e/ui-shell/navigation/task-status-navigation.test.ts`
  （菜单可见/高亮/页面/后退/插件市场回归，双主题双语言；需构建桌面应用后运行）。
- 浏览器验收（Web dev server）：打开「任务列表」→ 新增任务应即时出现 → 走
  受理→阻塞(必填校验)→解除→提交→驳回→通过→归档→恢复 → 刷新后状态保留 → 筛选各态计数正确。
  v2 增补：切换四种时间排序；行星标开关 + 「仅看关注」筛选 + 刷新后关注保留
  （且关注不改变派生态）；任务数 >20 时翻页正确、变更筛选/排序回第 1 页；
  行内 token 数与任务实际消耗一致、无数据任务不显示。
- 状态机单步验证可在浏览器控制台 import Vite 转换后的 domain 模块直接调用
  `applyLifecycleTransition`（纯函数，无副作用）。

## 8. 已知限制（v1 非目标；v2 边界）

无搜索框（项目 + 状态 + 关注筛选）；无审核人角色；跨窗口/设备不同步（生命周期记录
与关注标记同）；不自动写记录（初始态按运行时证据派生，人工记录优先）；
宿主「归档管理」里的任务不在本页重复展示。
v2 token 消耗为查询时刻快照（按当前页可见行增量查询并缓存，会话内不自动刷新，
重进页面重查）；排序/关注/分页均为前端行为，不新增服务端查询。
