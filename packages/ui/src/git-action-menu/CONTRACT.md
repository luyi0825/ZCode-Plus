# git-action-menu

一页以内。只写类型与测试表达不了的三样：模块存在的意图、不变量、与其它模块的交集在哪个 hook 点处理。

## 意图

Git 顶部操作胶囊（提交 / 推送主按钮 + 「Git 中心」下拉）的展示决策、「文件变更」胶囊弹层的「发起代码评审」一级入口（`GitActionReviewEntry`，2026-12-03 自下拉评审组迁入）、提交弹窗的当前会话文件过滤，以及代码评审的对象选择与发起编排（docs/git/code-review-menu-design.md §3.2、§4、§8.1）。

## 不变量

- 主按钮只承载「提交或推送」；菜单里的其余动作不得挤进主按钮路径（display.ts 的决策函数是唯一事实源）。
- 「发起代码评审」的唯一入口在「文件变更」胶囊弹层（`GitActionReviewEntry`），Git 中心下拉不再承载评审项；CR 插件门控（`useCodeReviewPluginGate`）决定显隐，发起中禁用防重复。
- 「评审整个项目…」只在 workspace 精确或深度命中某个**本地**项目 root 时可用；远程 host 项目不参与（评审 v1 只做本地工作区）。
- 评审对象选择器的 CR 配置区候选单源 `useReviewRunOptions`（审查中心发起 / 批量弹窗复用同一份）；配置初值 = 仓库「编辑 CR」默认（无则内置默认），弹窗改动只随本次发起生效、不写回配置。
- 评审发起零变更不空跑（SCOPE-08）：解析出的计划没有任何仓库 diff 时不创建会话。
- 发起编排复用「createSession + firstInput 要么整体接受要么被拒」的语义，不实现「会话建了、消息没发」的回收路径。

## 与其它模块的交集

- 评审范围解析走 `@zcode/services` 的 `IReviewScopeService`（Host 侧 `review-scope` 频道）；本模块不做 git 探测。
- 基准分支候选（spec §4「基准可选」）由宿主调 `IGitService.listBranchTargets` 只读取事实并下传弹窗——与提交 / 推送读取仓库状态同一口径，不属于范围解析；范围解析仍只走 `IReviewScopeService`，弹窗自身不跑 git。
- 会话创建走 v4 `workspaceConnectionRegistry` 的连接租约，与会话体系同一连接口径；不另起通道。
- 「查看工作区变更 / 查看分支差异」只是把 `onOpenGitReview` 交给宿主，Git pane 打开逻辑不进本模块。
