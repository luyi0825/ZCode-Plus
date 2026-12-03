# acp-agent-settings

设置页「Agent 能力 → ACP 智能体」分区（docs/acp-agent-backend.md §14）。展示内置 ACP 目录（只读）与用户注册的外部 agent，提供注册/编辑/删除表单与「测试连接」（模型探测）。

不变量：

- 注册数据的唯一所有者是 Host（`~/.zcode/v2/acp-agents.json`，经 `IZCodeAgentService` 的 `listCustomAcpAgents` / `saveCustomAcpAgent` / `deleteCustomAcpAgent`）；本模块不缓存第二份事实，每次变更后重新拉取。
- renderer 只按 id 选择后端，永不接触可执行路径；command/args/env 仅在编辑表单回显，列表与日志不展示 env 值（可能含凭据）。
- 「测试连接」需要工作区 cwd，无 `workspacePath` 时禁用；探测经 `listAcpAgentModels` 走 Host 受控注册表。
- 版本行的 `installed` 仅表示本地命令探针成功；`launchSource="registry"` 表示 Host 已解析出 npx 分发配置。主徽章统一显示版本：本地 `localVersion` 优先，其次 `registryVersion`，都无时按安装状态显示「版本未知」或「未安装」；「最新」徽章仅在本地版本与 registry 版本不一致时显示，同版本不显示「最新」或「升级」，registry 回退也不重复显示。升级按钮只针对本地版本落后或启动配置缺失。

与其它模块的交集：

- 通过 `@zcode/services` 的 `IZCodeAgentService`（`useZCodeAgentService`）读写注册表与探测模型；通过 `@zcode/shared` 的 `ACP_AGENT_CATALOG` 共享内置 id 词表。
- 由 `SettingsPage` 在 `activeSection === "acp"` 时经 `index.ts` 渲染。
