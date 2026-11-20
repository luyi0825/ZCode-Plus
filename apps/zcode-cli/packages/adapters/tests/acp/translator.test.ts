import { describe, expect, it } from "vitest";
import type { PromptResponse, RequestPermissionRequest, SessionUpdate } from "@agentclientprotocol/sdk";
import {
  translatePermissionOutcome,
  translatePermissionRequest,
  translatePromptResponse,
  translateSessionUpdate,
} from "../../src/acp/translator.js";

describe("translateSessionUpdate", () => {
  it("摊平文本 chunk 并保留 messageId，剥离 _meta", () => {
    const update: SessionUpdate = {
      sessionUpdate: "agent_message_chunk",
      _meta: { trace: "x" },
      messageId: "m-1",
      content: { type: "text", text: "hello", _meta: { a: 1 } },
    };
    expect(translateSessionUpdate(update)).toEqual({
      kind: "agent_message_chunk",
      text: "hello",
      messageId: "m-1",
    });
  });

  it("非文本 chunk 摊平为空文本（image 等不丢事件锚点）", () => {
    const update: SessionUpdate = {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "image", data: "abc", mimeType: "image/png" },
    };
    expect(translateSessionUpdate(update)).toEqual({ kind: "agent_thought_chunk", text: "" });
  });

  it("内嵌文本资源摊平为文本", () => {
    const update: SessionUpdate = {
      sessionUpdate: "user_message_chunk",
      content: {
        type: "resource",
        resource: { uri: "file:///a.txt", text: "file body" },
      },
    };
    expect(translateSessionUpdate(update)).toEqual({ kind: "user_message_chunk", text: "file body" });
  });

  it("tool_call 缺省 status 归一为 pending，携带 rawInput/rawOutput/文本/位置", () => {
    const update: SessionUpdate = {
      sessionUpdate: "tool_call",
      toolCallId: "t-1",
      title: "Read file",
      kind: "read",
      rawInput: { path: "/a.ts" },
      rawOutput: { ok: true },
      content: [
        { type: "content", content: { type: "text", text: "line1" } },
        { type: "diff", path: "/a.ts", oldText: "a", newText: "b" },
      ],
      locations: [{ path: "/a.ts", line: 3 }, { path: "/b.ts", line: null }],
    };
    expect(translateSessionUpdate(update)).toEqual({
      kind: "tool_call",
      toolCallId: "t-1",
      title: "Read file",
      status: "pending",
      toolKind: "read",
      input: { path: "/a.ts" },
      output: { ok: true },
      text: "line1",
      locations: [{ path: "/a.ts", line: 3 }, { path: "/b.ts" }],
    });
  });

  it("tool_call_update 的 null 字段收敛为缺省，多段文本换行拼接", () => {
    const update: SessionUpdate = {
      sessionUpdate: "tool_call_update",
      toolCallId: "t-1",
      status: "completed",
      title: null,
      kind: null,
      locations: null,
      content: [
        { type: "content", content: { type: "text", text: "a" } },
        { type: "terminal", terminalId: "term-1" },
        { type: "content", content: { type: "text", text: "b" } },
      ],
    };
    expect(translateSessionUpdate(update)).toEqual({
      kind: "tool_call_update",
      toolCallId: "t-1",
      status: "completed",
      text: "a\nb",
    });
  });

  it("plan / available_commands / mode / session_info / usage 归一化", () => {
    expect(
      translateSessionUpdate({
        sessionUpdate: "plan",
        entries: [{ content: "step", status: "in_progress", priority: "high", _meta: { x: 1 } }],
      }),
    ).toEqual({ kind: "plan", entries: [{ content: "step", status: "in_progress", priority: "high" }] });
    expect(
      translateSessionUpdate({
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "/help", description: "help", input: { hint: "topic" } },
          { name: "/clear", description: "clear", input: null },
        ],
      }),
    ).toEqual({
      kind: "available_commands",
      commands: [
        { name: "/help", description: "help", inputHint: "topic" },
        { name: "/clear", description: "clear" },
      ],
    });
    expect(
      translateSessionUpdate({ sessionUpdate: "current_mode_update", currentModeId: "plan" }),
    ).toEqual({ kind: "mode_update", modeId: "plan" });
    expect(
      translateSessionUpdate({ sessionUpdate: "session_info_update", title: "T", updatedAt: null }),
    ).toEqual({ kind: "session_info", title: "T", updatedAt: null });
    expect(
      translateSessionUpdate({
        sessionUpdate: "usage_update",
        size: 200000,
        used: 1234,
        cost: { amount: 0.02, currency: "USD" },
      }),
    ).toEqual({ kind: "usage", size: 200000, used: 1234, cost: { amount: 0.02, currency: "USD" } });
  });

  it("config_option_update 无 ZCode 投影，返回 null", () => {
    expect(
      translateSessionUpdate({
        sessionUpdate: "config_option_update",
        configOptions: [],
      } as SessionUpdate),
    ).toBeNull();
  });
});

describe("translatePromptResponse", () => {
  it("stopReason 与 usage 归一化，null 可选字段收敛", () => {
    const response: PromptResponse = {
      stopReason: "end_turn",
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        totalTokens: 30,
        thoughtTokens: null,
        cachedReadTokens: 5,
        cachedWriteTokens: null,
      },
    };
    expect(translatePromptResponse(response)).toEqual({
      kind: "turn_end",
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, cachedReadTokens: 5 },
    });
    expect(translatePromptResponse({ stopReason: "cancelled" })).toEqual({
      kind: "turn_end",
      stopReason: "cancelled",
    });
  });
});

describe("权限往返", () => {
  const request: RequestPermissionRequest = {
    sessionId: "acp-1",
    toolCall: { toolCallId: "t-9", title: "Write file", status: "pending" },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
  };

  it("请求归一化保留 sessionId/toolCallId/options", () => {
    expect(translatePermissionRequest(request)).toEqual({
      acpSessionId: "acp-1",
      toolCallId: "t-9",
      title: "Write file",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
  });

  it("裁决映射回 ACP outcome（selected / cancelled）", () => {
    expect(translatePermissionOutcome({ outcome: "selected", optionId: "allow" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(translatePermissionOutcome({ outcome: "cancelled" })).toEqual({
      outcome: { outcome: "cancelled" },
    });
  });
});