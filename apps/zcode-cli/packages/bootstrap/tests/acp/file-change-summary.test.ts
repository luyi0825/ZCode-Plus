// ACP 文件变更摘要回归（docs/acp-agent-backend.md §17）：聚合纯函数、投影写入与
// 撤销资格排除、明细读取 ACP 分支（不读 checkpoint artifact）。
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  type AcpFileChangesPayload,
  type DiffHunk,
  type MessageId,
  type PartId,
  type SessionEvent,
  type SessionId,
  type TraceId,
  type TurnId,
} from "@zcode/contracts";
import { conversationSnapshotSchema } from "@zcode/shared/zcode-protocol-v4";
import { collectAcpTurnFileChanges } from "../../src/app/acp/file-change-summary.js";
import type { AcpToolRecord } from "../../src/app/acp/tool-part-persistence.js";
import { readConversationFileChangesFromEvents } from "../../src/zcode-protocol-v4/cold-file-change-summaries.js";
import { ProductProjection } from "../../src/zcode-protocol-v4/index.js";

const HUNK: DiffHunk = {
  oldStart: 1,
  oldLines: 2,
  newStart: 1,
  newLines: 3,
  lines: [" a", "-b", "+B", "+c"],
};

function toolRecord(input: Record<string, unknown>, completed = true): AcpToolRecord {
  return {
    title: "Edit notes.md",
    input,
    partId: "part-1" as PartId,
    blockIndex: 0,
    startedAt: 0,
    finished: true,
    completed,
  };
}

function summaryPayload(messageId: string): AcpFileChangesPayload {
  return {
    files: 1,
    additions: 2,
    deletions: 1,
    messageId: messageId as MessageId,
    items: [
      {
        path: "notes.md",
        additions: 2,
        deletions: 1,
        writeCount: 1,
        toolNames: ["Edit notes.md"],
        patches: [HUNK],
      },
    ],
  };
}

function acpFileChangesEvent(seq: number, turnId: string, messageId: string): SessionEvent {
  return {
    id: `acp-fc-${seq}`,
    sessionId: "session-1" as SessionId,
    type: SessionEventType.AcpFileChanges,
    timestamp: new Date(1_700_000_000_000 + seq * 1000),
    traceId: "trace-1" as TraceId,
    sequenceNumber: seq,
    turnId: turnId as TurnId,
    payload: summaryPayload(messageId),
  } as SessionEvent;
}

function lifecycleEvent(
  seq: number,
  type: SessionEventType,
  payload: Record<string, unknown>,
): SessionEvent {
  return {
    id: `lifecycle-${seq}`,
    sessionId: "session-1" as SessionId,
    type,
    timestamp: new Date(1_700_000_000_000 + seq * 1000),
    traceId: "trace-1" as TraceId,
    sequenceNumber: seq,
    turnId: "turn-1" as TurnId,
    payload,
  } as SessionEvent;
}

describe("collectAcpTurnFileChanges（§17.3 纯函数）", () => {
  it("Edit 片段：old_string/new_string 派生 patch 与 +/- 计数", () => {
    const payload = collectAcpTurnFileChanges(
      [toolRecord({ file_path: "notes.md", old_string: "a\nb", new_string: "a\nB\nc" })],
      "a1" as MessageId,
    );
    expect(payload).not.toBeNull();
    expect(payload?.files).toBe(1);
    expect(payload?.additions).toBe(2);
    expect(payload?.deletions).toBe(1);
    expect(payload?.items[0]?.path).toBe("notes.md");
    expect(payload?.items[0]?.patches.length).toBeGreaterThan(0);
    expect(payload?.messageId).toBe("a1");
  });

  it("Write 全文：content 视为新建，before 为空", () => {
    const payload = collectAcpTurnFileChanges(
      [toolRecord({ file_path: "new.md", content: "x\ny" })],
      "a1" as MessageId,
    );
    expect(payload?.additions).toBe(2);
    expect(payload?.deletions).toBe(0);
  });

  it("失败/未完成工具与非文件工具不入摘要", () => {
    expect(
      collectAcpTurnFileChanges(
        [toolRecord({ file_path: "notes.md", old_string: "a", new_string: "b" }, false)],
        "a1" as MessageId,
      ),
    ).toBeNull();
    expect(
      collectAcpTurnFileChanges([toolRecord({ command: "ls" })], "a1" as MessageId),
    ).toBeNull();
  });

  it("无实际变更（old===new）不产生摘要", () => {
    expect(
      collectAcpTurnFileChanges(
        [toolRecord({ file_path: "notes.md", old_string: "a", new_string: "a" })],
        "a1" as MessageId,
      ),
    ).toBeNull();
  });

  it("同文件多次写入：hunks 按到达序拼接、计数与 writeCount 累加", () => {
    const payload = collectAcpTurnFileChanges(
      [
        toolRecord({ file_path: "notes.md", old_string: "a\nb", new_string: "a\nB\nc" }),
        toolRecord({ file_path: "notes.md", old_string: "c", new_string: "C" }),
      ],
      "a1" as MessageId,
    );
    expect(payload?.files).toBe(1);
    expect(payload?.items[0]?.writeCount).toBe(2);
    expect(payload?.additions).toBe(3);
    expect(payload?.deletions).toBe(2);
    expect(payload?.items[0]?.patches.length).toBeGreaterThan(1);
  });
});

