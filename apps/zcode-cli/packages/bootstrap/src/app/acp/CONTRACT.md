# acp-session-facade

把 `acp-agent-bridge` 接入为 ZCode **完整会话后端**的 facade 层
（docs/acp-agent-backend.md §12，方案 B 的 #5 阶段）。以 `ZCodeApp` 形态替代原生
Core loop：拥有外部 agent 连接、turn 生命周期、messageId 锚点与持久化副作用，
把 `AcpBridgeEvent` 适配成投影可理解的 `SessionEvent`。

不变量：

- **单一投影通道**：SessionEvent 经 `subscribeEvents` sink → 协议层既有
  `onSessionEvent → v4Gateway.ingest` 投影/发布；facade 不另建投影或发布路径。
  `getProjection()` 用 contracts 公开 `EventReducer` 归约自持 events。
- **事件适配是纯函数**（event-adapter.ts）：锚点由 runtime 传入，可脱离进程单测；
  持久化与副作用集中在 session-runtime.ts。
- **显式拒绝矩阵**：ZCodeApp 必填方法要么实现、要么抛 `AcpUnsupportedCommandError`；
  类型系统保证覆盖完整（缺一个编译失败）。不静默 no-op 伪造成功。
- **runtime shim 唯一断言边界**：`AgentRuntime` 是含私有字段的 concrete class，
  shim 只实现协议层实际调用的方法，在 `createAcpRuntimeShim` 做一次
  `as unknown as AgentRuntime`；queue lease 返回 busy 走既有可读拒绝。
- **admission 无旁路**：ACP 无模型选择（`getSessionModelSelection → undefined`），
  `resolveModelUnavailableMessage` 对 undefined selection 自然放行；不注册占位 target。
- **command 受控**：启动配置来自 Host 注册表（renderer 只选 id）；冷恢复从
  `SESSION_ENTRY_ACP_SESSION` 重建同一受控配置，不由 UI 自由填写。
- **loadSession 回放去重**：回放期间丢弃全部事件（transcript 已由 ZCode 持久化）；
  不支持 loadSession 的 agent 仅恢复展示，下一 turn 走 newSession。
- **turn 代次防护**：终态后迟到的 chunk/update 不回填新 turn；busy 输入显式拒绝
  （ACP 不支持排队/steer）。

与其它模块的交集：`create-app.ts` 在 `options.agentBackend.kind==="acp"` 时选择
`createAcpApp`；穿透链 v4 handler → v4-bridge → legacy schema → materialize →
createWorkspaceZCodeApp（§12.1）。权限经注入的 `permissionBroker` 走既有
interaction-broker 权限 UI 往返。上游已删的 `packages/services/src/acp/*` 不复活。

回归测试：`pnpm --filter @zcode/bootstrap exec vitest run tests/acp`
（纯适配单测 + 内存 sessionStore/echo-agent 全链路）。