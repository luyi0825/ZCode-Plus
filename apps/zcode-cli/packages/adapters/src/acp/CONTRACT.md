# acp-agent-bridge

把外部 ACP（Agent Client Protocol）agent 接入为 ZCode 会话后端的**核心桥接层**
（docs/acp-agent-backend.md，方案 B 的 #4 阶段）。spawn/连接外部 agent、把 ACP 协议
归一化成 ACP 保真的 `AcpBridgeEvent` / `AcpPermissionRequest`，并维护
zcodeSessionId ↔ acpSessionId 双向映射。

不变量：

- **不构造 ZCode `SessionEvent`**：`AcpBridgeEvent → SessionEvent` 的适配归 #5 的
  bootstrap facade（紧邻 ProductProjection，它拥有 rows/messageId 锚点上下文）。
  因此本模块 `requires: []`，只依赖 `@agentclientprotocol/sdk` + node 内置，翻译器可脱离
  ZCode 投影单测。
- **翻译器是纯函数**：剥离 `_meta`、content block 摊平成 text、null 收敛为缺省；
  `config_option_update` 无 ZCode 投影，返回 null 忽略。
- **id 映射每实例隔离**：一个 AcpSessionRuntime 一个 `createAcpSessionIdMap()`；
  持久化不在这里（resume 键归 CLI session-store，spec §7）。
- **能力按端口 advertise**：handlers 提供哪些 fs/terminal 端口，initialize 就 advertise
  哪些能力；未提供的端口不出现在 Client 实现里。
- **command 受控**：`AcpAgentConfig.command` 必须由 Host 注册表提供，renderer 只选 id
  （防命令注入，spec §4.1）。凭据由外部 agent 自管，本模块不持久化 token。
- **close 幂等**：stream 级只结束本端输出流；spawn 级同时终止外部 agent 进程。
  非预期断连/进程退出经 `handlers.onError` 上报。

与其它模块的交集：#5 facade 在 `create-app.ts` 依据 `config.agentBackend.kind==="acp"`
选择本模块替代原生 Core loop；权限经 facade 走既有 interaction-broker；事件经 facade
适配后进 ProductProjection。上游已删的 `packages/services/src/acp/*` 不复活。

回归测试：`pnpm --filter @zcode/adapters exec vitest run tests/acp`
（翻译器/id 映射纯函数 + 内存流 wire + spawn echo-agent 全链路）。