describe("投影 AcpFileChanges（§17.3）", () => {
  function runLifecycle(withBackend: boolean): ProductProjection {
    const projection = new ProductProjection("session-1", "epoch-1");
    if (withBackend) {
      projection.seedConfig({
        provider: "",
        model: "",
        mode: "build",
        agentBackend: { id: "backend-1", name: "Qoder" },
      });
    }
    projection.applyEvent(
      lifecycleEvent(1, SessionEventType.TurnStarted, {
        turnNumber: 1,
        input: "编辑",
        messageId: "u1",
      }),
    );
    projection.applyEvent(acpFileChangesEvent(2, "turn-1", "a1"));
    projection.applyEvent(
      lifecycleEvent(3, SessionEventType.TurnComplete, {
        response: "",
        tokenCount: 0,
        toolCallCount: 1,
        duration: 1,
        resultType: "success",
      }),
    );
    return projection;
  }

  it("ACP 会话：header.fileChanges 就位、撤销不授予、schema 合法", () => {
    const snapshot = runLifecycle(true).getSnapshot();
    // productTurnId = 持久 user messageId（normalizer），AcpFileChanges 的 runtime
    // turnId 经 turnIdOf 映射归入同一 product turn。
    const header = snapshot.rows.window.find((row) => row.kind === "turnHeader");
    expect(header?.kind).toBe("turnHeader");
    if (header?.kind !== "turnHeader") throw new Error("unreachable");
    expect(header.turnId).toBe("u1");
    expect(header.fileChanges).toEqual({ additions: 2, deletions: 1, files: 1, state: "active" });
    expect(header.actions?.canRewindFiles).toBeUndefined();
    expect(() => conversationSnapshotSchema.parse(snapshot)).not.toThrow();
  });

  it("撤销资格门禁按会话后端判定：无 agentBackend 时同形状摘要授予 canRewindFiles", () => {
    const snapshot = runLifecycle(false).getSnapshot();
    const header = snapshot.rows.window.find((row) => row.kind === "turnHeader");
    if (header?.kind !== "turnHeader") throw new Error("unreachable");
    expect(header.fileChanges?.files).toBe(1);
    expect(header.actions?.canRewindFiles).toBe(true);
  });
});

describe("明细读取 ACP 分支（§17.3）", () => {
  const rejectArtifact = async (): Promise<string> => {
    throw new Error("ACP 明细不应读取 checkpoint artifact");
  };

  it("按 messageId 归属：split product turn 也能拿到带 patches 的明细", async () => {
    const result = await readConversationFileChangesFromEvents({
      events: [acpFileChangesEvent(2, "turn-1", "a1")],
      messageIds: ["a1"],
      readArtifact: rejectArtifact,
      targetTurnId: "turn-1~q" as TurnId,
    });
    expect(result.files).toBe(1);
    expect(result.additions).toBe(2);
    expect(result.deletions).toBe(1);
    expect(result.items[0]?.patches).toEqual([HUNK]);
  });

  it("无 messageId 命中时按 runtime turnId 兜底（非 split turn）", async () => {
    const result = await readConversationFileChangesFromEvents({
      events: [acpFileChangesEvent(2, "turn-1", "a1")],
      messageIds: [],
      readArtifact: rejectArtifact,
      targetTurnId: "turn-1" as TurnId,
    });
    expect(result.items[0]?.path).toBe("notes.md");
  });

  it("split turn 禁止按 runtime turnId 合并：无 messageId 命中返回空", async () => {
    const result = await readConversationFileChangesFromEvents({
      events: [acpFileChangesEvent(2, "turn-1", "a1")],
      messageIds: ["other"],
      readArtifact: rejectArtifact,
      targetTurnId: "turn-1~q" as TurnId,
    });
    expect(result.files).toBe(0);
    expect(result.items).toEqual([]);
  });
});