# ACP Agent Backend（接入外部 ACP agent 作为完整会话后端）

## 1. 产品规则

- 用户可在主聊天界面把某个会话的「agent 后端」切换为外部 ACP（Agent Client Protocol）agent，
  例如 `claude-code-acp`、`gemini --experimental-acp`、`opencode acp`、`codex-acp`、`pi-acp`。切换粒度为**每会话**：
  同一 workspace 内 ZCode 原生会话与 ACP 会话共存，互不影响。
- ACP 会话是**完整会话后端**，不是「模型供应商」：外部 agent 自带 history、tools、permissions、
  session。ZCode 负责把它的流式输出、工具调用、权限请求、turn 结束翻译进现有会话视图，
  并支持冷恢复（resume）。
- 不配置后端时会话保持 ZCode 原生 runtime（默认行为不变）。
- ACP 会话**不支持**依赖 ZCode 自持 transcript 的命令：fork、editUserQuery、retryTurn、
  compact/microcompact、goal、subagent。这些命令在 ACP 会话上显式拒绝（给出可读原因），
  不静默兜底。
- 凭据/鉴权由外部 agent 自己管理（ACP `authenticate` / `auth_required`）；ZCode 不持久化
  外部 agent 的 token，不在日志/示例/提交中写入凭据。

## 2. 设计决策与理由（refine 初始「独立桥接进程」草案）

初始草案设想独立 `acp-bridge` 进程：对 Host 说 ZCode Protocol V4，对外部 agent 说 ACP。
源码调研后改为 **方案 B：CLI app-server 内的 facade 级 ACP 后端模式**。理由：

- Host 进程池按 **workspace** 键控（`zcodeAgentProcessManager.ts:1157` `processesByWorkspaceKey`），
  没有「后端种类」维度。独立进程方案（A）需要改 resolver + 池 + 生命周期，且要在新进程里
  复制/重导入整套 V4 gateway + ProductProjection + session-store。
- V4 turn 循环是**单体**的（`core/.../turn-loop.ts:67-268`），没有可替换整段 agent loop 的端口；
  `Model.streamText` 端口（`contracts/src/model/model.ts:46-64`）是错误抽象——ACP agent 不能
  消费 ZCode 投影出的 message history + tool 契约。
- **唯一干净接缝是 `record.app` 会话 facade**（V4 handlers 经 `sendInput`/`stop` 驱动，
  `bootstrap/src/app/create-app.ts:1279` 组装 `ZCodeApp`，`input-facade.ts:197` `sendInput`）。
  ACP facade 在此把 `sendInput`→ACP `prompt`、ACP `sessionUpdate`→ProductProjection 已懂的
  `SessionEvent`、ACP `requestPermission`→现有 interaction-broker。上游 CommandInbox、
  ProductProjection、TopicFrame subscribe、cold-resume、sessions-index、Host 传输**全部复用**。

> 该决策交付的用户功能与草案一致（完整会话后端、主界面可选、流式/权限/恢复），仅进程拓扑不同。
> 若需改回独立进程方案，须先解决 Host 池的后端维度与 V4 栈复用问题。

## 3. 状态所有者与依赖方向

```
Host(services) ──spawn──> CLI app-server ──record.app facade──┬─> Native Core turn loop（默认）
   │  per-workspace pool        │  V4 gateway/projection/store  └─> AcpSessionRuntime（新增，每会话）
   │  transport/lease           │                                      │ owns: 外部 agent 进程 + ClientSideConnection
   └── 不持有 ACP 业务状态        └── 会话注册表/rows/持久化仍归 CLI            │       zcodeSessionId ↔ acpSessionId 映射
                                                                          └─spawn─> 外部 ACP agent（ACP over stdio）
```

- **AcpSessionRuntime**（新增，每会话一个）是 ACP 连接与 id 映射的唯一所有者。它不另建会话注册表、
  不另存 transcript；rows/持久化仍由 CLI session-store 负责（ACP 会话照样落 ZCode transcript 供 UI hydration）。
- Host 不保存 ACP 业务状态（沿用「relay/Main 只做鉴权/转发」边界）。
- 依赖方向：`bootstrap`(app/adapters 层) → 新增 `acp-agent-bridge`(adapters 层) → `@agentclientprotocol/sdk`。
  翻译器（ACP notification → SessionEvent）为纯函数，置于 domain 侧便于单测。

## 4. 接口与 schema

### 4.1 后端选择（additive，fail-closed）

`packages/shared/src/zcode-protocol-v4/create-session-config.ts` 的
`createSessionRequestedConfigSchema` 增加可选字段：

```ts
agentBackend: z.object({
  kind: z.literal("acp"),
  // 外部 agent 启动命令（Host 校验白名单/绝对路径，renderer 不得任意指定可执行文件）。
  command: z.string().min(1),
  args: z.array(z.string()).max(64).optional(),
  env: z.record(z.string(), z.string()).optional(),
  displayName: z.string().max(120).optional(),
}).optional();
```

- 缺省 = 原生 runtime。旧 CLI 的 `z.object` 会静默丢弃该键（fail-closed），Host 必须先确认
  runtime capability `agentBackendAcp` 才允许下发（与 worktreeCwd/extensionInputSource 同模式）。
- capability 沿用现有**扁平布尔**约定（`zcodeRuntimeCapabilitiesSchema` 里 `worktreeCwd` 等），
  命名为 `agentBackendAcp: z.boolean().optional()`，不用嵌套对象。
- **能力位定义（schema）在 #4 落地；CLI `runtime/capabilities` 真正 advertise `agentBackendAcp:true`
  与 Host 消费/门禁推迟到 #5**（facade 接线后才有意义，避免提前 advertise 导致 Host 下发而 CLI 静默丢弃）。
- `command` 来源受控：由 Host 侧「ACP agent 注册表」（#5）提供候选，renderer 只选 id，
  不直接传任意可执行路径，避免命令注入。

### 4.2 ACP 客户端核心（新增模块 `acp-agent-bridge`）

- `createAcpClient({command,args,env,cwd}, handlers)`：spawn 外部 agent，`ndJsonStream(stdio)`，
  `new ClientSideConnection(toClient, stream)`；`initialize` 协商版本/能力。
- spawn env 优先级：`process.env` < 真实 home 还原 < 注册表 `config.env`。dev 独立 home 隔离运行
  （`ZCODE_DEV_ISOLATED_HOME=1`，见 docs/dev-storage-isolation.md）时 HOME/USERPROFILE 指向隔离目录，
  但外部 agent 的登录态/配置在真实用户 home（如 qodercli 的 `~/.qoder`），故 spawn 前用
  `ZCODE_REAL_HOME` 还原 HOME（Windows 同时还原 USERPROFILE）；该键缺失或为空时不做任何覆盖
  （已安装/非隔离运行保持原继承行为）。还原失败不降级：agent 自身鉴权错误按连接错误上报。
  回归：adapters `tests/acp/connection.test.ts`（home-env-agent 夹具断言子进程 HOME/USERPROFILE）。
- 实现 ACP `Client` 接口：
  - `requestPermission` → 经 interaction-broker 走 ZCode 权限 UI，返回 ACP outcome（含 cancelled）。
  - `sessionUpdate` → 翻译器 → `SessionEvent`（见 §5）。
  - `readTextFile`/`writeTextFile`/`createTerminal`/`terminalOutput`/`waitForTerminalExit`/
    `releaseTerminal`/`killTerminal` → 本地 fs/exec adapter（能力按 initialize 协商advertise）。
- 驱动 `Agent`：`newSession`/`loadSession`/`prompt`/`cancel`/`setSessionMode`（按能力）。

### 4.3 facade 接线（#5）

`create-app.ts` 依据 `config.agentBackend.kind==="acp"` 选择 ACP facade 而非原生 Core loop。
ACP facade 实现 `sendInput`/`stop`/`cancel` 与最小必要 host 视图；对 §1 不支持的命令显式拒绝。

## 5. 事件顺序与翻译映射

### 5.0 翻译边界（核心模块只产出 ACP 保真的归一化事件）

`acp-agent-bridge` 核心（#4）的翻译器是**纯函数**，只把 ACP `SessionNotification` /
`PromptResponse` / `RequestPermissionRequest` 归一化成 **`AcpBridgeEvent`**（ACP 保真、剥离
`_meta`、把 content block 摊平成 text），**不直接构造 ZCode `SessionEvent`**。理由：

- ZCode `SessionEvent` 的工具载荷（`ToolSchedulePayload`/`ToolResultPayload`/`ErrorPayload`）
  嵌套且必填字段多，与 ACP `ToolCall`/`ToolCallUpdate` 非 1:1；在核心里硬凑会引入大量兜底分支。
- 核心模块因此**不依赖 ZCode core contracts**（`requires: []`，只依赖 ACP SDK + node 内置），
  翻译器可脱离 ZCode 投影单测。
- **`AcpBridgeEvent` → ZCode `SessionEvent` 的适配归 facade（#5）**，在 bootstrap 侧紧邻
  ProductProjection 完成（它本就拥有 rows/投影上下文，能正确填工具载荷与 messageId 锚点）。

```
ACP SDK 类型 ──translator(纯, #4)──> AcpBridgeEvent ──facade 适配(#5)──> ZCode SessionEvent ──> ProductProjection
```

### 5.1 端到端事件顺序

```
Host createSession(config.agentBackend=acp)
  → CLI 建 AcpSessionRuntime → spawn 外部 agent → ACP initialize
  → ACP newSession(cwd, mcpServers) → 存 zcodeSessionId↔acpSessionId
  → sendText → facade.sendInput → ACP prompt(sessionId, content)
      外部 agent 流式 sessionUpdate → translator → AcpBridgeEvent → facade → SessionEvent:
        agent_message_chunk  → {kind:"agent_message_chunk"}  → ModelStreaming/AssistantMessage(text)
        agent_thought_chunk  → {kind:"agent_thought_chunk"}  → AssistantMessage(reasoning)
        user_message_chunk   → {kind:"user_message_chunk"}   → （回放/去重用，#5）
        tool_call            → {kind:"tool_call"}            → ToolCallScheduled/ToolCallStarted
        tool_call_update     → {kind:"tool_call_update"}     → ToolCallProgress/Result/Error
        plan                 → {kind:"plan"}                 → 现有 plan/todo 投影或忽略（#5 定）
        available_commands_update / current_mode_update / session_info_update / usage_update
                             → 同名归一化事件（#5 按需消费）
      requestPermission(options) → translator → AcpPermissionRequest → facade → interaction-broker
                                 → 用户裁决 → AcpPermissionOutcome → translator → ACP RequestPermissionResponse
      prompt 返回 PromptResponse(stopReason, usage?)
                             → {kind:"turn_end"} → TurnComplete / TurnError / Cancel
  → SessionEvent 经 ProductProjection → ConversationDelta rows → TopicFrame subscribe → Host → renderer
```

- facade 只发射 ProductProjection 已理解的 `SessionEvent` 子集（`contracts/src/events/session.events.ts`：
  `ModelStreaming`/`AssistantMessage`/`ModelComplete`/`ToolCall*`/`Permission*`/`TurnComplete`/`TurnError`）。
  不伪造 ZCode 专属事件（compact/checkpoint/subagent）。
- 幂等/代次：每个 ACP turn 绑定 `acpSessionId` + turn 序号；cancel 后迟到的 `tool_call_update`
  仍接收（ACP 规范），但归属已取消 turn 的更新不得回填到新 turn（沿用 stale run 防护）。

## 6. Admission（阻塞点 3）

V4 turn admission gated 于 Provider-Registry 模型可用性（`prompt-turn.ts:61-115`），
否则 `sendText` 被 `modelUnavailable` 拒绝。ACP agent 自带模型，故 ACP 会话需要：

- 注册一个「ACP backend」runtime model target 占位（满足 `hasUsableRuntimeModelTarget`），或
- 在 admission 处对 `agentBackend.kind==="acp"` 显式旁路模型可用性检查（保留其余 admission 边界）。
  二选一在 #5 落地，优先占位注册以复用现有 admission，不新增旁路分支。

