/**
 * desktop-acp-bridge 对外契约（纯类型）：Main 侧本机入口与 Host 侧端口接线的参数形状。
 * 协议见 @zcode/shared 的 acp-bridge，所有权与事件顺序见 docs/acp-agent-entry.md。
 */
import type { createAcpBridgeEndpoint } from "./endpoint.js";
import type { attachAcpBridgePort } from "./host.js";

/** Main 侧入口：start 之后可以连接；dispose 关闭监听并删除入口文件。 */
export type AcpBridgeEndpoint = ReturnType<typeof createAcpBridgeEndpoint>;

/** Host 侧接线函数的入参：Main 转来的端口、Host 服务集合与 App Control 句柄。 */
export type AttachAcpBridgePortParams = Parameters<typeof attachAcpBridgePort>[0];
