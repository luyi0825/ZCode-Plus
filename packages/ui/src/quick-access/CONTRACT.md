# quick-access

常用菜单快捷区（docs/ui/quick-access-menu.md）：侧栏顶部动态区 + 主区顶栏悬浮快捷区，同一项菜单同一时刻只落在一个区（互斥）或隐藏，成员与顺序持久化到 renderer-local `zcode-quick-access-preferences:v1`。

不变量：

- 互斥由 `quickAccessStore.setZone` 唯一保证：任一时刻每个候选 id 只属于 sidebar / float / hidden 之一，UI 层不做去重兜底。
- `entries` 数组顺序即各 zone 内显示顺序；持久化加载时逐项校验并补齐新增候选 id，整体非法回退默认。
- 旧侧栏入口 test-id（`review-center-sidebar-open` / `automations-open` / `task-status-sidebar-open`）跟随菜单项当前渲染位置，保证既有 E2E 定位器不变。

与其它模块的交集在哪个 hook 点处理：

- Shell（`WorkspaceShellLayout`）组装 `QuickAccessActions`（路由/开关语义 + 激活态）注入悬浮区与侧栏动态区；本模块只读 store 与 actions，不持有业务路由。
- 侧栏动态区行由 `ProjectSidebarNavigation` 消费 `useQuickAccessStore` 渲染；「固定菜单」行与悬浮区 ⌄ 菜单共用 `QuickAccessEditSheet`。
