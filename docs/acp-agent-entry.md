# ACP Agent 入口（外部 ACP 客户端驱动 ZCode 会话，桌面实时展示）

对应第一步范围；最后更新：2026-12-15。方向与 [ACP Agent Backend](acp-agent-backend.md) 相反：
本功能里 ZCode 是 agent，外部工具（Zed、OpenIdea 等）是 ACP 客户端。

## 1. 产品规则

- 外部 ACP 客户端以 `zcode acp` 为 agent 启动命令；它对外讲 ACP v1（stdio NDJSON）。
- 会话由**正在运行的 ZCode 桌面应用**创建并执行，在任务列表和对话视图里实时展示，
  与用户手动创建的会话走同一条显示通道。`zcode acp` 只负责在客户端与应用之间传话。
- ZCode 需要一条消息才能创建会话，所以 `session/new` 只分配一个 ACP 会话编号；
  该会话的第一条 `session/prompt` 到达时才在 ZCode 中创建会话，并记下两个编号的对应关系。
- 应用未运行时，`zcode acp` 的请求返回明确错误（提示先打开 ZCode），不回退为后台独立执行。
- 经本入口发出的输入带来源 `acpClient`，界面显示「来自 ACP 客户端」。来源由 Host 注入，
  renderer、手机和 relay 发来的同名来源一律拒绝（与 `extension` 来源同规则）。
- 新会话的权限模式为 `build`（与 App Control 新建会话一致）。需要确认的操作显示在 ZCode 界面里，
  客户端侧等待，直到该轮结束。
- 第一步支持：`initialize`、`session/new`、`session/load`、`session/prompt`、`session/cancel`、
  `session/set_model`；内容更新包含正文、思考和工具调用。
- 第一步不支持（显式不声明能力）：`session/set_mode`、`session/set_config_option`、图片与其它
  多媒体、客户端下发的 MCP、权限请求转发到客户端、历史回放（由客户端自行保存）。
- 第一步限制：`session/new` 的 `cwd` 必须属于一个未删除的本地项目（等于某个 root 或位于其下），
  否则返回错误并提示先在 ZCode 中添加该项目。会话的执行目录取项目的主目录。

## 2. 状态所有者与依赖方向

```
Zed / OpenIdea ──stdio ACP──▶ zcode acp（CLI 进程，由客户端启动）
                                  │ 回环 TCP + 令牌（换行分隔 JSON）
Electron Main ──鉴权、转发，不存业务状态──▶ MessageChannelMain
                                  │
Window Host ── ACP bridge（每连接一个）──▶ App Control 客户端类（bindClient）
                                  │                 └──▶ ZCodeAgent 服务 ──▶ CLI app-server（会话 owner）
                                  └── 会话订阅（observeAppConversation）──▶ 同一事件源
```

| 状态                | 唯一所有者                            | 说明                                                                 |
| ------------------- | ------------------------------------- | -------------------------------------------------------------------- |
| 会话事实与任务列表  | CLI 会话库 / Host 任务索引            | 不变，见 session-management 约定；本功能不新增存储                   |
| 入口地址与令牌      | Electron Main                         | 文件 `{dataBaseDir}/.zcode/v2/acp-bridge.json`，启动时写入，退出时删除 |
| 外部连接的绑定与订阅 | Window Host 的 ACP bridge             | 每连接一个 `connectionId` 与 `AbortController`，连接关闭即全部释放   |
| 已推送给客户端的行  | Host bridge（按连接、按会话）         | 只用于增量推送，断开即丢弃                                           |
| 已发送给客户端的内容 | `zcode acp` 进程内存                  | 断开即丢弃                                                           |
| ACP 会话编号 ↔ ZCode 会话 ID | `zcode acp`（写入 `{dataBaseDir}/.zcode/v2/acp-bridge-sessions.json`） | 供 `zcode acp` 重启后 `session/load` 找回会话；应用不读取它     |

- 依赖方向：`apps/zcode-cli/packages/adapters` 的 `acp-agent-entry`（ACP 服务、套接字客户端、纯翻译函数）→
  `@zcode/shared` 的 `acp-bridge-protocol`（入口协议 schema）与 ACP SDK；`packages/services` 的
  `createAcpBridge`（bridge 处理逻辑）→ App Control 既有能力；`packages/desktop` 的 `desktop-acp-bridge`
  只做套接字、端口转发与装配。
- Main 不解析业务请求内容，只校验令牌并在套接字与 `MessagePortMain` 之间双向转发 JSON。

## 3. 接口

### 3.1 入口文件

`{dataBaseDir}/.zcode/v2/acp-bridge.json`：`{ "port": number, "token": string }`。
`dataBaseDir` 的解析规则与 CLI 一致：`ZCODE_DATA_BASE_DIR` 优先，否则用户主目录。
令牌为 32 字节随机数的十六进制，每次应用启动重新生成。

### 3.2 套接字协议

回环 TCP（`127.0.0.1`），一行一条 JSON。首条必须是
`{"type":"connect","token":"…"}`；令牌不符时返回错误并关闭连接。

客户端 → 应用（请求）：

| method          | params                                   | result                                                 |
| --------------- | ---------------------------------------- | ------------------------------------------------------ |
| `newSession`    | `cwd`、`text`、`model?`                  | `sessionId`                                             |
| `sendText`      | `sessionId`、`text`、`model?`            | `{}`                                                    |
| `cancel`        | `sessionId`                              | `{}`                                                    |
| `loadSession`   | `sessionId`                              | `{}`；只确认会话在 ZCode 中存在，不推送更新      |
| `listModels`    | 无                                      | `{ models: [{ modelId: "providerId/modelId", name }], currentModelId }` |