## 7. 冷恢复（resume）

- ZCode transcript 照常持久化（UI hydration/projection）。
- session-store 增 `zcodeSessionId → acpSessionId` 键（沿用 `SESSION_ENTRY_*` 模式，
  `bootstrap/src/app/session-store.ts`）。
- resume 时：若外部 agent advertise `loadSession` → ACP `loadSession(acpSessionId, cwd)`，
  其 `sessionUpdate` 历史回放须与已持久化 rows **去重**（按 turn/message 锚点），避免重复行；
  若不支持 loadSession → 仅恢复 ZCode transcript 展示，新 turn 走 ACP `newSession`（标注历史不连续）。

## 8. 模块与依赖落点

- 新增 managed 模块 `acp-agent-bridge`（adapters 层），root
  `apps/zcode-cli/packages/adapters/src/acp/`，经 `pnpm architecture:adopt` 登记。文件：
  - `contract.ts`：`AcpAgentConfig`/`AcpBridgeHandlers`/`AcpBridgeEvent` 归一化事件 union/
    `AcpPermissionRequest`/`AcpPermissionOutcome`/`AcpConnection` 等纯类型。
    `tool_call` 与 `tool_call_update` 均可携带 `output`（rawOutput）与 `text`（content 摊平），
    因为 ACP `ToolCall` 本身可带 rawOutput/content（如直接 completed 的工具调用）。
  - `client-ports.ts`：可选 fs/terminal 透传端口（`AcpClientFsPorts`/`AcpClientTerminalPorts`），
    与核心事件/权限桥接分离的能力面契约（contract 公开方法数门禁要求拆分）；
    `AcpBridgeHandlers` extends 二者，contract.ts 再导出。
  - `translator.ts`（纯）：`translateSessionUpdate`/`translatePromptResponse`/
    `translatePermissionRequest`/`translatePermissionOutcome`。
  - `id-map.ts`（纯）：`createAcpSessionIdMap`（zcodeSessionId ↔ acpSessionId 双向、隔离）。
  - `client.ts`（IO）：`createAcpConnection(stream, handlers)`（stream 级，可注入内存流单测）
    - `createAcpClient(config, handlers)`（spawn + `ndJsonStream` + 生命周期）。
  - `index.ts`/`module.ts`/`contract.example.ts`/`CONTRACT.md`。
- 核心**不依赖 ZCode core contracts**（`requires: []`，只依赖 ACP SDK + node 内置）；
  `AcpBridgeEvent → SessionEvent` 适配在 #5 的 bootstrap facade 完成（见 §5.0）。
- `@agentclientprotocol/sdk@^0.21.1` 加入 `apps/zcode-cli/packages/adapters/package.json` deps
  并增 `./acp` 子路径 export（workspace 已安装该版本；services 侧死依赖暂保留，不在本任务清理）。
- 工程回归测试落 `apps/zcode-cli/packages/adapters/tests/acp/`（CLI 包独立入口
  `pnpm --filter @zcode/adapters exec vitest run tests/acp`，非 App 业务单测、不进 engineering 清单）。
- shared schema 改动（§4.1 `agentBackend` + `agentBackendAcp` 能力位定义）；CLI advertise 与 Host 门禁在 #5。

## 9. 验收场景

1. **原生不变**：不配置 agentBackend 的会话行为与现状完全一致（回归）。
2. **ACP 流式**：选 ACP 后端新建会话，发 prompt，UI 实时显示 assistant 文本/思考/工具调用。
3. **权限**：外部 agent 请求权限 → ZCode 权限 UI 弹出 → 允许/拒绝/取消正确回传 ACP outcome。
4. **turn 结束**：end_turn/cancelled/max_tokens/refusal 正确映射 TurnComplete/TurnError/Cancel。
5. **冷恢复**：重启后 ACP 会话恢复 transcript；支持 loadSession 的 agent 续接历史且无重复行。
6. **不支持命令拒绝**：ACP 会话上 fork/edit/retry/compact/goal/subagent 给出可读拒绝，不崩溃。
7. **共存**：同 workspace 原生会话与 ACP 会话并行，互不串话（id 映射隔离）。
8. **手机 Web**：ACP 会话经 web-remote-replayable 恢复链路可见（快照+gap 修复，区别于 desktop-continuous）。

## 10. 阻塞点与风险

- 宽 facade（`V4CommandCoreHost`）：ACP facade 须实现或显式拒绝依赖 ZCode 自持 history 的方法。
- admission 模型可用性 gate（§6）。
- ACP `sessionUpdate` 回放与持久化 rows 去重（§7）。
- 外部 agent 命令注入面：command 必须来自 Host 受控注册表，renderer 只选 id（§4.1）。
- 上游已移除 ACP 设施（`packages/services/src/acp/*` 删除，`audit:agent-remnants` 为手动迁移审计、
  非 pre-push 门禁）；本任务在 CLI 侧新建，不复活已删 services/acp。

## 11. 分阶段交付

- **#4（本阶段）**：本 spec + `acp-agent-bridge` 核心（ACP 客户端 + 归一化翻译纯函数 + id 映射）+
  工程回归测试 + shared schema（`agentBackend` 配置字段 + `agentBackendAcp` 能力位**定义**）。
  不含 facade 接线、CLI 能力 advertise、Host 门禁与 UI。
- **#5**：create-app facade 选择（`AcpBridgeEvent → SessionEvent` 适配）+ admission 占位 +
  resume 映射 + CLI advertise `agentBackendAcp:true` + Host ACP agent 注册表与门禁 +
  会话后端选择 UI + 端到端验收（§9）。

## 12. #5a 实施设计（facade 接线细节，源码证据定稿）

### 12.1 agentBackend 穿透链（createSession）

V4 `createSession` 的 `payload.config.agentBackend`（§4.1 schema 已定义）沿既有单一路径穿透，
不新建并行通道：

```
v4 session-mgmt handler ──host.createSessionRecord({agentBackend})──> v4-bridge 绑定
  ──createSessionRecordForV4(legacy params + agentBackend)──> zcodeSessionCreateParamsSchema
  ──materializeSessionRecord──> createWorkspaceZCodeApp──> ZCodeAppOptions.agentBackend
  ──createZCodeApp 分支──> createAcpApp（kind==="acp" 时替代原生 Core loop）
```

- legacy `zcodeSessionCreateParamsSchema` 增 optional `agentBackend`（与 v4 schema 同形，
  fail-closed：CLI 未 advertise `agentBackendAcp` 时 Host 不发送）。
- `createZCodeApp`（create-app.ts）入口分支：`options.agentBackend?.kind === "acp"` →
  `createAcpApp(options)`；否则原生装配完全不变（验收 §9.1）。
- CLI `runtimeCapabilities` advertise `agentBackendAcp: true`（server.ts 既有目录）。
- `applyRequestedSessionConfig`（createSession.config 消费）对 `agentBackendKind === "acp"`
  的 record **整体跳过**：原生模型/档位/模式/followupMode 写入全部被 facade 显式拒绝（§12.3），
  草稿携带的原生 `modelSelection` 只是 readiness gate 占位（§15.5/§15.6），应用它只会产生
  `provider.notInRegistry` 误报。ACP 的创建期模型是 `agentBackend.modelId`，由 create-app
  在 newSession 后消费（§15.4），不经本路径。Bug 背景：UI 预热创建 ACP 会话时 config apply
  曾对草稿原生选择报 `provider "…" is not in the workspace model registry` warn。

### 12.2 Admission 定稿（取代 §6 二选一）

源码证据（prompt-turn.ts `resolveModelUnavailableMessage`）：**selection 为 undefined 时直接放行**
（"无法判定时放行给 Core"）。ACP facade 不持有模型选择：
`runtime.getSessionModelSelection() → undefined`、无 `restoredModelSelection`、
`app.listModels() → []`（必填方法，返回空目录安全：无 selection 时不进入可用性比对）。
因此**既不注册占位 model target，也不新增旁路分支**——admission 自然通过，其余边界
（activePrompt/restoreWarning）原样保留。§6 的占位方案作废。

admission 同缝（input-admission.ts `resolveSubmittedExecutionState`）：ACP 会话无 ZCode 模型身份
（`getModel() → ""`），**原生 Selection 在 admission 边界按 `ZCodeApp.agentBackendKind === "acp"`
统一丢弃，与发送端是否携带无关**：

- 旧发送端不携带 modelSelection：跳过「会话当前模型固定进 canonical intent」路径，
  不要求 provider-qualified。Bug 背景：Qoder ACP 首发在 session 行落盘后曾报
  `Session model must be provider-qualified: `。
- 新发送端（V4 composer）显式携带草稿冻结的原生 modelSelection（§15.5 readiness gate 占位）：
  同样不得进入 preflight——ACP `listModels() → []`，任何显式原生 Selection 都会被
  `resolveModelUnavailableMessage` 判为 modelUnavailable。Bug 背景：UI 首发携带草稿原生选择
  被拒 `modelUnavailable`（「发送失败，请稍后重试」），旧旁路只覆盖 selection 缺席分支。
  intent 不携带 modelSelection（schema optional），prompt-turn admission 按 undefined 放行。
  非 ACP 会话的空模型仍 fail-closed 拒绝（不放宽原生边界）；queue/goal/compact 等依赖
  确定 Selection 的路径对 ACP 保持可读拒绝。回归：`tests/acp/input-admission.test.ts`。

### 12.3 ZCodeApp 方法矩阵

`ZCodeApp` ~120 方法。facade 实现真实子集，其余**显式拒绝**（抛
`AcpUnsupportedCommandError`，带可读中文消息；不静默 no-op 伪造成功）：

- 实现：`sessionId`/`sendInput`/`submitPrompt`/`stop`/`close`/`resume`（loadSession 语义）/
  `loadSessionTranscript`/`getMode`/`getModel`（undefined）/`listModels`（[]）/
  `getThoughtLevel`/`listThoughtLevels`（[]）/`setCustomSessionTitle`/
  `recordInputHistory`/`recallPreviousInputHistory`/`getLocale`/`getTheme` 等只读 getter。
- 显式拒绝：`setModel`/`setMode`/`setThoughtLevel`（ACP agent 自管模型与模式；
  创建期模型经 config.modelId 在 newSession 后一次性设置，见 §15；
  原生 `setModel` 写路径会话中途仍拒绝——ACP 模型切换走 §16 专用通道
  `setAgentBackendModel`，不复用原生 Selection 写入）、
  fork/rewind/edit-retry/compact/goal/subagent/queue/steer/checkpoint/MCP/plugin/workflow 面。
- `runtime: AgentRuntime` 是含私有字段的 concrete class，无法结构化替代：
  **runtime-shim 在唯一边界做一次 `as unknown as AgentRuntime` 断言**（中文注释说明原因），
  shim 只实现协议层实际调用的方法（源码枚举）：
  - 热路径：`subscribeEvents`（事件 sink 注册）、`getProjection`（`EventReducer.reduce(events)`，
    contracts 公开纯类）、`getActiveTurnInfo`、`getSessionModelSelection`（undefined）、
    `getPlanEnabled`（false）、`beginShutdown`、`stopActiveForegroundExecution`（→cancel）、
    `hasResidencyBlockingWork`/`onResidencyWorkChanged`（忙闲事实）、
    `recordPendingWorktreeCreation`（ACP 不支持 worktree，显式拒绝）、
    `setCustomSessionTitle`（委托 facade 标题状态）、`getPendingInputEditLock`（undefined）、
    `ensureSessionPersistedForExternalActivity`（**委托 runtime 真实首发持久化边界**，见下）、
    `getActiveForegroundExecutionId`、`lastPermissionGrantId`。
  - 命令路径显式拒绝：rewind/fork/queue lease/goal-compact/background/off-peak/
    context-composition/model-config 写入（`emitModelSelected`/`setExecutionState`）/
    `grantPermissionMode`（ACP 权限走 broker 单次裁决，无模式授予）。

