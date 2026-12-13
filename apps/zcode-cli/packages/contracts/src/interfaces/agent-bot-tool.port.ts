import type { AgentBotToolRequest, AgentBotToolResponse } from "@zcode/shared";
import type { TraceContext } from "../tracing/tracer.js";

/**
 * send_to_bot 转交 Host 执行的端口。请求只含当前会话 id 与模型给的邮件内容：
 * 发件的 bot 与会话由 Host 按 sessionId 确定，端口不接受模型自报的身份。
 */
export interface AgentBotToolPort {
  send(
    request: AgentBotToolRequest,
    context: { signal: AbortSignal; trace?: TraceContext },
  ): Promise<AgentBotToolResponse>;
}
