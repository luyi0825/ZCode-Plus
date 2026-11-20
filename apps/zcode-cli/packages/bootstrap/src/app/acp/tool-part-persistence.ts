// ACP 工具块落盘（docs/acp-agent-backend.md §12.4 第 4 条）：runtime 拥有 turn 状态，
// 这里只承担 tool part 的持久化形状，按 callID 整行覆盖写回 pending/running/completed/error。
import type { AcpBridgeEvent } from "@zcode/adapters/acp";
import {
  createPartId,
  type MessageId,
  type PartId,
  type SessionId,
  type SessionStorePort,
  type TurnId,
} from "@zcode/contracts";

export interface AcpToolRecord {
  title: string;
  input: Record<string, unknown>;
  partId: PartId;
  blockIndex: number;
  startedAt: number;
  finished: boolean;
  /** 仅 completed 置真；failed 也 finished 但不入文件变更摘要（§17.1）。 */
  completed: boolean;
}

/** ActiveAcpTurn 的结构子集：只暴露工具落盘需要的可变字段（同一对象引用，blockIndex 递增可见）。 */
export interface AcpToolPartTurn {
  tools: Map<string, AcpToolRecord>;
  blockIndex: number;
  anchors: { assistantMessageId: MessageId };
  pendingWrites: Promise<void>[];
}

export function trackAcpToolPart(params: {
  store: SessionStorePort;
  sessionId: SessionId;
  turn: AcpToolPartTurn;
  event: Extract<AcpBridgeEvent, { kind: "tool_call" | "tool_call_update" }>;
  logger?: { warn(message: string, context?: Record<string, unknown>): void };
}): void {
  const { store, sessionId, turn, event, logger } = params;
  const existing = turn.tools.get(event.toolCallId);
  const title = event.title ?? existing?.title ?? "tool";
  const input = (event.input ?? existing?.input ?? {}) as Record<string, unknown>;
  const record: AcpToolRecord = existing ?? {
    title,
    input,
    partId: createPartId(),
    blockIndex: turn.blockIndex++,
    startedAt: Date.now(),
    finished: false,
    completed: false,
  };
  record.title = title;
  record.input = input;
  if (event.status === "completed") {
    record.completed = true;
  }
  turn.tools.set(event.toolCallId, record);
  // tool_call 变体的 status 是必填（翻译层保证），?? 右侧已被 TS 收窄为
  // tool_call_update，原 "tool_call" 兜底比较是死代码（build tsc TS2367）；
  // update 缺省 status 走下方 else 落 pending，行为不变。
  const status = event.status;
  const outputText = typeof event.text === "string" ? event.text : undefined;
  const write = async (): Promise<void> => {
    const base = {
      id: record.partId,
      sessionID: sessionId,
      messageID: turn.anchors.assistantMessageId,
      type: "tool" as const,
      callID: event.toolCallId,
      blockIndex: record.blockIndex,
      tool: record.title,
    };
    if (status === "completed") {
      record.finished = true;
      await store.savePart({
        ...base,
        state: {
          status: "completed",
          input: record.input,
          output: outputText ?? (event.output === undefined ? "" : JSON.stringify(event.output)),
          title: record.title,
          metadata: {},
          time: { start: record.startedAt, end: Date.now() },
        },
      });
    } else if (status === "failed") {
      record.finished = true;
      await store.savePart({
        ...base,
        state: {
          status: "error",
          input: record.input,
          error: outputText ?? "工具执行失败",
          time: { start: record.startedAt, end: Date.now() },
        },
      });
    } else if (status === "in_progress") {
      await store.savePart({
        ...base,
        state: {
          status: "running",
          input: record.input,
          title: record.title,
          time: { start: record.startedAt },
        },
      });
    } else {
      await store.savePart({
        ...base,
        state: { status: "pending", input: record.input, raw: "" },
      });
    }
  };
  turn.pendingWrites.push(
    write().catch((error: unknown) => {
      logger?.warn("ACP tool part persistence failed", {
        error: error instanceof Error ? error.message : String(error),
        toolCallId: event.toolCallId,
      });
    }),
  );
}

type AcpTurnEndEvent = Extract<AcpBridgeEvent, { kind: "turn_end" }>;

/** ActiveAcpTurn 的结构子集：turn 终态落盘需要的可变字段（同一对象引用，blockIndex 递增可见）。 */
export interface AcpTurnFinalizeTurn {
  reasoning: string;
  text: string;
  blockIndex: number;
  startedAt: number;
  anchors: { assistantMessageId: MessageId; userMessageId: MessageId; turnId: TurnId };
}

/** turn 终态落盘形状：reasoning/text part 整体写回 + assistant message 整行覆盖（runtime 委托）。 */
export async function persistAcpTurnFinalize(params: {
  store: SessionStorePort;
  sessionId: SessionId;
  turn: AcpTurnFinalizeTurn;
  now: number;
  usage: AcpTurnEndEvent["usage"];
  stopReason: AcpTurnEndEvent["stopReason"];
  workspacePath: string;
  logger?: { warn(message: string, context?: Record<string, unknown>): void };
}): Promise<void> {
  const { store, sessionId, turn, now, usage, stopReason, workspacePath, logger } = params;
  const logWriteFailure = (error: unknown): void => {
    logger?.warn("ACP turn persistence failed", {
      error: error instanceof Error ? error.message : String(error),
      sessionId,
    });
  };
  // 文本块整体写回（savePart 冲突更新整体替换）；reasoning 与 text 分块保留到达顺序。
  if (turn.reasoning.length > 0) {
    await store
      .savePart({
        id: createPartId(),
        sessionID: sessionId,
        messageID: turn.anchors.assistantMessageId,
        type: "reasoning",
        text: turn.reasoning,
        blockIndex: turn.blockIndex++,
        time: { start: turn.startedAt, end: now },
      })
      .catch(logWriteFailure);
  }
  if (turn.text.length > 0) {
    await store
      .savePart({
        id: createPartId(),
        sessionID: sessionId,
        messageID: turn.anchors.assistantMessageId,
        type: "text",
        text: turn.text,
        blockIndex: turn.blockIndex++,
        time: { start: turn.startedAt, end: now },
      })
      .catch(logWriteFailure);
  }
  await store
    .saveMessage({
      id: turn.anchors.assistantMessageId,
      sessionID: sessionId,
      role: "assistant",
      time: { created: turn.startedAt, completed: now },
      parentID: turn.anchors.userMessageId,
      mode: "build",
      agent: "acp-agent",
      // 整行覆盖写回必须保留 anchor，否则完成后冷合并丢失本轮归属（§12.4 第 1 条）。
      anchor: { turnId: turn.anchors.turnId },
      path: { cwd: workspacePath, root: workspacePath },
      cost: 0,
      tokens: {
        input: usage?.inputTokens ?? 0,
        output: usage?.outputTokens ?? 0,
        reasoning: usage?.thoughtTokens ?? 0,
        cache: {
          read: usage?.cachedReadTokens ?? 0,
          write: usage?.cachedWriteTokens ?? 0,
        },
      },
      finish: stopReason,
      metadata: { acpBackend: true },
    })
    .catch(logWriteFailure);
}
