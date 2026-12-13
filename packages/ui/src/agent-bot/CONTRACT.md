# ui-agent-bot

Agent Bot 界面（docs/agent-bot-design.md §8）：侧栏「Bot 会话」区、主区的 Bot 管理 / Bot 详情 / 群聊
视图、会话上方的 tab 条，以及新建 Bot、Bot 设置、新建群聊三个弹窗。业务事实（Bot、会话、群聊、
邮件、ask、全局设置）的唯一所有者是 Host 侧 agent-bot 域，界面只经 `useServices()` 的四个
agentBot 服务读写。

不变量：

- 快照单路径：所有界面共读 `agentBotStore` 里的一份快照，只由 `refreshAgentBotSnapshot` 写入；
  收到 `state:agent-bot` 广播后重新读取，同一服务实例上的并发读取合并为一次，迟到结果按请求代次丢弃。
  本地不缓存会话内容，也不保存第二份业务状态。
- 界面自持的本地状态只有五项：tab 条的收起集合（「×」只收起，不改动会话）、话题 tab 条的收起集合
  （只影响 tab 条，侧栏仍列出）、每个 BOT 行与群聊的展开状态、侧栏整组的收起状态（存本地存储）、
  当前主区视图（所有者是 Shell 的 `workspaceMainView`）。
- 群聊视图的话题 tab 条与 Bot 会话 tab 条同款；固定是话题上的服务端事实（主聊天记在群记录的
  `homeThreadPinned`，自定义话题记在 `pinned`）。
- 打开 Bot 会话必须先 `openChat`，再用返回的会话发起 `requestTaskNavigation`；界面不直接写激活任务，
  也不自行创建 task。打开即移出收起集合，侧栏不另设收起名单入口（被收起的会话从 Bot 详情页打开）。
- 视图切换只经 Shell 的三个导航出口（管理 / 详情 / 群聊）。详情页或群聊视图发现目标已不存在时回到
  Bot 管理。
- 运行状态没有独立字段，由清单行派生：停用优先；有未结束的来件 ask 即视为运行中；其余为空闲。
- 工作区与项目选项由宿主的项目目录提供，模块不读取项目目录，避免与 project-sidebar 形成循环依赖。
- 新建 Bot 与 Bot 设置共用同一张表单；后端、模型、思考程度同处一个面板，后端决定后两项的候选。
- 三个主区视图只在桌面壳渲染（与任务状态、插件市场同款回落语义），Web 与手机远控不挂「Bot 会话」区；
  Bot 会话是普通顶级任务，仍可从任务列表打开。

与其它模块的交集：

- project-sidebar：在任务列表末尾挂「Bot 会话」区，并提供最后一条消息与导航回调。
- app-shell：`WorkspaceMainView` 增加 `agent-bot-manage`、`agent-bot-detail`、`agent-bot-group`；
  会话视图上方挂 tab 条。
- settings：`SettingsSectionId` 增加 `agentBot`，「Bot」页位于「Agent 能力」组的「子智能体」之后。