拒绝矩阵同样约束 Host 清理路径：session-residency 的 `mcp_ui_release` 阶段
（`unsubscribeMcpResourcesForUi` 等）对 ACP 会话整体跳过——该方法在显式拒绝矩阵内，
清理阶段调用它会让 deleteSession 以 `resourceReleaseFailed` 失败、lifecycle 判 faulted。
Bug 背景：切换后端/模型触发 prewarm 重建时，旧 ACP 会话删除曾报
「ACP 会话后端不支持命令『mcp』」。ACP 会话不持有 MCP UI 订阅，跳过无资源泄漏。

`ensureSessionPersistedForExternalActivity` 不得 no-op：v4 首发 admission
（v4-bridge `admitInputCommand`）对 deferred draft 先经该方法落 session 行，再写
`session_input` 执行账本（外键 → session(id)）；no-op 会让首发直接
`FOREIGN KEY constraint failed`。shim 委托 `AcpSessionRuntime.ensureSessionPersisted`
（session 行 + first_input 标题事件 + ACP entry，幂等），`isSessionPersisted` 读
runtime 同一事实（不再由 facade 另持一份标志）。Bug 背景：Windows 独立 Server 上
Qoder ACP 首发在 cwd 修复后暴露此断点——session/create 成功但 admission 账本写入失败。
回归：`tests/acp/facade.test.ts`「draft admission」用例。

### 12.4 事件适配与持久化（AcpBridgeEvent → SessionEvent）

facade 内 `event-adapter.ts` 为**纯函数**（可脱离进程单测）；`session-runtime.ts` 拥有
turn 状态、messageId 锚点与持久化副作用。每个 turn：

1. `sendInput` 接纳后发 `TurnStarted`（turnNumber/input/messageId=持久 user messageId）；
   user message 先 `sessionStore.saveMessage` + text part（冷恢复 transcript 事实源）。
   **transcript 锚点边界（关键约束）**：user/assistant message 必须写
   `anchor.turnId = 本轮 runtime turnId`（user 另带 `origin:"realUser"` 与
   `sourceCommandId = inputId`），与 core `buildProjectionAnchor` 同形；assistant 每次
   整行覆盖写回（占位、finalize）都保留同一 anchor。原因：冷合并 `memoryAuthorityTurnIds`
   把运行中 turn 判为内存权威后，靠 `message.info.anchor.turnId` 把该轮持久消息从
   durable transcript 中过滤掉；缺 anchor 时同一轮消息既被 transcript 合成一遍、又被
   live 事件投影一遍，rowsRange 出现两套 turnHeader/userInput（幽灵行无 sourceCommandId）。
   `anchor.sourceCommandId` 同时保证冷路径合成的 TurnStarted 带 `inputId`，edit/rewind
   命令 target 与 live 等价。Bug 背景：事件账本修复后仍见 5 行（userInput ×2，其一
   createdAtSeq 2 无 sourceCommandId）。回归：tests/acp/facade.test.ts「transcript 锚点」用例。
2. `agent_message_chunk` → `ModelStreaming {delta, done:false, assistantMessageId}`；
   turn 内首个 chunk 时创建 assistant messageId 并 saveMessage（空文本占位），
   文本累积到 turn 结束写回 text part（`savePart` 整体替换，带 blockIndex）。
3. `agent_thought_chunk` → `ModelStreaming {kind:"reasoning", ...}`（同锚点）。
4. `tool_call` → `ToolCallScheduled`（schedule 单组顺序）+ `ToolCallStarted`；
   `tool_call_update` completed → `ToolCallResult`，failed → `ToolCallError`；
   同步写 assistant message 的 tool part（state pending/running/completed/error）。
   tool part 落盘形状由 `tool-part-persistence.ts` 承担（runtime 委托，turn 状态仍归 runtime）。
5. `turn_end` → stopReason 映射：`end_turn`→`TurnComplete{resultType:"success"}`；
   `cancelled`→`TurnComplete{resultType:"cancelled"}`；`max_tokens`→`TurnError{error_max_budget}`；
   `refusal`/其它→`TurnError{error_during_execution}`。assistant message 写回
   `time.completed`/tokens/finish。
6. 权限：`onRequestPermission` → 合成 `PermissionBrokerRequest` 走注入的
   `permissionBroker.requestPermission`（既有 interaction-broker → 权限 UI 往返），
   发 `PermissionRequested`/`PermissionResolved`；decision allow→选 kind 含 allow 的 option
   （优先 allow_once），deny→reject option，broker 抛错/取消→`{outcome:"cancelled"}`。
7. `plan`/`available_commands`/`mode_update`/`session_info`/`usage`：本阶段不投影
   （usage 计入 turn tokens），不伪造 ZCode 专属事件。文件变更摘要不在此列：
   它从工具入参事实派生，经 ACP 专属事件 `AcpFileChanges` 投影（§17），不是 checkpoint。
8. 所有 SessionEvent 经 `subscribeEvents` sink 发出 → server-operations `onSessionEvent`
   → `v4Gateway.ingest`（投影/发布）；facade 自持 events 数组供 `EventReducer` 重建 projection。
   序列号/traceId 由 facade 单调生成；cancel 后迟到更新按 turn 代次丢弃（stale 防护）。
   **订阅回放边界（关键约束）**：`start()` 在协议层订阅之前就发出 `SessionCreated`（seq 1），
   而 gateway raw-seq reorder 从 seq 1 连续 drain——缺 seq 1 会让其后所有事件永久滞留
   gap buffer，投影只剩 command fact 合成的 userInput/turnHeader，助手回复永不出现。
   因此 `subscribeEvents` 必须把已缓冲 events 按序回放给新 sink；gateway 按 eventId 去重，
   resume 重订阅不会重复投影。Bug 背景：Windows 独立 Server Qoder ACP 首发 ack accepted
   且 assistant 文本已落库，但 rowsRange 恒为 2 行（turnHeader completedInterrupted + userInput）。
   回归：tests/acp/facade.test.ts「订阅回放」用例。
9. **事件账本边界（关键约束）**：facade 发出的每条 SessionEvent 除 sink fan-out 外，
   必须同步 `append` 到协议层注入的 `options.eventStore`（`ZCodeAppOptions.eventStore`，
   即 record 的内存事件账本，与 core runtime 同一架构）。原因：gateway 首次订阅触发
   `performHydration` → `loadPersistedEvents` 以 `eventStore.getLatestSequenceNumber()`
   作为 `sourceEventSeq` 水位；rehydrate 后只重放 `seq > sourceEventSeq` 的 raw tail。
   ACP 若不写账本，水位恒为 0，transcript 合成的 turn 先被 rehydrate 进 publisher，
   随后**已投影过的 live 事件全量重放**，同一轮出现两套 turnHeader/userInput
   （幽灵行无 sourceCommandId、completedInterrupted、activeMs 0）。写入账本后水位与
   core 一致，live 事件按 eventId/seq 去重，冷合并（§12.5）仍以 durable transcript 为
   已完成 turn 正文权威，行为与原生会话同构。append 失败只 warn，不阻断 sink 投影。
   Bug 背景：订阅回放修复后 rowsRange 出现 6 行（turnHeader,userInput ×2 + reasoning +
   assistantText）。回归：tests/acp/facade.test.ts「事件账本」用例。
10. 文件变更摘要：`turn_end` 结算时从本轮**成功完成**工具入参聚合 fragment 级变更，
    发 `AcpFileChanges`（§17）；无变更不发射。不发 `CheckpointCreated`、不写 checkpoint
    artifact，撤销能力不授予（§17.3）。

### 12.5 冷恢复（§7 定稿）

- session-store 增 `SESSION_ENTRY_ACP_SESSION = "runtime/acp_session"`（contracts 常量 +
  SESSION_ENTRY_TYPES），data = `{acpSessionId, command, args?, env?, displayName?}`。
  command 来自 Host 受控注册表，随会话持久化供 resume 重建（renderer 仍只选 id）。
- resume：v4-bridge `resumePersistedSession` 读该 entry；在场则以同 config 物化 ACP app。
  agent advertise `loadSession` → `loadSession(acpSessionId, cwd)`，**回放期间 facade 置
  replaying 标志，适配层丢弃全部回放事件**（transcript 已由 ZCode 持久化，去重平凡成立）；
  不支持 loadSession → 仅恢复 transcript 展示，下一 turn 走 `newSession` 并更新 entry。

## 13. #5b 实施设计（Host 注册表 + 能力门禁 + 后端选择 UI）

### 13.1 注册表与 command 受控（单一 id 词表）

- shared 目录 `packages/shared/src/acp-agent-catalog.ts`：`ACP_AGENT_CATALOG` =
  `[{id:"claude-code",displayName:"Claude Code"},{id:"gemini",displayName:"Gemini CLI"},{id:"opencode",displayName:"OpenCode"},{id:"kimi",displayName:"Kimi CLI"},{id:"codex",displayName:"Codex CLI"},{id:"pi",displayName:"Pi"}]`。
  displayName 为产品专名不翻译；这是 renderer 与 Host 共享的**唯一 id 词表**。
- Host 注册表 `packages/services/src/zcode-agent/acpAgentRegistry.ts`：id → `{command,args?}`
  受控映射（`claude-code-acp` / `gemini --experimental-acp` / `opencode acp` / `kimi acp` /
  `codex-acp` / `pi-acp`，与 §1 示例一致；opencode 的 ACP 服务是 `acp` 子命令，实测 `opencode --help` 确认）；
  `resolveAcpAgentBackend(id)` → `{kind:"acp",command,args?,displayName}` | undefined。
  **command 只存在于 Host 侧**，renderer 永不接触可执行路径（§4.1 防注入）。
  #6 起注册表 = 内置目录 + 用户注册条目（§14），resolve 变为 async（先查内置表，再读注册文件）。
- `codex` 对应官方 registry id `codex-acp`，本地命令为 `codex-acp`；`pi` 对应官方
  registry id `pi-acp`，本地命令为 `pi-acp`。Windows npm 全局 shim 使用 `.cmd`。
- `pi-acp` 只是适配器，运行时还要求 `@earendil-works/pi-coding-agent` 提供的 `pi`
  可执行文件；本地适配器或本体任一缺失时，Pi 的 registry npx 启动必须同时提供这两个包，
  安装/升级也必须同时安装适配器与 Pi 本体，不能只装 `pi-acp` 后把缺失本体错误留给用户。
- v1 不探测 PATH 可用性：未安装 agent 的 spawn 失败由 facade 以可读连接错误呈现；
  可用性探测为后续增强，不在本阶段引入。#6 的模型探测（§15）顺带验证了连通性，但不改变本条。

### 13.2 协议与门禁（fail-closed）

- `createSessionRequestedConfigSchema` 增 `agentBackendId: z.string().min(1).max(64).optional()`
  （renderer 只选 id；`agentBackend` 完整对象仅 Host 可注入）。
- Host `zcodeAgentService` createSession 信封准备（既有 prepareCommandEnvelope 分支）：
  1. **无条件剥掉** renderer 传来的 `config.agentBackend`（防命令注入）。
  2. `config.agentBackendId` 在场时：必须 `agentBackendAcpClients.has(client)` 且注册表命中，
     否则可读拒绝（当前 Agent 版本不支持 / 未知后端 id）——**不静默回落原生**，
     用户显式选择了 ACP，回落会违背意图。
  3. 命中则注入解析后的 `config.agentBackend` 并剥掉 `agentBackendId`。
- 能力集合沿用 `worktreeCwdClients` 模式（zcodeAgentService.ts:1688/4067/7851）：
  `agentBackendAcpClients` WeakSet + `directorySourceReady` 内收集 +
  `supportsAgentBackendAcp(target)` 暴露于 `IZCodeAgentService`。
