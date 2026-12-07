// AcpBridgeEvent → ZCode SessionEvent 纯适配（docs/acp-agent-backend.md §12.4）。
// 只依赖 contracts 与 bridge 契约类型；messageId/turn 锚点由 runtime 传入，
// 持久化与副作用不在这里发生，可脱离进程单测。
import {
  createSessionEvent,
  SessionEventType,
  type MessageId,
  type SessionEvent,
  type SessionId,
  type ToolCallId,
  type TraceId,
  type TurnId,
} from "@zcode/contracts";
import type { AcpBridgeEvent } from "@zcode/adapters/acp";

/** 一个 turn 的投影锚点；assistantMessageId 在 turn 开始即创建（空占位，结束时写回）。 */
export interface AcpTurnAnchors {
  sessionId: SessionId;
  turnId: TurnId;
  traceId: TraceId;
  userMessageId: MessageId;
  assistantMessageId: MessageId;
}

export interface AcpTurnEndSummary {
  response: string;
  tokenCount: number;
  toolCallCount: number;
  duration: number;
}

function toolCallIdOf(value: string): ToolCallId {
  return value as ToolCallId;
}

function toolOutputText(event: { output?: unknown; text?: string }): string {
  if (typeof event.text === "string" && event.text.length > 0) return event.text;
  if (typeof event.output === "string") return event.output;
  if (event.output === undefined || event.output === null) return "";
  // rawOutput 可能是结构化对象；投影 content 只接受 string，序列化保留事实。
  return JSON.stringify(event.output);
}

/**
 * 把一条归一化事件适配成投影可理解的 SessionEvent 序列。
 * turn_end 不在此处理（需要 runtime 的 turn 汇总），返回空数组。
 * plan/available_commands/mode_update/session_info/usage 本阶段不投影（§12.4 第 7 条）。
 */
export function adaptAcpBridgeEvent(
  event: AcpBridgeEvent,
  anchors: AcpTurnAnchors,
  nextSequence: () => number,
): SessionEvent[] {
  const emit = (type: SessionEventType, payload: unknown): SessionEvent =>
    createSessionEvent(type, anchors.sessionId, payload, {
      turnId: anchors.turnId,
      traceId: anchors.traceId,
      sequenceNumber: nextSequence(),
    });
  switch (event.kind) {
    case "agent_message_chunk":
      return [
        emit(SessionEventType.ModelStreaming, {
          delta: event.text,
          done: false,
          kind: "text_delta",
          assistantMessageId: anchors.assistantMessageId,
        }),
      ];
    case "agent_thought_chunk":
      return [
        emit(SessionEventType.ModelStreaming, {
          delta: event.text,
          done: false,
          kind: "reasoning_delta",
          assistantMessageId: anchors.assistantMessageId,
        }),
      ];
    case "tool_call": {
      const toolCallId = toolCallIdOf(event.toolCallId);
      const events: SessionEvent[] = [
        emit(SessionEventType.ToolCallScheduled, {
          toolCallId,
          assistantMessageId: anchors.assistantMessageId,
          toolName: event.title,
          input: event.input ?? {},
          schedule: { parallelGroups: [[toolCallId]], executionOrder: [toolCallId] },
        }),
        emit(SessionEventType.ToolCallStarted, {
          toolCallId,
          toolName: event.title,
          startedAt: new Date(),
        }),
      ];
      // ACP 允许工具直接以 completed/failed 到达（无中间 update）。
      if (event.status === "completed") {
        events.push(
          emit(SessionEventType.ToolCallResult, {
            toolCallId,
            result: { success: true, content: toolOutputText(event) },
            duration: 0,
          }),
        );
      } else if (event.status === "failed") {
        events.push(
          emit(SessionEventType.ToolCallError, {
            toolCallId,
            error: {
              type: "tool_execution",
              message: toolOutputText(event) || `工具「${event.title}」执行失败`,
            },
          }),
        );
      }
      return events;
    }
    case "tool_call_update": {
      const toolCallId = toolCallIdOf(event.toolCallId);
      if (event.status === "completed") {
        return [
          emit(SessionEventType.ToolCallResult, {
            toolCallId,
            result: { success: true, content: toolOutputText(event) },
            duration: 0,
          }),
        ];
      }
      if (event.status === "failed") {
        return [
          emit(SessionEventType.ToolCallError, {
            toolCallId,
            error: {
              type: "tool_execution",
              message: toolOutputText(event) || "工具执行失败",
            },
          }),
        ];
      }
      // pending/in_progress/仅标题更新：Started 已表达执行中，不重复投影。
      return [];
    }
    default:
      return [];
  }
}

/** turn_end → TurnComplete/TurnError（stopReason 映射见 §12.4 第 5 条）。 */
export function adaptAcpTurnEnd(
  event: Extract<AcpBridgeEvent, { kind: "turn_end" }>,
  anchors: AcpTurnAnchors,
  summary: AcpTurnEndSummary,
  nextSequence: () => number,
): SessionEvent {
  const options = {
    turnId: anchors.turnId,
    traceId: anchors.traceId,
    sequenceNumber: nextSequence(),
  };
  if (event.stopReason === "end_turn" || event.stopReason === "cancelled") {
    return createSessionEvent(
      SessionEventType.TurnComplete,
      anchors.sessionId,
      {
        response: summary.response,
        tokenCount: summary.tokenCount,
        toolCallCount: summary.toolCallCount,
        duration: summary.duration,
        resultType: event.stopReason === "cancelled" ? "cancelled" : "success",
      },
      options,
    );
  }
  return createSessionEvent(
    SessionEventType.TurnError,
    anchors.sessionId,
    {
      error: {
        type: event.stopReason === "max_tokens" ? "error_max_budget" : "error_during_execution",
        message:
          event.stopReason === "max_tokens"
            ? "外部 agent 达到输出长度上限（max_tokens）"
            : `外部 agent 以 ${event.stopReason} 结束本轮`,
      },
      turnPhase: "acp_prompt",
    },
    options,
  );
}