应用 → 客户端（通知）：

| method       | params                                                                       |
| ------------ | ---------------------------------------------------------------------------- |
| `rows`       | `sessionId`、`rows`（本轮新增或状态变化的行：正文、思考、工具调用）           |
| `text`       | `sessionId`、`rowId`、`append`（流式文本追加）                                |
| `turn`       | `sessionId`、`state`（`running` / `completed` / `interrupted` / `failed`）    |
| `invalidated` | `sessionId`、`reason`（订阅失效：会话 owner 重启或断连）                      |

`model` 取值即 `listModels` 返回的 `modelId`；省略时使用应用的默认模型。

### 3.3 Host 消息与来源类型（additive）

- `HostMessageTypes.AttachAcpBridgePort`：Main → window Host，携带一个 `MessagePortMain`，
  Host 在该端口上处理 3.2 的请求与通知。
- `conversationInputSourceSchema` 增加 `{ kind: "acpClient" }`。

## 4. 事件顺序

```
客户端            zcode acp                 Main                Host bridge                    CLI app-server
 │ prompt（该会话的首条消息）│                      │                      │                               │
 │──────────────────────▶│──connect(token)─────▶│                      │                               │
 │                      │──newSession──────────▶│──转发────────────────▶│ bindClient                    │
 │                      │                      │                      │ createSession(project,text) ─▶│ 建会话并执行首轮
 │                      │                      │                      │◀── 会话事件（现有通道）────────│
 │                      │◀──result{sessionId}───│◀─────────────────────│                               │
 │                      │◀──rows / text / turn─│◀─────────────────────│（订阅从创建后开始）            │
 │◀─sessionUpdate───────│                      │                      │                               │
 │                      │                      │                      │ ZCode 界面同时实时显示          │
```

- **幂等**：`zcode acp` 为每个逻辑请求生成 `requestId`，重试沿用同一个；Host 侧沿用 App Control
  的 `commandId` 派生规则（`callerId + requestId`），重复请求不会重复建会话或重复发送。
- **首条消息**：`prompt` 发现会话还没有 ZCode 会话 ID 时，先经 `newSession` 创建并记录对应关系，
  再等待这一轮结束。Host 可能在应答之前就开始推送这一轮的内容，这些内容先缓存，对应关系建立后补发。
- **迟到结果**：通知只对当前连接、当前已登记的会话生效；`zcode acp` 收到未知会话的通知时缓存或丢弃。
  `invalidated` 与连接断开都会结束该会话待处理的 `prompt`（按 `cancelled` 返回）。
- **一轮的边界**：`sendText` / `newSession` 成功后，到收到该会话 `turn` 的终态
  （`completed` / `interrupted` / `failed`）为止。期间到达的 `rows`、`text` 都归属这一轮。
  轮执行失败时，`zcode acp` 先把失败说明作为一条消息发给客户端，再按 `end_turn` 结束。
- **发送失败**：`sendText` / `newSession` 被应用拒绝（例如文件夹不是 ZCode 项目）时，原因同样作为
  一条消息写进对话，客户端一定能看到；`session/new`、`session/load` 失败则以错误应答报告，原因放在应答的 data 中。
- **取消**：本仓库所用 ACP SDK 版本的 `session/cancel` 带有要取消的会话编号；`zcode acp` 据此找到
  ZCode 会话并调用 `cancel`，Host 用当前观察到的 `executionId` 调 `interruptSession`；轮以 `interrupted` 结束。
- **恢复**：`session/load` 不回放历史，也不订阅；下一次发送时 Host 才开始跟随该会话的这一轮。
- **断开**：套接字关闭 → Main 关闭端口 → Host 的 `AbortController` 中止全部订阅。

## 5. 安全边界

- 套接字只监听回环地址；令牌不符立即关闭。能读取该用户数据目录的本机进程视为同一信任域。
- Host 只接受 Main 转来的端口；`acpClient` 来源与 `extension` 来源一样，来自 renderer、手机或
  relay 的命令一律拒绝。

## 6. 验收场景

1. 应用运行时，在 Zed 中对已是 ZCode 项目的文件夹发送一条消息：ZCode 任务列表出现该会话并显示
   运行中；对话视图实时显示带「来自 ACP 客户端」标记的提问和逐字生成的回复；Zed 侧收到正文、
   工具调用和轮结束。
2. 同一会话再次发送：Zed 侧继续收到增量内容，ZCode 中追加显示。
3. 在 Zed 中取消：ZCode 中该轮停止，Zed 侧的 `prompt` 以 `cancelled` 返回。
4. 应用未运行：`session/new` 返回错误，提示先打开 ZCode。
5. `cwd` 不属于任何 ZCode 项目：`session/new` 返回错误，提示先添加项目。
6. Zed 侧切换模型后发送：ZCode 中该轮使用所选模型。

## 7. 后续步骤（不在第一步范围）

- 任意文件夹直接建会话（不要求先建项目）。
- `session/set_mode`、思考程度切换；图片与客户端 MCP。
- 把权限确认转发到 ACP 客户端。
- 逐字流式的思考与工具输出；长轮次中滚出窗口的行的终态补齐。