- resume 不重发 agentBackend：CLI 自读 `SESSION_ENTRY_ACP_SESSION`（§12.5），Host 无额外接线。
- **v4 直连路径补口（2026-11-30）**：v4 `createSession` 命令存在不经 Host RPC 的调用方
  （web / 独立 Server 直连 CLI、评审会话直发），此前 `agentBackendId` 在 CLI v4 层被静默
  丢弃、会话落成原生（违反本节「不静默回落原生」）。修复：CLI `session-mgmt.ts` handler
  补同语义解析——未知 / 停用 id 可读拒绝（不回落），`agentBackendModelId/ThoughtLevel/Mode`
  折叠进 `agentBackend`；解析读面用 shared 只读解析器（见 §14.2 CLI 只读例外），
  Desktop 门禁已解析的调用方携带完整对象直通，行为不变。

### 13.3 UI（新任务草稿选择器）

- `V4ComposerDraft` 增 `agentBackendId?: string`（additive，草稿持久化沿用现有 scope 机制）。
- `useDraftConfigControl` 增 `handleDraftSelectAgentBackend(id | undefined)`；
  `buildDraftCreateConfigPayload` 把 `agentBackendId` 携带进 `config`（SessionPane 提交点消费）。
- 选择器仅在**新任务草稿**且 `supportsAgentBackendAcp === true` 时出现
  （`useAcpBackendSupport`，同 `useWorktreeSupport` 模式：查询失败按不可见处理，不阻断对话）；
  选项 = 「ZCode 原生」（默认，不携带 agentBackendId）+ catalog 各项。
- worktree 草稿（`draftWorktree` 启用）隐藏选择器：该分支经 Host `startNewTask` 创建会话，
  envelope 不携带 config，v1 不支持 ACP+worktree 组合（§12 对 worktree 请求显式拒绝）。
- 已有会话不提供切换（后端是会话创建时事实，随 entry 持久化）；ACP 会话的模型选择器
  因 `listModels() → []` 自然为空，不另做隐藏分支。#6 起**新任务草稿**的 ACP 模型选择
  走独立控件（§15），已有会话仍无模型切换。
- i18n 五语种同步；复用既有下拉/按钮组件（DESIGN.md），不新建平行组件体系。

### 13.4 验收映射

§9.2/9.3/9.6/9.7 由本接线驱动端到端验证；§9.8 手机 Web 复用同一投影与
web-remote-replayable 恢复链路，不新建通道。

已执行证据（2026-11-18）：

| 场景            | 覆盖                      | 证据                                                                                                                                                                                                              |
| --------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §9.1 原生不变   | 静态+回归                 | CLI diff 纯增量且由 agentBackend 在场门控；全量 bootstrap 套件失败归类为负载超时/Windows 文件系统竞态/POSIX 专属构造，均不触及 ACP 路径                                                                           |
| §9.2 ACP 流式   | fixture 全链路 + 真实握手 | facade.test.ts 流式 turn；opencode-interop.test.ts 真实 `opencode acp` initialize+session/new 通过（缺席自动跳过）。真实 prompt 流式受 opencode 免费额度限制未取得（错误经 TurnError 可读回传，链路本身验证通过） |
| §9.3 权限       | fixture                   | allow/deny/无 broker→cancelled 三态                                                                                                                                                                               |
| §9.4 turn 结束  | 纯函数                    | event-adapter.test.ts end_turn/cancelled/max_tokens/refusal 四态                                                                                                                                                  |
| §9.5 冷恢复     | fixture                   | resume 回放丢弃、无重复行（entry 在场反空转断言）                                                                                                                                                                 |
| §9.6 不支持命令 | fixture                   | setModel/steerTurn/generateWorkspaceText 同步抛 AcpUnsupportedCommandError                                                                                                                                        |
| §9.7 共存       | fixture                   | 同 store 双 ACP 会话并行 turn，消息/外部 id 隔离                                                                                                                                                                  |
| §9.8 手机 Web   | 未执行                    | 需运行中 desktop host + web 远控配对，留待运行时验收                                                                                                                                                              |

UI 选择器（§13.3）静态门禁通过（typecheck/lint/architecture）；浏览器运行时验证留待
desktop dev 环境验收，未在本轮执行。

## 14. #6a 设置页 ACP 注册菜单（用户自定义 agent）

### 14.1 产品规则

- 设置页「Agent 能力」组新增分区 `acp`（MCP 之后），标题「ACP Agents」。
- 页面展示两类条目：**内置目录**（`ACP_AGENT_CATALOG`，只读展示，不可编辑/删除）与
  **用户注册 agent**（可新增/编辑/删除，例如用户本地的 Qoder ACP 命令）。
- 注册成功的 agent 立即出现在新任务草稿的后端下拉中（与内置项同一 id 词表、同一选择器）。
- 注册是**用户显式配置行为**，信任级别等同 MCP server 注册：command 由用户在设置页填写，
  持久化在 Host 侧。创建会话时 renderer 仍只选 id，`config.agentBackend` 仍被 Host 无条件剥掉
  （§13.2 防注入边界不变——防的是 renderer 任意注入，不是用户自己的显式配置）。

### 14.2 数据模型与持久化（唯一所有者：Host）

- shared `packages/shared/src/acp-agent-catalog.ts` 扩展 zod schema：
  - `acpCustomAgentSchema`：`{id, displayName(1..120), command(1..512), args?(≤64 项), env?(≤32 键值)}`。
    command 直接 spawn（不经 shell），args 逐项传递；env 值可能含凭据——**不落日志、不回显到日志**。
  - `acpAgentsFileSchema`：`{version: 1, agents: acpCustomAgentSchema[]}`。
- 持久化文件 `~/.zcode/v2/acp-agents.json`（`getAppConfigDir()`），读写归
  `acpAgentRegistry.ts`（Host/services），`atomicWritePrivateTextFile` + `withFileLock`
  （BotsRepo 同模式）。CLI 与 renderer 不直接**写**该文件；CLI 侧**只读**例外（2026-11-30）：
  v4 `createSession` 直连路径的后端解析（§13.2 补口）经 shared 只读解析器
  `shared/node acpAgentRegistryReader` 读取同一文件，schema 与启动表
  （`acpAgentLaunchFor`）单源在 shared，Host 与 CLI 解析口径一致；
  已知边界：CLI 读面不做 registry npx 回退（§20），仅本机直启 + 自定义条目，
  npx-only 预置在直连路径以可读拒绝呈现。
- id 约定：内置 id（claude-code/gemini/opencode/kimi/codex/pi）保留，用户条目不得占用；
  用户条目 id = `custom:` + randomUUID，由 Host 生成；保存时重复 id（非自身更新）拒绝。
- `resolveAcpAgentBackend(id)` 变为 **async**：先查内置表，未命中再读注册文件；
  文件缺失/损坏按空列表处理（损坏 warn，不阻断内置项）。调用点（createSession 信封准备）同步改 await。

### 14.3 服务面（IZCodeAgentService 可选方法，generic RPC proxy 自动暴露）

- `listCustomAcpAgents(): Promise<AcpCustomAgent[]>`
- `saveCustomAcpAgent(input): Promise<AcpCustomAgent>`（无 id = 新建并生成 id；有 id = 更新，未知 id 可读拒绝）
- `deleteCustomAcpAgent(id): Promise<void>`（内置 id 拒绝；未知 id 幂等成功）
- `listAcpAgentModels(...)`：见 §15。
- 删除/编辑只影响**新会话**；已创建会话的 command 随 `SESSION_ENTRY_ACP_SESSION` 持久化（§12.5），
  resume 仍用创建时配置，不回查注册表。

### 14.4 UI

- `settingsNavigation.ts`：`SettingsSectionId` union + `isSettingsSectionId` 增 `"acp"`。
- `settingsPageConfig.ts`：agentCapabilities 组 mcp 之后插入 `{id:"acp", groupId:"agentCapabilities"}`。
- `SettingsPage.tsx`：ternary 链增 acp 分支 → `AcpAgentsSection`。
- `AcpAgentsSection`：内置目录只读列表 + 用户条目列表（编辑/删除，删除需确认）+
  新增/编辑表单对话框（displayName、command、args 每行一项、env 每行 KEY=VALUE）+
  「测试连接」按钮（复用 §15 探测；无活动 workspace 时禁用并提示）。
- i18n 五语种同步；test-ids 沿用既有命名约定；复用既有表单/对话框/列表组件（DESIGN.md）。

## 15. #6b 新任务草稿 ACP 模型选择

### 15.1 协议事实（ACP SDK 0.21.1）

- `NewSessionResponse.models` / `LoadSessionResponse.models` = `SessionModelState`
  `{availableModels: ModelInfo[], currentModelId}`；`ModelInfo = {modelId, name, description?}`。
- 切换模型：`session/set_model`（SDK `unstable_setSessionModel({sessionId, modelId})`）。
- **模型清单只能通过创建/加载会话获得**，ACP 无独立 list-models 方法 → 需要探测操作。

### 15.2 探测操作 `acp/probeModels`（CLI 协议，workspace 级，不建 ZCode 会话）

- params：`{command, args?, env?, cwd}`——由 Host 从注册表解析后受控注入，renderer 不传 command。
- CLI 流程：`createAcpClient` → `initialize` → `newSession(cwd, [])` → 读 `response.models` →
  `connection.close()`（终止子进程）。整体 30s 超时；spawn/initialize 失败 → 可读错误。
- result：`{models: [{modelId, name, description?}], currentModelId: string | null}`；
  agent 未暴露 models → 空数组（不是错误）。
- Host `listAcpAgentModels(target, agentBackendId)`：`agentBackendAcpClients` 门禁 +
  注册表命中 → `client.request(acpProbeModels)`；失败原样可读回传。
- renderer `useAcpAgentModels(workspaceKey, backendId)`：按 (workspaceKey, backendId) 缓存 +
  in-flight 去重；失败 → 错误态 + 重试按钮；不阻断会话创建。

### 15.3 草稿与穿透链

- `V4ComposerDraft` 增 `agentBackendModelId?: string`（localStorage 草稿，additive）。
  切换后端（含切回原生）清空该字段；改模型 → `invalidateDraftRuntime` 重建 prewarm（与切后端同语义）。
- `DraftCreateConfig` / `buildDraftCreateConfigPayload` 携带 `agentBackendModelId`。
- `createSessionRequestedConfigSchema` 增顶层 `agentBackendModelId?: string` 与
  `agentBackend.modelId?: string`；legacy `zcodeSessionCreateParamsSchema` 的 agentBackend 同步加 modelId。
- Host 信封准备（§13.2 同一分支）：把 `agentBackendModelId` 折叠进解析后的 `agentBackend.modelId`，
  剥掉顶层字段（renderer 不直接写 agentBackend 对象的边界不变）。
- v4-bridge / server-operations 既有 agentBackend 穿透链原样携带 modelId，无新通道。
- ACP 草稿首发跳过 followupMode CAS：ACP 会话对 `setFollowupMode` 显式拒绝（§12.3，不静默
  no-op），followupMode 已随 `createSession.config` 携带，ACP 排队语义归 runtime CommandInbox；
  `ensureDraftPrewarmConfigBeforeSend` 对 `agentBackendId` 在场的草稿直接返回，不补发该命令。

### 15.4 facade 应用与持久化

- `AcpConnection` 增 `setSessionModel({sessionId, modelId})`（adapters 层，SDK unstable_setSessionModel）。
- `AcpAgentBackendConfig` / `AcpPersistedSessionState` 增 `modelId?: string`。
- newSession 后：config.modelId 在场且 ≠ currentModelId → `setSessionModel`；
  **modelId 不在 availableModels 或 agent 未暴露 models → 可读错误拒绝创建**（不静默回落默认，
  用户显式选了模型）；等于 currentModelId → 免调用。
- entry 持久化 modelId（生效模型）；resume 重建 config.modelId，loadSession 后与 currentModelId
  不同则重设；**resume 时模型不可用 → warn + 保持 agent 默认**（不阻断历史恢复，与创建期语义区分）。
