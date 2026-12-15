# desktop-acp-bridge

外部 ACP 客户端进入 ZCode 桌面应用的传输层（docs/acp-agent-entry.md §2）：
Main 侧的 `createAcpBridgeEndpoint` 与 Host 侧的 `attachAcpBridgePort`。

不变量：

- **Main 不碰业务**：只监听回环地址、校验令牌、在套接字与 `MessagePortMain` 之间双向转发 JSON；
  不解析请求内容，不保存任何会话状态。
- **令牌每次启动重新生成**：写入 `{dataBaseDir}/.zcode/v2/acp-bridge.json`，应用退出时删除；
  令牌不符的连接立即关闭。
- **Host 侧端口只接 ACP bridge**：不向它暴露服务集合，外部进程拿不到任何现成的 RPC 频道。
- **服务未就绪时不排队**：Host 直接关闭端口，Main 随之断开外部连接，由 `zcode acp` 报告应用暂不可用。
- **两侧端口都要启动**：`MessagePortMain` 调用 `start()` 之后才投递消息，Main 与 Host 两侧的端口都必须启动，
  否则应答一直排队、外部连接收不到任何回复。

与其它模块的交集：请求的处理全部在 `packages/services/src/app-control/acpBridge.ts`；
消息形状来自 `packages/shared/src/acp-bridge`。

回归测试：`pnpm test:engineering packages/desktop/test/acpBridgeEndpoint.test.ts`
（用按 Electron 语义实现的假端口验证外部连接能收到 Host 的应答，不启动应用）。
