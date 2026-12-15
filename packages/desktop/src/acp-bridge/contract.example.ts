/**
 * desktop-acp-bridge 标准调用示例：Main 启动入口、Host 接住端口的写法。
 */
import type { MessagePortMain } from "electron";
import { attachAcpBridgePort } from "./host.js";
import { createAcpBridgeEndpoint } from "./endpoint.js";

/** Main：数据目录确定后调用；每个通过令牌校验的连接得到一个通往本地 window Host 的端口。 */
export function exampleStartAcpBridgeEndpoint(params: {
  endpointDir: string;
  attachHostPort: (attachmentId: string) => MessagePortMain;
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
}) {
  const endpoint = createAcpBridgeEndpoint(params);
  void endpoint.start();
  return endpoint;
}

/** Host：收到 AttachAcpBridgePort 消息后调用；服务未就绪时调用方应改为关闭端口。 */
export function exampleAttachAcpBridgePort(
  port: MessagePortMain,
  params: Omit<Parameters<typeof attachAcpBridgePort>[0], "port">,
): void {
  attachAcpBridgePort({ port, ...params });
}
