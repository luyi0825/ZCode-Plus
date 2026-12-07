# acp-composer-model

新任务草稿的「ACP 模型选择」入口（docs/acp-agent-backend.md §15.5）。当草稿选了 ACP 后端时替换 composer 原生模型控制簇，选项 = 「Agent 默认模型」（不携带 modelId）+ 探测到的 agent 模型清单。

不变量：

- 模型清单的唯一来源是 Host 探测（`IZCodeAgentService.listAcpAgentModels` → `acp/probeModels`，经 newSession 读取）；本模块按 `(workspaceKey, backendId)` 缓存成功结果并去重 in-flight，失败不缓存，重试清缓存再探。
- renderer 只选 `modelId` 写草稿 `agentBackendModelId`，永不接触 command/args/env；createSession 时随 `agentBackend` 透传，由 Host 门禁解析受控启动配置。
- 复用 composer `activeConfigPicker === "model"` 互斥槽位；loading / 错误+重试 / 空清单（仅默认项）三态，探测失败不阻断会话创建。
- 切换后端时由 `useDraftConfigControl` 清空 `agentBackendModelId`，避免跨后端串模型。

与其它模块的交集：

- 通过 `@zcode/services` 的 `IZCodeAgentService`（`useZCodeAgentService`）探测模型；通过 `@zcode/shared/test-ids` 共享测试 id。
- 由 `ConversationComposer` 在草稿含 `agentBackendId` 时经 `index.ts` 渲染；选择回调来自 `SessionPane` 的 `handleDraftSelectAgentBackendModel`。
