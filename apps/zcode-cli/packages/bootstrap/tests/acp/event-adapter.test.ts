import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  type MessageId,
  type SessionId,
  type TraceId,
  type TurnId,
} from "@zcode/contracts";
import {
  adaptAcpBridgeEvent,
  adaptAcpTurnEnd,
  type AcpTurnAnchors,
} from "../../src/app/acp/event-adapter.js";

const anchors: AcpTurnAnchors = {
  sessionId: "sess_test" as SessionId,
  turnId: "turn_test" as TurnId,
  traceId: "trace_test" as TraceId,
  userMessageId: "msg_user" as MessageId,
  assistantMessageId: "msg_assistant" as MessageId,
};
const seq = (): number => 1;

describe("adaptAcpBridgeEvent", () => {
  it("文本 chunk → ModelStreaming text_delta（带 assistantMessageId 锚点）", () => {
    const events = adaptAcpBridgeEvent(
      { kind: "agent_message_chunk", text: "hello" },
      anchors,
      seq,
    );
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe(SessionEventType.ModelStreaming);
    expect(events[0].payload).toMatchObject({
      delta: "hello",
      done: false,
      kind: "text_delta",
      assistantMessageId: "msg_assistant",
    });
    expect(events[0].turnId).toBe("turn_test");
  });

  it("思考 chunk → reasoning_delta", () => {
    const events = adaptAcpBridgeEvent(
      { kind: "agent_thought_chunk", text: "thinking" },
      anchors,
      seq,
    );
    expect(events[0].payload).toMatchObject({ kind: "reasoning_delta", delta: "thinking" });
  });

  it("tool_call(pending) → Scheduled + Started，schedule 单组顺序", () => {
    const events = adaptAcpBridgeEvent(
      {
        kind: "tool_call",
        toolCallId: "tc-1",
        title: "Bash",
        status: "pending",
        input: { command: "ls" },
      },
      anchors,
      seq,
    );
    expect(events.map((event) => event.type)).toEqual([
      SessionEventType.ToolCallScheduled,
      SessionEventType.ToolCallStarted,
    ]);
    expect(events[0].payload).toMatchObject({
      toolCallId: "tc-1",
      toolName: "Bash",
      schedule: { parallelGroups: [["tc-1"]], executionOrder: ["tc-1"] },
    });
  });

  it("tool_call 直接 completed → 追加 ToolCallResult（rawOutput 序列化）", () => {
    const events = adaptAcpBridgeEvent(
      {
        kind: "tool_call",
        toolCallId: "tc-1",
        title: "Bash",
        status: "completed",
        output: { files: ["a"] },
      },
      anchors,
      seq,
    );
    expect(events.map((event) => event.type)).toContain(SessionEventType.ToolCallResult);
    const result = events.find((event) => event.type === SessionEventType.ToolCallResult);
    expect((result?.payload as { result: { content: string } }).result.content).toBe(
      '{"files":["a"]}',
    );
  });

  it("tool_call_update completed/failed → Result/Error；in_progress 不重复投影", () => {
    const completed = adaptAcpBridgeEvent(
      { kind: "tool_call_update", toolCallId: "tc-1", status: "completed", text: "ok" },
      anchors,
      seq,
    );
    expect(completed[0].type).toBe(SessionEventType.ToolCallResult);
    const failed = adaptAcpBridgeEvent(
      { kind: "tool_call_update", toolCallId: "tc-1", status: "failed", text: "boom" },
      anchors,
      seq,
    );
    expect(failed[0].type).toBe(SessionEventType.ToolCallError);
    expect(failed[0].payload).toMatchObject({ error: { message: "boom" } });
    expect(
      adaptAcpBridgeEvent(
        { kind: "tool_call_update", toolCallId: "tc-1", status: "in_progress" },
        anchors,
        seq,
      ),
    ).toEqual([]);
  });

  it("plan/usage/user_message_chunk 等本阶段不投影", () => {
    expect(adaptAcpBridgeEvent({ kind: "plan", entries: [] }, anchors, seq)).toEqual([]);
    expect(adaptAcpBridgeEvent({ kind: "usage", size: 100, used: 10 }, anchors, seq)).toEqual([]);
    expect(adaptAcpBridgeEvent({ kind: "user_message_chunk", text: "x" }, anchors, seq)).toEqual(
      [],
    );
  });
});

describe("adaptAcpTurnEnd", () => {
  const summary = { response: "done", tokenCount: 5, toolCallCount: 1, duration: 10 };
  it("end_turn → TurnComplete success", () => {
    const event = adaptAcpTurnEnd(
      { kind: "turn_end", stopReason: "end_turn" },
      anchors,
      summary,
      seq,
    );
    expect(event.type).toBe(SessionEventType.TurnComplete);
    expect(event.payload).toMatchObject({
      resultType: "success",
      response: "done",
      toolCallCount: 1,
    });
  });
  it("cancelled → TurnComplete cancelled（用户中断是正常结束）", () => {
    const event = adaptAcpTurnEnd(
      { kind: "turn_end", stopReason: "cancelled" },
      anchors,
      summary,
      seq,
    );
    expect(event.type).toBe(SessionEventType.TurnComplete);
    expect(event.payload).toMatchObject({ resultType: "cancelled" });
  });
  it("max_tokens → TurnError error_max_budget；refusal → error_during_execution", () => {
    const maxTokens = adaptAcpTurnEnd(
      { kind: "turn_end", stopReason: "max_tokens" },
      anchors,
      summary,
      seq,
    );
    expect(maxTokens.type).toBe(SessionEventType.TurnError);
    expect(maxTokens.payload).toMatchObject({ error: { type: "error_max_budget" } });
    const refusal = adaptAcpTurnEnd(
      { kind: "turn_end", stopReason: "refusal" },
      anchors,
      summary,
      seq,
    );
    expect(refusal.payload).toMatchObject({ error: { type: "error_during_execution" } });
  });
});