- 原生 `setModel` 仍显式拒绝（§12.3）；会话中途切换 ACP 模型走 §16 专用通道
  （`switchModelConfig.agentBackendModelId` → facade `setAgentBackendModel`），不改写原生选型。

### 15.5 UI

- ACP 草稿（`agentBackendId` 在场）时，composer 的原生模型控制簇替换为
  `V4ComposerAcpModelSelect`：选项 = 「Agent 默认模型」（不携带 modelId）+ 探测到的模型；
  loading / 错误+重试 / 空清单（仅默认项）三态；复用 `activeConfigPicker === "model"` 互斥与
  既有 DropdownMenu/RadioGroup 组件。
- 原生 `modelSelection` 保留在草稿中（§12.2 admission 依赖其 undefined/放行语义，ACP facade 忽略它）。
- `useDraftConfigControl` 增 `handleDraftSelectAgentBackendModel(modelId | undefined)`
  （仅草稿态生效，同后端切换守卫）。

### 15.6 门禁边界与验收

- **门禁（v2，2026-11-28 修订，解除 v1 边界）**：provider/model 未就绪时，若存在可用 ACP 会话后端
  （`ACP_AGENT_CATALOG` 未全部停用，或有未停用的自定义注册），Host 仍启动 ZCode agent runtime。
  ACP 能力探测（`supportsAgentBackendAcp`/`listAcpAgentModels`/`listAcpAgentVersions`）、ACP 会话创建与
  发送不再被原生 readiness 门禁拒绝；原生会话的模型可用性仍由 CLI admission
  （`resolveModelUnavailableMessage`）拒绝，Host 不伪造就绪、也不放宽原生会话边界。
  不存在任何可用 ACP 后端时保留原 fail-closed（`ProviderNotReadyError`）。
- **UI 草稿门禁豁免**：`useDraftModelReadinessGate` 只对原生草稿生效；草稿携带 `agentBackendId`
  时不要求原生 provider/model 目录非空，不再显示 `model_config_missing` 横幅、不阻塞首发 admission
  与 prewarm（ACP 模型由外部 agent 提供）。正式会话（`sessionId !== null`）行为不变。
- Bug 背景：Plus Dev 隔离数据根既无 provider 也无登录凭据（providerCount=0）时，
  `startModelExecutionClient` 在启动 runtime 前抛错，ACP 的 `listAcpAgentModels` /
  `supportsAgentBackendAcp` / `createSession` 全部失败，内置 ACP 智能体完全不可用；
  Host 放行后 UI 侧的草稿就绪门禁仍会以空 provider 目录拦住 ACP 草稿首发并显示
  「当前没有可用模型」横幅，两层都要按 ACP 豁免。
- 验收补充：**无原生 provider 的 ACP 可用**：隔离 dev home（无 provider、无账号、注册表仅内置默认）
  → 新建任务选内置 ACP 智能体 → 无模型缺失横幅，模型探测与发送正常；同环境原生草稿仍显示
  模型配置引导，原生会话发送得到 CLI 的模型不可用拒绝，而不是 `ProviderNotReadyError`。
- 验收场景（续 §9）：9. **注册**：设置页新增本地 ACP agent（名称/命令/参数）→ 新任务后端下拉出现该项并可选中创建会话。10. **模型选择**：选 ACP 后端 → 模型选择器列出 agent 返回的模型 → 选定模型创建 →
  外部 agent 实际使用该模型（setSessionModel 生效）；entry 持久化 modelId，resume 后仍生效。11. **编辑/删除注册**：删除后旧 id 创建可读拒绝；编辑 command 后新会话用新配置，旧会话 resume 不受影响。12. **探测降级**：agent 未安装/未暴露模型 → 选择器显示错误+重试或仅默认项，不阻断 ACP 会话创建；
  创建期选定模型不可用 → 可读拒绝；resume 期不可用 → warn + 默认模型。

### 15.7 启动登录门禁（ACP 注册豁免）

- 产品规则：ACP 注册后端不依赖 ZCode 账号与原生 provider。注册表非空即视为存在可用会话后端，
  启动登录入口守卫不得强制打开 WelcomeScreen（含 providerFamilyDomain 缺失、未登录场景）。
- 事实供给：Root 启动时读一次 `services.zcodeAgentService.listCustomAcpAgents()`，向守卫供给
  `acpBackendAvailable: boolean | null`（null = 未落定）。方法缺失或读取失败 → false
  （保持旧语义，不伪造豁免）。
- 时序：启动检查等 `acpBackendAvailable` 落定后再判定，避免登录页先闪后关；检查已完成而
  ACP 注册迟到（翻转为 true）时，守卫关闭自己拥有的 `startup-provider-required` reason，
  不清理其它交互来源的 reason。
- 所有者与边界：启动登录态唯一所有者仍为 useProviderAvailabilityLoginEntryGuard；
  Web 远控 root 的禁用规则不变；§15.6 原生模型 readiness gate 是草稿首发 admission，
  与本门禁无关，不因本规则放宽。
- 验收场景 13：**登录豁免**：无账号/无原生 provider 但已注册 ACP 的隔离 dev home →
  Web 启动直接进入主 UI；删除注册后重启恢复登录引导。

### 15.8 草稿项目选择交接（先选 ACP 后选项目不得回落原生）

Bug 背景：composer「选择项目」菜单选中现有项目走 `createProjectTask({projectId})`，
不带 `initialComposerDraft`；目标项目 scope 的新建草稿为空，`initializeNewTaskDraft`
只从该 scope 的 Recent/View 恢复原生选型（Recent 不含 agentBackendId）。于是先选
ACP 后端+模型、后选项目时，ACP 选择被静默丢弃，prewarm 随 `startDraft` 的
invalidation 重建出**原生**会话（createSession 无 config），首发提升后用户看到
原生模型、无后端标识——与「新建项目」入口（ProjectCreation 已显式交接草稿）行为撕裂。

- 产品规则：为**当前草稿**选择项目是显式归属交接，不是普通导航。选中现有项目沿用
  新建项目同一交接动作 `captureV4ComposerDraftHandoff`（正文、完整配置含
  `agentBackendId`/`agentBackendModelId`、附件），ACP 选择不得因项目选择丢失。
  仅草稿态（`activeTaskId === null`）交接；已有会话里选项目不搬会话草稿。
- 不覆盖目标已有草稿（docs/ui/project-task-draft-lifecycle.md）：唯一写点
  `startDraftInWorkspace` 中目标 scope 的非空 savedDraft 优先于 handoff；
  附件只在 handoff 实际被消费（目标无 savedDraft）时 staged，避免把源附件挂到
  目标已有草稿。新建项目入口目标必无草稿，行为不变。
- 跨 Host 边界：注册表是 Host 本地事实。目标项目 hostId 与当前草稿 workspace 身份
  解析出的 host 不同时，交接剥离 `agentBackendId`/`agentBackendModelId`
  （正文与原生选型照常交接），避免把本地 id 交给远端 Host 门禁拒绝。
- 时序：`startDraftInWorkspace` 先落盘交接草稿，再由 `startDraft` 前进
  draftFocusVersion/invalidationVersion；composer 同步读取新 scope 草稿
  （readV4ComposerDraft 为同步存储读，mode 与后端在场），prewarm 重建的
  createSession 即携带完整 config。后端是创建期事实（§13.3），不允许先发
  无 config 的 createSession 再靠发送前 CAS 补——ACP 草稿的发送前同步本就
  跳过（§15.3）。
- 验收场景 14：**选择顺序无关**：新任务先选 ACP 后端+模型、输入正文，再选现有
  项目 → 发送 → 会话为 ACP（§16 chip + ACP 模型选择器），CLI 日志无原生
  model.request；目标项目已有非空草稿时恢复目标草稿、不被交接覆盖。

## 16. 会话态后端标识与 ACP 模型切换（发送后可见、可切模型）

Bug 背景：#6b 的后端选择器与 ACP 模型选择器都只在草稿态渲染（`draftMode &&`），
发送后会话 composer 一律回落到原生模型控制簇——用户看不到所选 ACP 后端，
也无法选择该 ACP 的模型（原生选型写入又被 §12.1 整体跳过，点了没反应）。

### 16.1 产品规则

- ACP 会话发送后，composer 必须持续显示所选 ACP 后端名称。**后端是创建期事实，
  会话中途不可切换**，会话态只读展示（不是可点下拉）。
- **原生会话同样显示后端只读标识「ZCode 原生」**（2026-11-30 扩展）：后端标识对
  ACP / 原生统一常显——原生后端同为创建期事实（不可切到 ACP），且用户可借此
  分辨会话落在哪个后端。标识文本唯一来源是投影（ACP 为 `config.agentBackend`，
  原生为常量文案）；投影缺身份时回退原生文案（不渲染空壳）。
- ACP 会话内可切换 ACP 模型：选项 = 该后端探测到的模型清单（§15.2 同一探测操作），
  切换经 ACP `session/set_model` 生效于后续轮次，不改运行轮已冻结的执行模型
  （与原生 switchModelConfig 语义一致）。会话态不提供「Agent 默认模型」回退项
  （ACP 无 unset 语义；当前为 agent 默认时触发器显示默认文案，选定具体模型后生效）。
- ACP 会话（草稿态与会话态）都不渲染原生模型控制簇。
- ACP **已有会话**的后续提交不要求原生 `modelSelection`：composer 只冻结本次 mode，
  `sendText` 省略原生 Selection，并跳过原生 Start 推荐与 Highspeed 执行材料注入。
  原生模型目录缺失或 `selectionIssue=selection-missing` 不得禁用发送；ACP 模型仍只由
  `config.agentBackend.modelId` 与 §16.3 专用切换链路管理。

### 16.2 协议与 schema（全部 additive）

- `sessionConfigStateSchema` 增 `agentBackend?: {id: string(≤64), name?: string(≤120),
modelId?: string(≤256)}`——仅 ACP 会话投影携带；id = Host 注册表 id，
  name = displayName，modelId = 生效模型（runtime 真值）。
- `createSessionRequestedConfigSchema.agentBackend` 与 legacy
  `zcodeSessionCreateParamsSchema.agentBackend` 增 `id?: string(≤64)`：
  Host `resolveAcpAgentBackend` 注入注册表 id（renderer 仍不接触 command）。
- `switchModelConfig` payload 增 `agentBackendModelId?: string(1..256)`：
  ACP 会话必须携带且只消费该字段（provider/model/thought 传空串）；
  原生会话携带该字段 → 可读拒绝（fail-closed，不静默忽略）。
- contracts 增 `SessionEventType.AcpModelChanged`（`acp_model_changed`），
  payload `{modelId, previousModelId?, backendId?, backendName?}`。

### 16.3 CLI 链路（单一写路径）

- `AcpAgentBackendConfig` / `AcpPersistedSessionState` 增 `id?: string`（entry 持久化供 resume）。
- `AcpSessionRuntime`：`applySessionModel` 记录 models 清单状态；新增
  `switchModel(modelId)`：就绪校验 → 清单校验（未暴露/不在清单 → 可读拒绝）→
  同值返回 `changed:false`（handler 转 noop ACK）→ `connection.setSessionModel` →
  更新 effectiveModelId → `persistAcpEntry` → 经同一事件 sink 发 `AcpModelChanged`。
  失败不改 effectiveModelId、不落盘、不发事件。
- facade 增 `getAgentBackendState()`（id/name/modelId 投影种子来源）与
  `setAgentBackendModel(modelId)`（委托 runtime.switchModel）；`ZCodeApp` 以可选方法
  additive 扩展，原生 app 不实现。原生 `setModel` 拒绝矩阵不变。
- config 种子：`SessionConfigSeed` 增 `agentBackend`；v4-bridge `getSessionConfigSeed`
  对 ACP record 从 `getAgentBackendState()` 供给；`seedConfig` 按「事件未触碰才填」
  既有规则写入（`configAgentBackendTouchedByEvent`）。
