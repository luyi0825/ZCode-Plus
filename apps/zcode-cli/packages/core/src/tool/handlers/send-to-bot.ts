import {
  SEND_TO_BOT_PERMISSION_NAME,
  SEND_TO_BOT_TOOL_NAME,
  SendToBotInputJsonSchema,
  SendToBotInputSchema,
  SendToBotOutputJsonSchema,
  SendToBotOutputSchema,
} from "@zcode/contracts";
import type { ToolEntry, ToolHandler } from "../types.js";

const TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 4_096;
const SEND_TO_BOT_ERROR_CODE = { HOST_UNAVAILABLE: 1, SEND_REJECTED: 2 } as const;

export const sendToBotHandler: ToolHandler = async (input, context) => {
  const parsed = SendToBotInputSchema.parse(input);
  context.abortSignal.throwIfAborted();
  const port = context.agentBotToolPort;
  if (!port) {
    return {
      result: false,
      errorCode: SEND_TO_BOT_ERROR_CODE.HOST_UNAVAILABLE,
      message:
        "agent_bot_tool_unavailable: this session cannot send mail to Agent Bots — the host did not provide the agent bot tool.",
    };
  }
  // 发件方只认当前会话：sessionId 由这里填入，入参 schema 是 strict 的，模型无法冒充别的会话发信。
  const result = await port.send(
    { op: "send", sessionId: context.sessionId, input: parsed },
    { signal: context.abortSignal, trace: context.traceContext },
  );
  // Host 的拒绝（防循环、目标停用等）是可预期的业务失败，原因原文交给模型，不能作为成功结果返回。
  if (!result.ok) {
    return {
      result: false,
      errorCode: SEND_TO_BOT_ERROR_CODE.SEND_REJECTED,
      message: result.error,
    };
  }
  return result;
};

export const sendToBotToolEntry: ToolEntry = {
  capability: "Send a mail from the current bot chat to another Agent Bot",
  metadata: {
    shouldDefer: true,
    searchHint: "send a mail to another Agent Bot",
    name: SEND_TO_BOT_TOOL_NAME,
    description:
      "Send a mail to another Agent Bot. `to` is the name of the target Bot. `type` decides what the mail does. `status` only informs: the recipient is not woken up and sends nothing back. `question` asks the recipient to answer: the last paragraph of its turn is mailed back to you automatically. `handoff` hands the task over to the recipient: it owns the task from then on, and its last paragraph is mailed back the same way. Replies arrive on their own as a new mail in this chat; there is nothing to poll. If the recipient is waiting for you to answer an earlier question or handoff from it, this send is rejected: answer that mail first by ending your current turn with the answer as its last paragraph.",
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    // 邮件经 Host 投递给另一个 Bot 并可能唤醒它，属于对外副作用，按渠道回复的同款范围声明。
    sideEffectScope: "network",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: sendToBotHandler,
  inputSchema: SendToBotInputJsonSchema,
  outputSchema: SendToBotOutputJsonSchema,
  runtimeInputSchema: SendToBotInputSchema,
  runtimeOutputSchema: SendToBotOutputSchema,
  permission: {
    permission: SEND_TO_BOT_PERMISSION_NAME,
    reason: "Send a mail to another Agent Bot from this bot chat",
    riskLevel: "low",
    sideEffectScope: "network",
    needsApproval: false,
    patternSources: ["toolName", "input"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: MAX_OUTPUT_BYTES,
    maxModelBytes: MAX_OUTPUT_BYTES,
    strategy: "truncate",
    preview: { maxBytes: MAX_OUTPUT_BYTES, direction: "head" },
  },
  timeout: { defaultMs: TIMEOUT_MS, maxMs: TIMEOUT_MS, allowCallOverride: false },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "send_to_bot was cancelled before delivery status returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
