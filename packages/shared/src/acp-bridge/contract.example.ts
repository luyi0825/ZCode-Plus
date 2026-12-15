/**
 * acp-bridge-protocol 标准调用示例：接收方对套接字上一行 JSON 的校验方式。
 */
import { acpBridgeConnectSchema, acpBridgeRequestSchema } from "./index.js";

/** 返回解析后的消息；不是合法的 connect 或请求时返回 undefined，由调用方丢弃。 */
export function parseAcpBridgeLine(line: string): unknown {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return undefined;
  }
  // 首条消息必须是带令牌的 connect；之后的消息按请求形状校验，params 由 Host 的 ACP bridge 逐方法校验。
  const accepted =
    acpBridgeConnectSchema.safeParse(message).success ||
    acpBridgeRequestSchema.safeParse(message).success;
  return accepted ? message : undefined;
}