- 投影：`AcpModelChanged` reducer 更新 `config.agentBackend.modelId`（config patch →
  revision 递进 → 三端收到 delta）；冷恢复重放同一事件复原，种子兜底创建期值。
- `switchModelConfig` handler：ACP 分支只消费 `agentBackendModelId`，委托
  `setAgentBackendModel`；`changed:false` → `V4CommandNoopError(config.unchanged)`。
  `applyRequestedSessionConfig` 的 ACP 整体跳过不变（创建期模型仍走 agentBackend.modelId）。

### 16.4 UI

- `V4ComposerAcpModelSelect` 增 `allowDefault?: boolean`（缺省 true = 草稿语义）；
  会话态传 false 隐藏默认项。组件仍只读探测清单、只选 modelId。
- `ConversationComposer`：会话态（非 draft）且 snapshot `config.agentBackend` 在场时，
  原生模型控制簇替换为该组件（当前值 = config.agentBackend.modelId）；
  leadingActions 渲染只读后端标识（BotIcon + name，tooltip 说明创建期选定不可切换）。
- `SessionPane` 增 `handleSelectSessionAgentBackendModel`：经既有 configCommandBarrier +
  dispatchConfigCas 发 `switchModelConfig`（携带 agentBackendModelId），ACK
  accepted/noop/duplicate 之外 toast 切换失败；不改草稿——会话态展示唯一来源是投影。

### 16.5 验收场景（续 §9/§15.6）

14. **会话态后端可见**：ACP 草稿发送后，composer 显示所选后端名称（只读），
    不出现原生模型簇；刷新/冷恢复后仍显示。
15. **会话态切模型**：会话内打开 ACP 模型选择器 → 列出该后端模型 → 选定 →
    ACK accepted、触发器更新为新模型、entry 持久化 modelId；同值再选 → noop；
    下一轮发送使用新模型；resume 后仍生效。
16. **会话态后续发送**：ACP 首条成功后继续输入正文 → 发送按钮可用 → ACK accepted 并返回回复；
    原生 Registry 无有效 Selection 时不得禁用，payload 不携带原生 modelSelection，
    不触发 Start/Highspeed 原生模型注入。

## 17. 文件变更摘要投影（AcpFileChanges，ACP 会话可见改了什么）

Bug 背景：ACP 会话编辑文件后用户看不到变更内容。原生轮尾摘要卡
（`ConversationFileSummaryPanel`）以 `turnHeader.fileChanges` 为渲染门槛，聚合值只来自
`ModelComplete.fileChanges` / checkpoint 冷重建；ACP runtime 按 §12.4 不产生 checkpoint，
`app.ts` 拒绝 `readToolResultArtifact/listCheckpoints/forkFromCheckpoint`，故该卡恒不渲染。
diff 数据本身存在（Qoder 经 `rawInput` 传 `old_string/new_string`），但只藏在
轮历史 → 摘要组 → 工具卡三层默认折叠内（实测 sess_9681bb0c 展开工具卡 diff 正确）。

### 17.1 产品规则

- ACP 轮结束后渲染与原生同构的文件变更摘要卡：`N 个文件已变更 +A/-D`，展开为文件行，
  「查看」以 patch viewer 打开该文件本轮 diff。
- **不提供撤销**：ACP 无 checkpoint/artifact，`canRewindFiles` 不授予，摘要卡撤销按钮
  禁用（面板按 `header.actions.canRewindFiles` 既有门禁自然禁用，不改面板）。
- 只统计**成功完成**的工具；failed/denied/pending 不入摘要（与原生 plan 拒绝 Write 同口径）。
- patch 为 **fragment 级**：`old_string/new_string` 是文件片段而非全文，行号相对片段
  （与工具卡内联 diff 同口径）；不提供全文 before/after 快照。
- 同一文件同轮多次写入：hunks 按工具到达顺序拼接，additions/deletions 累加，
  writeCount 累加（与 checkpoint 串行聚合同语义）。

### 17.2 协议与 schema（全部 additive）

- contracts 增 `SessionEventType.AcpFileChanges`（`acp_file_changes`）。
- `AcpFileChangesPayload {files, additions, deletions, items: AcpFileChangeItem[], messageId}`；
  `AcpFileChangeItem = TurnFileChangeSummaryItem & {patches: DiffHunk[]}`。
  messageId = 本轮 assistant 锚点消息，供 split product turn 按消息归属明细；
  事件自带 turnId/traceId/sequenceNumber（createSessionEvent 既有选项）。
- 不改 `TurnFileChangeSummary`/`ModelComplete`/checkpoint 任何既有 schema。

### 17.3 CLI 链路（单一写路径）

- `AcpToolRecord` 增 `completed: boolean`：仅 `status==="completed"` 置真
  （failed 也 finished 但不 completed），供聚合过滤。
- 新增 `app/acp/file-change-summary.ts`（纯函数，可单测）：
  `collectAcpTurnFileChanges(tools)` → payload | null。识别规则：`input.file_path`
  （回退 `input.path`）为非空字符串；`old_string`/`new_string` 均为字符串 → edit 片段；
  否则 `content` 为字符串 → write（before=""）；都不满足 → 跳过。
  patch 用 jsdiff `structuredPatch`（与 cold-file-change-summaries `createFinalPatch`
  同参数，timeout 5s）；hunks 为空跳过；计数按 hunk lines 的 `+`/`-` 前缀累加。
- `session-runtime.finalizeTurn`：`pendingWrites` 结算后、`adaptAcpTurnEnd` 之前，
  payload 非 null 时经同一 `emit` 发 `AcpFileChanges`（eventStore append 遵循 §12.4 第 9 条）。
- 投影：`AcpFileChanges` reducer 写 turnHeader.fileChanges
  `{files, additions, deletions, state:"active"}`（与 ModelComplete 路径同形）；
  turnHeader `canRewindFiles` 授予条件追加「非 ACP 会话」
  （`snapshot.config.agentBackend?.id` 不在场），命令 guard 双重锁不变。
- 明细读取：`readConversationFileChangesFromEvents` 在 checkpoint 聚合**之前**加 ACP 分支：
  优先按 payload.messageId ∈ messageIds 归属（split product turn 同 checkpoint 规则），
  无命中且非 split turn 时按 targetTurnId 过滤（「~」禁止按 runtime turnId 合并）；
  命中事件的 items 带 patches 按 path 聚合直接作为结果；不调 readArtifact。
- 冷恢复：`AcpFileChanges` 不在 LIVE_ONLY/MEMORY_ONLY/TRANSCRIPT_DERIVED 词表，
  cold merge 按未知事实保留原事件重放复原 header；明细 RPC 直读 eventStore，不受冷合并影响。

### 17.4 UI

无新增组件、无面板改动。`ConversationFileSummaryPanel` 按 `header.fileChanges` 既有门槛
渲染；`canRewindFiles=false` → 撤销禁用；items.patches 非空 → 「查看」可用（patch viewer）。

### 17.5 验收场景（续 §9/§15.6/§16.5）

16. **ACP 变更可见**：QoderAcp 编辑文件轮结束后，轮尾出现摘要卡（+N/-N 与工具卡一致）；
    展开有文件行，「查看」打开 fragment diff；撤销按钮禁用；刷新/冷恢复后卡片仍在。
17. **失败工具不入摘要**：编辑被拒绝/失败的轮不出现摘要卡（或仅含成功工具的文件）。
18. **原生不变**：原生会话摘要卡与撤销行为回归不变。

### 17.6 已知边界

- fragment patch 无全文快照：旧 task 视图 `MessageChangeSummaryPanel` 的 snapshots 路径
  不为 ACP 接通（v4 会话不走该面板）。
- 其他 ACP agent 的结构化 diff content 块仍被 translator 丢弃（Qoder 走 rawInput 不受影响）；
  补全 translator diff 块为后续候选，不在本期。
- ACP 会话 composer 的模式菜单仍为原生档位且不生效（§12.4 第 7 条 mode_update 不投影）；
  按所选 ACP agent 投影其 `availableModes` 为后续候选，不在本期。
  **（§18 已取代本条：模式菜单沿用 ZCode 词表映射 agent modes。）**

## 18. Kimi 内置预置 + ACP configOptions 链路 + ZCode 模式菜单映射

背景：Kimi Code CLI（本机 2.2.0，`kimi acp`）已登录可用，但其模型清单只在
`session/new.configOptions`（category=model）里，`session.models` 为 null——§15 的
models 探测拿不到 Kimi 模型；Kimi 另暴露 `thinking`（category=thought_level，
off/on/max）与 `mode`（default/plan/auto/yolo）。Qoder 1.1.87 的 configOptions 只有
mode/model，无 thought_level（实测 `set_config_option thinking` 被拒）。

### 18.1 产品规则

- 内置预置增 `kimi`（displayName「Kimi CLI」，launch `kimi acp`），与 claude-code/gemini/
  opencode 同目录同门禁；用户自定义注册不可占用内置 id（既有规则不变）。
- ACP 模型清单来源：`session.models.availableModels` 优先；缺失/空时回退
  configOptions 中 category=model 的 select 项（value→modelId）。模型切换同来源：
  models 来源走 `session/set_model`；configOption 来源走 `session/set_config_option(model)`。
- 思考程度选择器：agent 暴露 thought_level configOption 时（Kimi）会话内即时切换
  （set_config_option）；不暴露但已知启动 effort flag 的 agent（qoder-cli）走 §19 重启切换。
- 模式菜单：ACP 会话（草稿+会话态）沿用 ZCode 档位词表（plan/build/guarded/yolo/auto），
  经共享映射表落到 agent modes：plan→plan、build→default、guarded→auto、yolo→yolo、
  auto→auto；agent 缺对应 mode 时该档位禁用（Qoder 无 plan）。生效经 `session/set_mode`
  （agent 无 modes 但有 mode configOption 时走 set_config_option(mode)）。
  原生档位菜单不再对 ACP 会话渲染（取代 §17.6 第三条候选）。

### 18.2 协议与 schema（additive）

- adapters：`AcpBridgeEvent` 增 `{kind:"config_options", options: AcpConfigOption[]}`
  （translator 译 `config_option_update`；剥 \_meta、select 组摊平）；`AcpConnection` 增
  `setSessionConfigOption`。newSession/loadSession 响应的 configOptions 由 runtime 直接
  捕获（回放守卫期间 bridge 事件会被丢弃，响应捕获不受影响）。
- contracts 增 `SessionEventType.AcpBackendConfigChanged`（`acp_backend_config_changed`），
  payload `{configOptions?: AcpBackendConfigOption[], availableModes?: {id,name}[],
modeId?: string, reasoningEffort?: string, thoughtLevel?: string}`——日志自足，冷恢复重放复原。
- shared `sessionConfigStateSchema.agentBackend` 增可选 `configOptions/availableModes/
modeId/reasoningEffort/thoughtLevel`；`switchModelConfig` payload 增可选
  `agentBackendThoughtLevel`、`agentBackendMode`（ZCode 词表 id）；
  `createSessionRequestedConfigSchema.agentBackend` 增可选 `reasoningEffort/thoughtLevel/mode`
  （草稿创建期事实）。
- shared acp-agent-catalog 增 `ACP_ZCODE_MODE_TO_AGENT_MODE` 映射与
  `resolveAcpAgentMode(zcodeMode, availableModes)` helper；`ACP_REASONING_EFFORT_FLAGS`
  按 agentInfo.name 登记启动 flag（qoder-cli → `--reasoning-effort`）与合法取值
  （auto/none/low/medium/high/xhigh/max/ultracode，实测枚举）。

### 18.3 CLI 链路

- runtime 持有 configOptions/modes/models 三态（models 带 source 标记）；
  `config_options` bridge 事件与 newSession/loadSession 响应统一写入；变化经
  `AcpBackendConfigChanged` 投影到 `config.agentBackend`（种子同 §16 规则：事件未触碰才填）。
