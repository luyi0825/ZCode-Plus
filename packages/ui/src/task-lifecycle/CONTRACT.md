# task-lifecycle

任务状态扩展（docs/task-lifecycle/spec.md）：为现有任务附加 7 态业务生命周期轴
（待确认/处理中/阻塞中/待审核/已完成/已取消/已归档），入口在侧栏「插件市场」之后的
「任务状态」菜单。只读消费 Host Controller 任务列表；不写回 `meta.status`、V4 phase、
session 持久化或 tasks-index。

不变量：

- store（app/taskLifecycleStore）是生命周期记录唯一写入者；迁移必须经
  domain/lifecycleStateMachine 的 expectedFrom 校验与必填说明守卫，非法迁移拒绝。
- 无记录任务虚拟视为 pending_confirm；扩展不自动给存量任务写记录。
- 归档只从 completed/cancelled 进入；archived 只读，唯一出口 restore 回 archivedFrom。
- 持久化只在 adapters/localStoragePersistence（key 含 workspaceKey 身份隔离）；
  损坏回退空记录，写入失败静默，不影响主功能。

与其它模块的交集：

- Shell（app-shell）：`WorkspaceMainView` 增加 `task-status`、导航历史条目、
  `handleOpenTaskStatus`；页面渲染复用 `AutomationsMainBreadcrumbFrame`。
- project-sidebar：`ProjectSidebarProps.onOpenTaskStatus/taskStatusActive`，
  行渲染在 nav.primary 插槽之后，手机远控隐藏。
- ui：身份 key 复用 `buildTaskWorkspaceKey`。
- project-sidebar：任务行经公开入口 `useProjectDirectory` 只读消费**共享目录 owner**
  （侧栏同源项目树；Web 无 `windowControllerService` 时有事件源兜底，勿改回
  `useGlobalTaskList`）。不得自行实例化 `useProjectTree`——它自带未读信号写入，
  第二实例形成重复写入路径（CR F5）。
