/**
 * acp-bridge-protocol 对外契约（纯类型）：`zcode acp` ↔ Electron Main ↔ Window Host 之间的消息形状。
 * 字段与校验规则由 ./index.ts 的 schema 定义；所有权与事件顺序见 docs/acp-agent-entry.md。
 */
export type {
  AcpBridgeEndpointFile,
  AcpBridgeMethod,
  AcpBridgeNotification,
  AcpBridgeResponse,
  AcpBridgeResults,
  AcpBridgeRow,
  AcpBridgeTurnState,
} from "./index.js";
