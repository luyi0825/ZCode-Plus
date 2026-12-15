# acp-agent-entry

`zcode acp` 的实现：对外是 ACP v1 agent（stdio），对内把请求转给正在运行的 ZCode 桌面应用，
由应用创建并执行会话（docs/acp-agent-entry.md）。本模块只做编号对应、请求转发和内容翻译，
不执行任何会话逻辑。方向与 acp-agent-bridge 相反：那里外部 agent 是 ZCode 的后端，这里 ZCode 是客户端的 agent。

不变量：

- **本进程不持有会话事实**：ACP 会话 ID 是本进程生成的编号，ZCode 会话 ID 由应用分配；
  两者的对应表只为 `session/load` 找回会话而落盘（`{dataBaseDir}/.zcode/v2/acp-bridge-sessions.json`）。
- **应用未运行不降级**：入口文件不存在或连接失败时抛 `AcpBridgeUnavailableError`，
  由 agentServer 翻译成客户端可读的错误；不回退为后台独立执行。
- **连接按需建立**：第一个请求才连接，断开后下一个请求重新连接；连接关闭时待处理的请求全部失败。
- **只发增量**：projection 按会话记录已发送的字符数与工具状态摘要，同一行重复推送时只补发新增部分。
- **只依赖 `@zcode/shared` 与 ACP SDK**：套接字协议的类型来自 shared 的 acp-bridge，不在本模块重复定义。

与其它模块的交集：桌面 Main 的 `acpBridgeEndpoint` 负责令牌校验与转发，Window Host 的
`createAcpBridge`（packages/services）负责会话操作，均不在本模块内。

回归测试：`pnpm --filter @zcode/adapters exec vitest run tests/acp-entry`
（内容翻译的纯函数用例 + 用内存流驱动 agentServer 的协议用例，不连接真实应用）。
