// ACP 入口的套接字协议：`zcode acp` ↔ Electron Main ↔ Window Host（docs/acp-agent-entry.md §3）。
// Main 只校验令牌并转发 JSON；请求内容由 Host 的 ACP bridge 校验。
import { z } from "zod";

/** 入口文件相对于数据根目录（`{dataBaseDir}/.zcode/v2/`）的路径。 */
export const ACP_BRIDGE_ENDPOINT_FILE_NAME = "acp-bridge.json";

export const acpBridgeEndpointFileSchema = z
  .object({
    port: z.number().int().positive(),
    token: z.string().min(1),
  })
  .strict();
export type AcpBridgeEndpointFile = z.infer<typeof acpBridgeEndpointFileSchema>;

/** 客户端连上套接字后发送的第一条消息。 */
export const acpBridgeConnectSchema = z
  .object({
    type: z.literal("connect"),
    token: z.string().min(1),
  })
  .strict();

export const acpBridgeMethods = [
  "newSession",
  "sendText",
  "cancel",
  "loadSession",
  "listModels",
] as const;
export type AcpBridgeMethod = (typeof acpBridgeMethods)[number];

/** 客户端 → 应用：`connect` 之后的消息都是请求。 */
export const acpBridgeRequestSchema = z
  .object({
    id: z.string().min(1),
    method: z.enum(acpBridgeMethods),
    params: z.unknown(),
  })
  .strict();

export const acpBridgeTextRowSchema = z.object({
  rowId: z.number(),
  kind: z.literal("text"),
  text: z.string(),
  state: z.enum(["streaming", "complete", "interrupted", "failed"]),
});
export const acpBridgeReasoningRowSchema = z.object({
  rowId: z.number(),
  kind: z.literal("reasoning"),
  text: z.string(),
  state: z.enum(["streaming", "complete", "interrupted"]),
});
export const acpBridgeToolRowSchema = z.object({
  rowId: z.number(),
  kind: z.literal("tool"),
  toolCallId: z.string(),
  toolName: z.string(),
  status: z.enum(["inputStreaming", "pendingApproval", "running", "success", "error", "cancelled"]),
  inputText: z.string(),
  outputText: z.string().optional(),
  error: z.string().optional(),
});
export const acpBridgeRowSchema = z.discriminatedUnion("kind", [
  acpBridgeTextRowSchema,
  acpBridgeReasoningRowSchema,
  acpBridgeToolRowSchema,
]);
export type AcpBridgeRow = z.infer<typeof acpBridgeRowSchema>;

/** 一轮对话的状态；终态为 completed / interrupted / failed。 */
export const acpBridgeTurnStateSchema = z.enum(["running", "completed", "interrupted", "failed"]);
export type AcpBridgeTurnState = z.infer<typeof acpBridgeTurnStateSchema>;

/** 应用 → 客户端：请求的应答。 */
export const acpBridgeResponseSchema = z.union([
  z.object({ id: z.string(), ok: z.literal(true), result: z.unknown() }),
  z
    .object({
      id: z.string(),
      ok: z.literal(false),
      error: z.object({ code: z.string(), message: z.string() }),
    })
    .strict(),
]);
export type AcpBridgeResponse = z.infer<typeof acpBridgeResponseSchema>;

/** 应用 → 客户端：会话内容更新。 */
export const acpBridgeNotificationSchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("rows"),
    params: z.object({ sessionId: z.string(), rows: z.array(acpBridgeRowSchema) }).strict(),
  }),
  z.object({
    method: z.literal("text"),
    params: z.object({ sessionId: z.string(), rowId: z.number(), append: z.string() }).strict(),
  }),
  z.object({
    method: z.literal("turn"),
    params: z.object({ sessionId: z.string(), state: acpBridgeTurnStateSchema }).strict(),
  }),
  z.object({
    method: z.literal("invalidated"),
    params: z.object({ sessionId: z.string(), reason: z.string() }).strict(),
  }),
]);
export type AcpBridgeNotification = z.infer<typeof acpBridgeNotificationSchema>;

const identifier = z.string().min(1);
const modelId = identifier;
export const acpBridgeNewSessionParamsSchema = z
  .object({
    cwd: identifier,
    text: z.string().min(1),
    model: modelId.optional(),
  })
  .strict();
export const acpBridgeSendTextParamsSchema = z
  .object({
    sessionId: identifier,
    text: z.string().min(1),
    model: modelId.optional(),
  })
  .strict();
export const acpBridgeSessionParamsSchema = z.object({ sessionId: identifier }).strict();
export const acpBridgeResultSchemas = {
  newSession: z.object({ sessionId: identifier }).strict(),
  sendText: z.object({}).strict(),
  cancel: z.object({}).strict(),
  loadSession: z.object({}).strict(),
  listModels: z
    .object({
      models: z.array(z.object({ modelId, name: z.string() }).strict()),
      currentModelId: modelId.nullable(),
    })
    .strict(),
} as const;
export type AcpBridgeResults = {
  [K in keyof typeof acpBridgeResultSchemas]: z.infer<(typeof acpBridgeResultSchemas)[K]>;
};