- `switchModel` 按 source 选 set_model / set_config_option(model)；清单校验同 §16。
- 新增 `switchThoughtLevel(value)`：有 thought_level option → set_config_option 即时生效；
  否则按 §19 重启。新增 `setZCodeMode(zcodeMode)`：映射→set_mode/set_config_option(mode)；
  映射缺失 → 可读拒绝。
- probeModels（§15.2）同 models 回退规则，Kimi 草稿模型选择可用。
- 投影：`AcpBackendConfigChanged` reducer 合并 config.agentBackend 对应字段；
  冷恢复重放复原；UI 只读投影，不回写草稿。

### 18.4 UI

- 新增 `V4ComposerAcpThoughtSelect`：选项 = thought_level configOption.options 或
  effort flag 合法取值；当前值 = 投影 thoughtLevel/reasoningEffort；草稿期写草稿配置，
  会话态经 switchModelConfig(agentBackendThoughtLevel) 提交。
- ACP 会话模式菜单：ZCode 词表渲染，按投影 availableModes 禁用缺失映射；
  会话态经 switchModelConfig(agentBackendMode)；草稿期写草稿 mode 字段（创建期 set_mode）。
- Kimi 模型选择复用既有 `V4ComposerAcpModelSelect`（探测回退后自然可用）。

### 18.5 验收（续 §17.5）

19. Kimi 预置可见可选；草稿模型清单来自 configOptions；发送链路通；会话内切模型生效。
20. Kimi 思考选择 off/on/max 会话内即时生效（set_config_option），投影回显。
21. ACP 模式菜单为 ZCode 词表；Qoder 的 plan 禁用；切 build/guarded/yolo 经 set_mode 生效并回显。
22. 原生会话模式菜单与模型簇行为不变。

## 19. Qoder 思考程度会话内切换（restart + loadSession）

背景：Qoder ACP 不暴露 thought_level（§18 实测），唯一杠杆是启动参数
`--reasoning-effort`。用户选定「会话内切换（重启+resume）」口径。

### 19.1 产品规则与边界

- 仅 idle（无运行轮、无 pending 交互）允许切换；运行中 → 可读拒绝（不排队不抢占）。
- 切换 = 以新 effort 重 spawn agent → initialize → `loadSession(acpSessionId)` 续跑；
  回放更新按既有 replaying 守卫丢弃；新连接就绪后才 close 旧连接（失败保留旧连接与旧值）。
- effort 为会话持久事实（entry），resume 时按 entry 重建启动参数；投影回显当前值。
- 仅对 `ACP_REASONING_EFFORT_FLAGS` 登记的 agentInfo.name 生效；未登记 agent 的思考选择器
  只走 thought_level configOption 路径（§18）。

### 19.2 链路

- runtime `switchReasoningEffort(level)`：idle 守卫 → 合法取值校验 → 新 client
  （args + [flag, level]）→ initialize/loadSession → 捕获 models/configOptions →
  旧连接 close → entry 持久化 → `AcpBackendConfigChanged{reasoningEffort}`。
- facade `setAgentBackendReasoningEffort`；switchModelConfig handler 的
  agentBackendThoughtLevel 在无 thought_level option 时委托本路径。
- 创建期：草稿 reasoningEffort 经 createSession config → spawn args（§18.2）。

### 19.3 验收（续 §18.5）

23. Qoder 会话内切思考程度：ACK accepted、agent 进程重启且会话续跑（历史不丢）、
    投影回显新值；运行中切换被可读拒绝；resume 后 effort 保持。

## 20. ACP registry 版本显示与升级 + 预置按 registry 分发（OpenIdea/Zed 同源）

背景：用户反馈「Claude 预置不能用」与「接入的 ACP 看不到对应版本、希望用最新版本」。
本机 Claude Code 2.1.327 无原生 ACP 入口，预置命令 `claude-code-acp` 未安装 → ENOENT。
OpenIdea 与 Zed 均消费 ACP 官方 registry（cdn.agentclientprotocol.com/registry/v1/latest/
registry.json）：claude 适配器为 `@agentclientprotocol/claude-agent-acp`（npx 分发），
并带各 agent 最新版本（实测快照：qoder 1.1.92 / kimi-code 2.7.0 / claude-acp 0.109.0）。

### 20.1 产品规则

- 预置启动命令本地缺失时，按 registry 的 npx 分发启动（`npx -y <package> [args]`，
  其中 `<package>` 原样使用 registry 值；当前 registry 的分发包已自带 `@版本`，不再重复拼接；
  win 用 npx.cmd，adapter 对 .cmd 经 shell 启动）。本地存在则优先本地（不强制下载）。
- 设置页「ACP 智能体」每行的主版本徽章统一显示版本：本地已安装且探测到
  `localVersion` 时优先显示本地版本；否则显示 `registryVersion`；两者都无时，已安装
  显示「版本未知」，未安装显示「未安装」。registry 回退不再用「可用」替代版本号。
- 「最新」徽章仅在本地已安装、探测到 `localVersion`，且 `localVersion` 与
  `registryVersion` 不一致时显示；同版本只保留主版本徽章，不显示「最新」或「升级」。
  registry 回退时主徽章已显示 registry 版本，也不重复显示「最新」。
- 本地已安装且版本不一致，或启动配置缺失但有升级通道时显示「升级/安装」按钮，
  经确认对话框展示将执行的命令后由 Host spawn 执行，输出回传 toast。
- 升级通道：qoder/opencode 用本地命令的 update/upgrade 子命令；claude-code/gemini/codex/kimi
  用 npm install -g <registry 包>@<registryVer>，其中 Kimi 包为 `@moonshot-ai/kimi-code`；
  pi 用 npm install -g 同时安装 `pi-acp@<registryVer>` 与 `@earendil-works/pi-coding-agent@latest`。
  Kimi 本地 `kimi upgrade` 是交互式命令，且部分安装布局会拒绝自升级并退出非零，Host 的
  非交互 spawn 不调用该命令；自定义条目按命令 basename 匹配 registry，命中 qodercli 等
  已知通道时同样可升级。
- 升级/安装子进程与 ACP 启动子进程使用同一真实 home 解析；dev 隔离下不得把 qodercli
  等外部 agent 更新到 devHome，避免注册命令仍指向真实 home 的旧版本。
- registry 拉取失败回退磁盘缓存（TTL 1h），绝不阻断启动/选择/注册列表；版本徽章缺席不报错。
- npx 首启需下载包：CLI 探针超时放宽到 90s，Host RPC 120s。

### 20.2 链路

- services `acpRegistry.ts`：registry 拉取/缓存/解析、PRESET_REGISTRY_ID 映射
  （claude-code→claude-acp、kimi→kimi-code、codex→codex-acp、pi→pi-acp）、
  registryNpxLaunch（支持 Pi 适配器与本体同时分发）、localCommandExists、compareVersions、
  upgradeCommandFor。
- `resolveAcpAgentBackend`：本地缺失 → registry npx 回退；两者皆无 → undefined（上游可读拒绝）。
- CLI `acp/probeAgentInfo`（initialize only）+ `acp/probeModels` 增 agentName/agentVersion。
- Host `listAcpAgentVersions` / `upgradeAcpAgent`（IZCodeAgentService 可选方法，generic RPC 自动暴露）。
- UI `AcpAgentsSection`：版本徽章 + 升级按钮 + 确认对话框；版本加载失败不阻断注册列表。

### 20.3 验收（续 §18.5）

24. 设置页 ACP 行显示本地版本与 registry 最新版本；Qoder 1.1.87 vs 1.1.92 显示升级按钮。
25. Claude 预置在本机无适配器时经 registry npx 启动，版本行显示「可用」和 registry
    版本，不显示安装按钮；测试连接/发送链路通（首启含下载）。
26. 升级按钮经确认后执行命令并刷新版本；registry 离线时页面仍可用（仅缺版本徽章）。
27. 设置页内置列表包含 Codex CLI 与 Pi；Host 分别解析到 `codex-acp` / `pi-acp`，
    registry id 为 `codex-acp` / `pi-acp`。Pi 的 registry 启动参数同时提供适配器与 Pi 本体，
    安装/升级命令也覆盖两者；已配置凭据时测试连接与发送链路可用。
28. OpenCode 本地版本与 registry 版本相同时，只显示主版本，不显示「最新」或「升级」；
    Codex/Pi 行使用真实 Host registry 解析结果验证，不只依赖 UI fixture。
29. Kimi 升级使用 `npm install -g @moonshot-ai/kimi-code@<registryVer>`，不再调用会因
    安装布局不支持而失败的 `kimi upgrade`；在隔离 npm prefix 中验证安装命令与升级后版本。

## 21. 智能体菜单改名与启停开关

背景：用户要求设置菜单不叫「ACP 智能体」而叫「智能体」；每个智能体加启用开关；
关闭后新建会话的后端候选不再显示该智能体，但已创建会话仍要回显后端标识且运行不受影响。

### 21.1 产品规则

- 设置导航与分区标题统一「智能体」（en Agents，其余语种同步）；i18n key 仍为
  `settings.acp.title`（key 不改名，避免冻结面 churn）。
- 每行（内置 + 自定义）渲染启用 Switch；状态持久化在 `~/.zcode/v2/acp-agents.json`
  的 `disabledAgentIds`（additive optional，缺席 = 全启用，旧文件兼容）。
- 停用只影响**新建会话**：草稿后端选择器隐藏停用项；createSession Host 门禁对停用
  id 可读拒绝（「已停用，请在设置 → 智能体中启用后重试」）。
- **已创建会话不受影响**：回显读投影 `config.agentBackend`（创建期事实），运行/模型
  探测/升级仍经 `resolveAcpAgentBackend`（不查停用名单）。
- 草稿已选中某智能体后被停用：触发器仍回显名称（不退化裸 id），但候选菜单隐藏；
  发送被 Host 门禁可读拒绝。
- 删除自定义条目时同步清理其停用记录；保存条目保留停用名单（锁内读改写）。

### 21.2 链路

- shared `acpAgentsFileSchema.disabledAgentIds`；services `listDisabledAcpAgentIds` /
  `setAcpAgentEnabled`（withFileLock 读改写）；`IZCodeAgentService` 增可选方法
  `listAcpAgentDisabledIds` / `setAcpAgentEnabled`（generic RPC 自动暴露，旧 Host 缺席按全启用）。
- `listAcpAgentVersions` 行增 `enabled`；UI 版本行类型在本模块 contract 同形声明。
- UI `AcpAgentsSection` 行首 Switch（`acp-agent-enabled-switch`）；
  `V4ComposerBackendSwitch` 展开时拉停用名单过滤候选。

### 21.3 验收（续 §20.3）

27. 设置导航与分区标题为「智能体」；每行 Switch 可切换且持久化（刷新后保持）。
28. 停用 Kimi 后新建会话后端菜单无 Kimi；已创建 Kimi 会话仍回显后端标识且可继续发送。
29. 草稿选中停用智能体发送 → 可读拒绝提示启用路径；重新启用后恢复可选。

## 22. ACP 子智能体（所有来源）

### 22.1 产品规则

- 自定义用户/项目、内置和插件子智能体都可选择「原生」或已注册的 ACP 后端；选中 ACP 后继续选择该 agent 的模型。
- ACP 子智能体真正启动独立 ACP 子会话，ACP 模型完全替代原生 provider/model/reasoning；不再创建原生 `AgentRuntime`。
- ACP 与原生配置可以并存保存，ACP 在场时执行优先；清除 ACP 后恢复原生配置，避免切换后端丢失原模型选择。
- ACP 父会话不提供原生 `Agent` 工具；一期仅通过专用 MCP server `zcode_subagents` 开放 `list_subagents` 与同步 `run_subagent`，且只接受 Host 当前快照中已配置 ACP 后端的子智能体。MCP 是受控委派入口，不是绕过：backend、cwd、session、workspace 与 trace 全部由 Host 绑定，客户端不能指定启动命令或原生 child。
- ACP 父会话的 MCP 委派仅支持同步一次性执行；不开放后台、SendMessage、原生子智能体或递归。ACP child 的 `newSession/loadSession` 始终不注入该 MCP server。child 自身 ACP 权限继续经父会话 broker 返回，委派动作不额外增加父级审批。原生 tools/skills/MCP/maxTurns 不作为 ACP 子会话的安全边界。
- 远端项目使用目标 Host 的 ACP 注册表；远端「用户」在当前 source-settings 边界不提供 ACP 目录时显示不可用，不回退本机 Host。

