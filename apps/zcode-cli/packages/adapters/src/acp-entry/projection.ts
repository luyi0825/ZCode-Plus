// Host 推送的会话更新 → ACP sessionUpdate 的纯翻译（docs/acp-agent-entry.md §3.2）。
// 每个会话只记录「已经发给客户端多少」，因此同一行重复推送时只补发新增部分。
import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import type { AcpBridgeNotification, AcpBridgeRow } from "@zcode/shared";

export type AcpSessionUpdate = Parameters<AgentSideConnection["sessionUpdate"]>[0]["update"];

interface SessionProgress {
  /** 行 → 已发送的字符数；正文与思考行共用。 */
  sent: Map<number, number>;
  /** 行的种类；流式追加只带 rowId，靠这里区分正文和思考。 */
  rowKinds: Map<number, "text" | "reasoning">;
  /** 已声明过的工具调用 → 上次发送时的状态摘要；摘要不变时不重复发送。 */
  tools: Map<string, string>;
}

/** ACP 的工具类别；按 ZCode 工具名归类，其它工具一律归 other。 */
function toolKind(toolName: string): "read" | "edit" | "search" | "execute" | "other" {
  switch (toolName) {
    case "Read":
      return "read";
    case "Edit":
    case "Write":
      return "edit";
    case "Grep":
    case "Glob":
      return "search";
    case "Bash":
      return "execute";
    default:
      return "other";
  }
}

function acpToolStatus(
  status: Extract<AcpBridgeRow, { kind: "tool" }>["status"],
): "in_progress" | "completed" | "failed" {
  if (status === "success") return "completed";
  return status === "error" || status === "cancelled" ? "failed" : "in_progress";
}

export interface AcpEntryProjection {
  /** 送入一条通知，返回应当发给客户端的 sessionUpdate。 */
  ingest(acpSessionId: string, notification: AcpBridgeNotification): AcpSessionUpdate[];
}

export function createAcpEntryProjection(): AcpEntryProjection {
  const sessions = new Map<string, SessionProgress>();

  function progress(acpSessionId: string): SessionProgress {
    let current = sessions.get(acpSessionId);
    if (!current) {
      current = { sent: new Map(), rowKinds: new Map(), tools: new Map() };
      sessions.set(acpSessionId, current);
    }
    return current;
  }

  /** 只发尚未发送的那一段文本；返回 null 表示没有新内容。 */
  function textChunk(
    current: SessionProgress,
    sessionUpdate: "agent_message_chunk" | "agent_thought_chunk",
    rowId: number,
    text: string,
  ): AcpSessionUpdate | null {
    const alreadySent = current.sent.get(rowId) ?? 0;
    const unsent = text.slice(alreadySent);
    if (!unsent) return null;
    current.sent.set(rowId, alreadySent + unsent.length);
    return { sessionUpdate, content: { type: "text", text: unsent } };
  }

  /** 流式追加本身就是增量：整段发出，并累加该行已发送的长度。 */
  function appendChunk(
    current: SessionProgress,
    sessionUpdate: "agent_message_chunk" | "agent_thought_chunk",
    rowId: number,
    append: string,
  ): AcpSessionUpdate | null {
    if (!append) return null;
    current.sent.set(rowId, (current.sent.get(rowId) ?? 0) + append.length);
    return { sessionUpdate, content: { type: "text", text: append } };
  }

  function textRow(
    current: SessionProgress,
    row: Extract<AcpBridgeRow, { kind: "text" | "reasoning" }>,
  ): AcpSessionUpdate[] {
    current.rowKinds.set(row.rowId, row.kind);
    const update = textChunk(
      current,
      row.kind === "text" ? "agent_message_chunk" : "agent_thought_chunk",
      row.rowId,
      row.text,
    );
    return update ? [update] : [];
  }

  function toolRow(
    current: SessionProgress,
    row: Extract<AcpBridgeRow, { kind: "tool" }>,
  ): AcpSessionUpdate[] {
    const status = acpToolStatus(row.status);
    const digest = JSON.stringify([status, row.outputText ?? null, row.error ?? null]);
    if (current.tools.get(row.toolCallId) === digest) return [];
    const first = !current.tools.has(row.toolCallId);
    current.tools.set(row.toolCallId, digest);
    if (first)
      return [
        {
          sessionUpdate: "tool_call",
          toolCallId: row.toolCallId,
          title: row.toolName,
          kind: toolKind(row.toolName),
          status,
          rawInput: { input: row.inputText },
        },
      ];
    return [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: row.toolCallId,
        status,
        ...(row.outputText !== undefined ? { rawOutput: row.outputText } : {}),
        ...(row.error
          ? { content: [{ type: "content", content: { type: "text", text: row.error } }] }
          : {}),
      },
    ];
  }

  return {
    ingest(acpSessionId, notification) {
      const current = progress(acpSessionId);
      switch (notification.method) {
        case "rows":
          return notification.params.rows.flatMap((row) => {
            switch (row.kind) {
              case "text":
              case "reasoning":
                return textRow(current, row);
              case "tool":
                return toolRow(current, row);
            }
          });
        case "text": {
          const update = appendChunk(
            current,
            current.rowKinds.get(notification.params.rowId) === "reasoning"
              ? "agent_thought_chunk"
              : "agent_message_chunk",
            notification.params.rowId,
            notification.params.append,
          );
          return update ? [update] : [];
        }
        default:
          return [];
      }
    },
  };
}
