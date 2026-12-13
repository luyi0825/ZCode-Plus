// ============================================================
// send_to_bot Tool - 给另一个 Agent Bot 发邮件
// ============================================================
// 入参与 Host 响应直接复用 shared 的定义：CLI 只负责转交，形状由 Host 与 App 共用的那份 schema 决定。

import { agentBotToolSendInputSchema, agentBotToolResponseSchema } from "@zcode/shared";
import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const SEND_TO_BOT_TOOL_NAME = "send_to_bot";

// 工具声明与权限服务的放行分支共用；各写一份字面量时，改名会让放行静默失配。
export const SEND_TO_BOT_PERMISSION_NAME = "agent_bot.mail.send";

export const SendToBotInputSchema = agentBotToolSendInputSchema;
export type SendToBotInput = z.infer<typeof SendToBotInputSchema>;
export const SendToBotInputJsonSchema = toToolJsonSchema(SendToBotInputSchema);

// 失败形（ok: false）由 handler 转成工具失败，不会作为成功 output 出现；这里保留完整响应形状，避免与 Host 的契约各写一份。
export const SendToBotOutputSchema = agentBotToolResponseSchema;
export type SendToBotOutput = z.infer<typeof SendToBotOutputSchema>;
export const SendToBotOutputJsonSchema = toToolJsonSchema(SendToBotOutputSchema);