### 22.2 配置与持久化

- 共享 `AcpSubagentBackendSelection = { kind: "acp"; backendId; modelId? }`，加入 `SubAgentConfig`、`AgentSummary` 与 strict `agentProfileSchema`。
- 自定义 Markdown 使用独立 frontmatter `acpAgentId` / `acpModelId`，与现有 `model` / `thoughtLevel` 并存；编辑其他字段不得丢失 ACP 配置。
- `agents-state.json` additive 增加 `builtInAcpOverrides` / `pluginAgentAcpOverrides`，键沿用现有稳定 agent id；旧文件缺字段按空覆盖。
- `subagents/readRuntimeConfig` 的 ready 快照增加 Host 已解析的 `acpBackends`（command/args/env/displayName/id），仅走可信 CLI stdio；Core profile 只持有 backendId/modelId，不接触启动命令。快照覆盖全部已启用的内置/自定义 ACP，以及 profile/override 引用的后端，供工作流步骤临时选择；停用或无法解析的后端不进入快照，子会话启动时 fail closed。

### 22.3 运行时链路

```text
父轮固定 AgentProfile(backendId/modelId)
  -> Core 在原生 off-peak/model/MCP 装配前分支
  -> neutral AcpChildExecutor（bootstrap 注入）
  -> Host 快照中的受控 ACP launch config
  -> AcpSessionRuntime.start
  -> 持久化 child session / ACP entry
  -> onSessionReady -> SubagentSpawned
  -> ACP prompt -> child transcript + parent tool mirror
  -> TurnComplete/TurnError -> runner 收口与后台通知
```

- `AcpSessionRuntime` 仍是每个 ACP child 的唯一 owner；runner 继续负责任务 registry、metadata、前后台、停止、SendMessage 与输出文件。
- ACP 协议没有独立 system prompt 字段，executor 首轮把 `AgentProfile.systemPrompt` 与任务正文组合后发送；runner metadata 与父侧报告仍保留原始任务正文。
- 权限与 provider headers 经 `deriveChildClientPorts` 路由回父会话，保留 subagent origin；外部 ACP 权限不足时 fail closed，不伪造原生 Explore allowlist。
- 取消顺序为 `AbortSignal -> ACP cancel -> 等待终态 -> close 兜底`；迟到事件不得进入新执行。
- active turn 的 SendMessage 明确拒绝；terminal 后按同一 childSessionId 恢复，agent 支持时 `loadSession`，否则复用 ZCode transcript 并新建外部 session。
- ACP 原文进入 child transcript；父会话只接收既有 subagent 摘要/工具镜像，不复制第二份队列或状态。
- ACP 父会话新增窄委派链：`createAcpApp` 仅为顶层父会话创建私有 pipe/token broker 与 stdio MCP server → 外部 ACP agent 调用 `list_subagents/run_subagent` → broker 校验 token/session/current turn → `AcpParentSubagentPort` 复用 `createExploreSubagentPort` 与 `AcpChildExecutor` → 同步返回最终报告。每个父 turn 首次调用时固定 Host snapshot；父取消/关闭先取消 active child 并等待 runner 收口，再关闭 broker/runtime。冷恢复不恢复 running child，也不把 MCP server 注入 ACP child。一期不开放 child 侧栏观察、后台任务或 SendMessage。
- broker 的请求读取与空闲连接等待保持 30 秒；`run_subagent` 的同步 child 执行上限为 30 分钟，避免把首次安装、模型启动或多轮工具 CR 误判为取消。父取消、关闭和 child 自身终态仍优先于该上限。
- ACP child 的 spawn/initialize/运行错误保留最内层原始 message 并通过 MCP 返回父模型；不得用 `ACP connection closed` 或 `Explore subagent failed` wrapper 覆盖可诊断原因。
- `createZCodeApp` 是 ACP 会话的统一创建入口；ACP 分支必须在 Provider Registry 门禁之前解析与原生分支相同的默认 `loggerFactory`，并显式传给 `createAcpApp`。Protocol/Desktop/Web 未显式注入时不得因缺 logger 静默跳过 `zcode_subagents` broker；只有 Host 未提供子智能体快照时才不注入，logger 初始化失败必须终止创建并向上冒泡，不得静默降级。

### 22.4 UI

- 所有子智能体行与自定义表单复用 ACP 后端/模型选择器；ACP 模式隐藏原生模型与 reasoning 控件，但保留其草稿值。
- 内置/插件行即时保存 ACP override；自定义表单随 Markdown 保存。候选、模型探测、启停状态与保存服务必须来自同一 target scope。
- 后端与模型菜单共用互斥 picker；Radix 的 `(picker, open)` 必须显式映射为 `open ? picker : null`，选中或关闭后不得残留遮罩。
- 模型探测复用 `useAcpAgentModels`，按 workspace identity + backend id 去重；失败可重试，不把 ACP modelId 编码成原生 ModelSelection。

### 22.5 验收（续 §21.3）

30. 自定义、内置、插件子智能体均能选择 ACP 后端和模型；刷新/冷启动后回显一致。
31. ACP 子智能体由父 Agent 真实启动，外部 agent 收到 prompt，最终报告/usage/工具镜像回到父会话；无原生 model request。
32. ACP 与原生配置并存保存；清除 ACP 后恢复原生模型，旧配置与旧 state 文件保持兼容。
33. 停止、失败、后台完成与 terminal SendMessage 恢复均只产生一个终态；active SendMessage 明确拒绝。
34. ACP 父会话无原生 Agent 工具；专用 MCP 仅列出/运行 ACP-backed 子智能体，拒绝原生 child、后台、递归与客户端指定 backend/cwd/session；ACP child 不注入 MCP，远端 scope 不回退本机候选。
35. Qoder ACP 父会话通过 `zcode_subagents` 同步调用 Claude ACP 子智能体完成 CR：真实创建 child、使用所选模型、报告返回父会话；父取消/关闭只产生一个 child 终态，冷恢复不重复启动，权限 origin 保持子智能体。
36. Protocol 调用方未显式传 `loggerFactory` 时，`createZCodeApp` 创建的 ACP 父会话仍在 `newSession/loadSession` 中注入 `zcode_subagents`；ACP child 继续不注入。
37. `run_subagent` 超过 30 秒但仍在正常执行时不被 broker 取消；父取消/关闭仍立即取消 child，30 分钟上限到时返回可读超时。

## 23. 后端选择态可辨识（紧凑工具栏悬停）

### 23.1 产品规则

- `V4ComposerBackendSwitch` 的悬停提示直接显示当前后端名称；原生选择显示「ZCode 原生」，ACP 选择显示注册表 `displayName`，目录尚未返回或条目已删除时回退当前 id。
- 触发器的无障碍名称同时包含操作说明与当前后端名称，不能只暴露通用的「选择智能体」（该文案原名「选择会话后端」，2026-12-15 随产品名词统一改名；本文的「后端」指同一个概念）。
- 工具栏紧凑态可以隐藏可见文字与下箭头，但不能丢失当前身份；菜单打开时继续抑制悬停提示，避免与下拉内容重叠。
- 仅改变展示投影：候选过滤、启停门禁、草稿/子智能体配置写入、createSession 提交与既有会话只读标识均不变。

### 23.2 验收（续 §22.5）

36. 新建任务选择内置或自定义 ACP 智能体后，将工具栏收窄到图标态，悬停触发器显示所选智能体名称；切回原生后显示原生名称。
37. 自定义条目尚未加载或已删除时，悬停提示回退当前 id；停用但已选中的条目仍显示原名称，不因候选过滤退化成空白。
38. 键盘聚焦触发器时无障碍名称包含当前选择；菜单打开时不显示悬停提示，关闭后恢复，且不改变草稿或子智能体配置。

## 24. 默认智能体（新会话预选）

### 24.1 产品规则

- 注册表新增 `defaultAgent`（`~/.zcode/v2/acp-agents.json`）双分支结构：`kind: "native"`（可选 `modelSelection` = 原生模型 + reasoningLevel）与 `kind: "acp"`（`agentBackendId` + 可选 `modelId`/`thoughtLevel`）；缺席 = 无默认（新会话保持现状）。设置页「智能体」分区新增「默认智能体」一栏（`AcpDefaultAgentConfig`）：智能体/模型/思考程度三连选，native 与 acp 两种后端都可选模型与思考程度，每个字段悬停显示提示；切后端清空模型/思考（与草稿 §15.3 一致），同一时刻至多一个默认。
- native 分支模型选「跟随 Recent」（或缺席 `modelSelection`）= 不覆盖新会话模型（保持 Recent/首可用行为）；acp 分支 `modelId` 缺席 = Agent 默认模型。可用性由创建期校验，读取端不设词表。
- 新任务草稿打开时按默认配置预填：acp 分支预填后端+模型+思考三元组（一次写入，含 prewarm 重建）；native 分支预填 `modelSelection`。仅预填不锁定：以「本次打开时的初始配置」为基准，用户改选后不覆盖，下一个新草稿仍按默认预填。
- 预填前校验 acp 后端可用性：候选不存在（已删除）或处于停用名单（§21）时不预填，回落原生；停用期间默认配置保留，重新启用即恢复预填。
- 删除默认条目时联动清除默认配置（仅 acp 分支命中 backendId）；保存其他条目、启停切换不影响已有默认。设置前 Host 校验 acp 后端候选存在，未知 id 可读拒绝（fail-fast）。
- 默认配置栏的模型/思考候选：native 来自 workspace 路由的 ModelSelectionView（复用子智能体的 `ModelConfigSelect`/`SubagentReasoningField` 与目录状态口径），acp 来自模型探测（§15.2）；无 workspace 上下文时仅显示后端选择。旧 Host 缺 `getDefaultAcpAgent`/`setDefaultAcpAgent` 方法时按无默认处理：不渲染配置栏，新会话不预填。默认读取失败（离线）同样按无默认处理，不阻断草稿初始化。
- native 分支已配置模型时，模型旁提供「测试可用性」：点击对当前 `modelSelection` 调用 Provider 正式连通性测试（与模型供应商设置同一条 `testModelConnectivity`），pending/成功/失败结果用 toast 呈现；测试走本机 Host，远程 workspace 改用 Host 解析的对话目录作为 cwd，不把远端路径交给本机；「跟随 Recent」或未配置模型时不可测试。候选下拉值的编码必须与候选构造一致（`encodeCustomModelValue`），否则会显示原始 provider/model 并误判模型不可用、隐藏思考程度。

### 24.2 验收

1. 设置页「默认智能体」栏选「ZCode 原生」仍可继续选原生模型与思考程度（含「跟随 Recent」项），悬停有提示；选 ACP 后端出现该后端的模型/思考候选。
2. 配置默认（原生或 ACP，含模型与思考程度）后新建会话，composer 按默认预填；手动改选只影响当前草稿，再新建仍按默认预填。
3. native 选「跟随 Recent」或未配模型时，新会话模型保持既有 Recent/首可用行为。
4. 默认 acp 后端停用后新建会话回落原生；重新启用后新草稿恢复预填；删除默认的自定义条目后默认配置清除；未知后端 id 设默认被可读拒绝。
5. native 配置模型后触发器显示模型名而不是 providerId；模型支持思考档位时同栏出现思考程度控件且可保存。
6. native 配置模型后点「测试可用性」：可用时提示成功，不可用时提示失败原因；未配置模型（跟随 Recent）时按钮不可用。
