# acp-bridge-protocol

`zcode acp` 与 ZCode 桌面应用之间那根本机套接字上传输的消息定义（docs/acp-agent-entry.md §3.2）。
协议只有一份定义：Electron Main 用它校验 `connect`，Window Host 的 ACP bridge 用它校验请求，
`zcode acp` 用它读取应答与通知。

不变量：

- **只定义形状，不含行为**：模块里只有 schema 与由其推导的类型，不做 IO，不依赖其它业务模块。
- **新增方法或通知只能加不能改**：旧版 `zcode acp` 与新版应用可能同时存在；给 `method` 加值是兼容的，
  改已有字段的含义不兼容。
- **请求内容不在 Main 校验**：`params` 在 schema 里是 unknown，由 Host 的 ACP bridge 按方法校验，
  Main 只认 `connect` 的令牌。

与其它模块的交集：`apps/zcode-cli/packages/adapters/src/acp-entry` 是这套协议在 CLI 一侧的使用方，
`packages/desktop/src/acp-bridge` 负责传输，`packages/services/src/app-control/acpBridge.ts` 负责处理请求。
