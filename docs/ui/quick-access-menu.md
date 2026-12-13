# 常用菜单快捷区（侧栏动态区 + 顶部悬浮快捷区）

## 目标

- 高频功能入口收敛为一处可自定义配置，落位两个显示区：侧栏顶部动态区、主区顶栏中央的悬浮快捷区。
- 同一项菜单同一时刻只出现在其中一个区域（互斥），或隐藏；在「编辑常用菜单」清单里一处管理。
- 侧栏顶部不再固定渲染「审查中心 / 自动化 / 任务状态」三行（2026-12-13 起，取代 docs/ui/workspace-sidebar-navigation.md 的静态导航行）；默认这三项在悬浮快捷区平铺，侧栏动态区默认为空，让侧栏更专注任务处理。

## 候选菜单（v1 固定清单）

| id            | 功能       | 激活动作                  | 激活态来源                       |
| ------------- | ---------- | ------------------------- | -------------------------------- |
| `review`      | 审查中心   | `handleOpenReview`        | `workspaceMainView === "review"` |
| `automations` | 自动化     | `handleOpenAutomations`   | `"automations"`                  |
| `taskStatus`  | 任务状态   | `handleOpenTaskStatus`    | `"task-status"`                  |
| `agentBot`    | Agent Bot  | `handleOpenAgentBotManage`| agent-bot 主视图                 |
| `newTask`     | 新建会话   | `handleCreateTaskInChat`  | 无（瞬时动作）                   |
| `commandCenter` | 命令中心 | `handleOpenCommandCenter` | 无（瞬时动作）                   |
| `terminal`    | 终端开关   | `setIsTerminalOpen` 取反  | `isTerminalOpen`                 |
| `sidePane`    | 侧面板开关 | `handleToggleSidePane`    | `isSidePaneOpen`                 |

- 设置页暂不进候选：Shell 层暂无统一的「打开设置」handler；有 handler 后再补。
- test-id 契约：旧侧栏入口的三个定位器（`review-center-sidebar-open`、`TID_AUTOMATIONS_OPEN`、`task-status-sidebar-open`）跟随菜单项的当前渲染位置——侧栏动态区行与悬浮快捷区图标使用同一 test-id，既有 E2E 定位器不变。

## 状态设计（唯一所有者）

- `packages/ui/src/store/quickAccessStore.ts`：
  - `entries: { id; zone: "sidebar" | "float" | "hidden" }[]`，数组顺序即各 zone 内的显示顺序。
  - 默认：`review` / `automations` / `taskStatus` → `float`；其余 → `hidden`；`sidebar` 为空。
  - 动作：`setZone(id, zone)`（移入目标 zone 末尾，原 zone 自动移除）、`moveWithinZone(id, "up" | "down")`、`reset()`。
  - 持久化：renderer-local `localStorage`，key `zcode-quick-access-preferences:v1`；写入走 `writeSafeLocalStorage`，加载时逐项校验（未知 id / 非法 zone 丢弃），整体非法时回退默认。模式沿用 `browserRecentVisitsStore`。
- 组件只读 store，动作映射由 Shell 注入；不在组件层复制或派生第二份归属状态。

## 交互规则

- 侧栏动态区：只渲染 sidebar 项（沿用现有 ghost 行样式与 active 标记），**不设「固定菜单」行**，编辑入口只在悬浮面板里（2026-12-13 用户裁定）。
  - 仅在有 sidebar 项时整组出现；空区（含组头）完全不占位。
  - 组头 = 细线—小箭头—细线（无文字），点击收起/展开（高度滑动过渡），收起状态持久化 `zcode-quick-access-sidebar-collapsed:v1`。
- 编辑清单 v5（2026-12-14，交互原型定稿）：**已选/添加两区分工**，替代旧的三选一行。
  - 已选区：侧栏、悬浮两个列表摊开所有已放置项；行 = 图标 + 名称 + 「侧栏/悬浮」互换开关（点另一侧直接移动）+ ↑↓ 组内排序 + ✕ 移除（移回候选）。排序与互移只作用于真实存在的数据行，不再有静默失败的「幽灵行」。
  - 添加区：按菜单分组（应用功能 + 设置页三组）默认收起，组头带「已加 m」摘要；展开后每行只有 +悬浮 / +侧栏 两个动作（追加到对应列表末尾），已加项显示「已加 → 位置」。
  - 设置分区深链不变：`setPendingSettingsSection(分区)` + `openSettingsTab()`。
- 候选清单 v3（2026-12-14）：应用功能 8 项（review/automations/taskStatus/agentBot/newTask/commandCenter/terminal/sidePane）+ **设置页全部分区**（跟随 `settingsPageConfig.SETTINGS_SECTIONS` 生成，id 规则 `settings:<分区id>`，文案/图标复用设置页定义）。设置分区深链 = `setPendingSettingsSection(分区)` + `openSettingsTab()`（与「使用统计」等既有入口同一机制）；分区可用性由设置页自身回退，Shell 无激活标记。设置页菜单更新时候选自动跟随，无需改快捷区代码。
- 悬浮菜单布标（2026-12-13 起，取代固定居中的平铺条）：挂在 Shell 根容器（`DesktopTopOverlay` 同级），可在**整个窗口范围内**拖动（pointer 拖拽，位移超过 4px 判定为拖拽，否则视为点击），点击在原地展开面板；位置持久化到 renderer-local `zcode-quick-access-position:v1`；点击面板外部收起。
- 布标不会被容器 overflow 裁掉：挂根容器避开主列 `overflow-hidden`，并在容器尺寸变化（开侧面板、改窗口大小）时用 `ResizeObserver` 把位置自动收回可视区。
- 布标收起态：28px 圆角方块、四格菜单图标（语义化入口）；悬停时图标切换为拖拽把手并高亮。展开面板：float 项图标 + 小字标签（4 列网格，激活项带选中标记）+「编辑常用菜单…」行；点击菜单项执行动作并收起；不设平铺数量上限与 ⌄ 溢出菜单。
- 互斥由 store 唯一保证：`setZone` 时从原 zone 移除，UI 层不做去重兜底；候选未落盘时首次归属=追加写入（修复幽灵行静默失败）。
- 手机远控窄壳（`simplifyHeaderForNarrowRemote` 同源判定）不渲染两个区域；桌面与 Web 正常渲染。
- Windows/Linux 顶部为标题栏拖拽区，布标容器整体 `[app-region:no-drag]`。

## 验收场景

| Case  | Setup    | Action                  | Assertion                                                |
| ----- | -------- | ----------------------- | -------------------------------------------------------- |
| QA-01 | 默认配置 | 启动应用                | 侧栏无静态三行；悬浮区平铺 3 图标（审查/自动化/任务状态） |
| QA-02 | 默认配置 | 点审查中心图标          | 进入审查中心且图标呈激活态；旧 E2E 定位器可点通          |
| QA-03 | 打开编辑 | 悬浮布标展开 → 「编辑常用菜单」→ 自动化切到「侧栏」 | 侧栏动态区出现自动化行；悬浮面板只剩 2 图标       |
| QA-04 | 打开编辑 | ↑↓ 调整顺序             | 两处显示顺序同步变化                                      |
| QA-05 | 打开编辑 | 某项切「隐藏」          | 该项从两处消失，不占平铺名额                              |
| QA-06 | 修改后   | 重启应用                | 两处成员与顺序、布标位置保持                              |
| QA-07 | 手机远控 | 手机连接进入窄壳        | 两个区域均不渲染                                          |
| QA-08 | 默认状态 | 拖动布标到新位置后收起  | 布标停留在新位置；重启后保持；点击外部收起                |
