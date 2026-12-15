/**
 * acp-agent-entry 对外契约（纯类型）：`zcode acp` 进程与 ZCode 桌面应用之间的传话。
 * 协议与所有权见 docs/acp-agent-entry.md；实现见同目录的 bridgeClient / agentServer 等。
 */
export type { AcpBridgeClient, AcpBridgeParams } from "./bridgeClient.js";
export type { AcpAgentServerOptions } from "./agentServer.js";
export type { AcpEntryProjection, AcpSessionUpdate } from "./projection.js";
export type { AcpEntrySessionMap } from "./sessionMap.js";
