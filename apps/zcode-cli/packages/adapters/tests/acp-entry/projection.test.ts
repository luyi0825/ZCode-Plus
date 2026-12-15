import { describe, expect, it } from "vitest";
import type { AcpBridgeNotification } from "@zcode/shared";
import { createAcpEntryProjection } from "../../src/acp-entry/index.js";

function rowsNotification(
  sessionId: string,
  rows: Array<Record<string, unknown>>,
): AcpBridgeNotification {
  return {
    method: "rows",
    params: { sessionId, rows: rows as never },
  };
}

describe("acp-entry projection", () => {
  it("sends only the unsent part of a text row", () => {
    const projection = createAcpEntryProjection();
    const sessionId = "acp-1";

    expect(
      projection.ingest(
        sessionId,
        rowsNotification("zcode-1", [
          { rowId: 2, kind: "text", text: "你好", state: "streaming" },
        ]),
      ),
    ).toEqual([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } },
    ]);
    // 同一行再次推送且内容没变：不重复发送。
    expect(
      projection.ingest(
        sessionId,
        rowsNotification("zcode-1", [
          { rowId: 2, kind: "text", text: "你好", state: "streaming" },
        ]),
      ),
    ).toEqual([]);
    // 行内容增长：只补发新增部分。
    expect(
      projection.ingest(
        sessionId,
        rowsNotification("zcode-1", [
          { rowId: 2, kind: "text", text: "你好，世界", state: "complete" },
        ]),
      ),
    ).toEqual([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "，世界" } },
    ]);
  });

  it("routes streaming appends by the kind of the row they belong to", () => {
    const projection = createAcpEntryProjection();

    // 行里已有一部分文字，之后的流式追加是增量：整段发出，不按已有长度截取。
    projection.ingest(
      "acp-1",
      rowsNotification("zcode-1", [
        { rowId: 3, kind: "text", text: "在", state: "streaming" },
      ]),
    );
    expect(
      projection.ingest("acp-1", {
        method: "text",
        params: { sessionId: "zcode-1", rowId: 3, append: "处理" },
      }),
    ).toEqual([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "处理" } },
    ]);
    projection.ingest(
      "acp-1",
      rowsNotification("zcode-1", [
        { rowId: 4, kind: "reasoning", text: "", state: "streaming" },
      ]),
    );
    expect(
      projection.ingest("acp-1", {
        method: "text",
        params: { sessionId: "zcode-1", rowId: 4, append: "想一想" },
      }),
    ).toEqual([
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一想" } },
    ]);
  });

  it("declares a tool call once and then only sends status changes", () => {
    const projection = createAcpEntryProjection();
    const running = {
      rowId: 5,
      kind: "tool",
      toolCallId: "call-1",
      toolName: "Edit",
      status: "running",
      inputText: '{"file_path":"a.ts"}',
    };

    expect(projection.ingest("acp-1", rowsNotification("zcode-1", [running]))).toEqual([
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Edit",
        kind: "edit",
        status: "in_progress",
        rawInput: { input: '{"file_path":"a.ts"}' },
      },
    ]);
    expect(projection.ingest("acp-1", rowsNotification("zcode-1", [running]))).toEqual([]);
    expect(
      projection.ingest(
        "acp-1",
        rowsNotification("zcode-1", [
          { ...running, status: "success", outputText: "ok" },
        ]),
      ),
    ).toEqual([
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        status: "completed",
        rawOutput: "ok",
      },
    ]);
  });

  it("reports a failed tool with its error text", () => {
    const projection = createAcpEntryProjection();

    projection.ingest(
      "acp-1",
      rowsNotification("zcode-1", [
        {
          rowId: 6,
          kind: "tool",
          toolCallId: "call-2",
          toolName: "Bash",
          status: "running",
          inputText: '{"command":"ls"}',
        },
      ]),
    );
    expect(
      projection.ingest(
        "acp-1",
        rowsNotification("zcode-1", [
          { rowId: 6, kind: "tool", toolCallId: "call-2", toolName: "Bash", status: "error", inputText: "", error: "boom" },
        ]),
      ),
    ).toEqual([
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-2",
        status: "failed",
        content: [{ type: "content", content: { type: "text", text: "boom" } }],
      },
    ]);
  });

  it("keeps the progress of different sessions apart", () => {
    const projection = createAcpEntryProjection();
    const row = { rowId: 1, kind: "text", text: "同一段文字", state: "complete" };

    expect(projection.ingest("acp-1", rowsNotification("zcode-1", [row]))).toHaveLength(1);
    expect(projection.ingest("acp-2", rowsNotification("zcode-2", [row]))).toHaveLength(1);
  });
});
