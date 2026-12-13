import type { AgentBotToolPort } from "@zcode/contracts";
import { agentBotToolResponseSchema, zcodeProtocolMethods } from "@zcode/shared";
import {
  protocolTraceFromTraceContext,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

// Host 侧发送只做门禁与落盘，回信是之后的另一次唤醒；与渠道回复同款预算。
const SEND_TIMEOUT_MS = 60_000;

export function createProtocolAgentBotToolPort(
  context: ZCodeProtocolAgentServerContext,
): AgentBotToolPort {
  return {
    async send(request, options) {
      options.signal.throwIfAborted();
      return context.requestClient(
        zcodeProtocolMethods.agentBotTool,
        request,
        agentBotToolResponseSchema,
        {
          signal: options.signal,
          trace: options.trace ? protocolTraceFromTraceContext(options.trace) : undefined,
          timeoutMs: SEND_TIMEOUT_MS,
        },
      );
    },
  };
}
