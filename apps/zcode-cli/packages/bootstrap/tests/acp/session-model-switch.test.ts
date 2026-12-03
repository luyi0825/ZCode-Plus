// ACP 会话内模型切换回归（docs/acp-agent-backend.md §16）：
// runtime.switchModel 单一写路径（成功/noop/不可用/无清单）、facade 投影状态与持久化、
// switchModelConfig 命令 ACP 分支与 fail-closed 边界、投影 AcpModelChanged reducer 与种子守卫。
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  type EventId,
  type MessagePart,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionId,
  type SessionStorePort,
  type TraceId,
} from "@zcode/contracts";
import type { CommandEnvelope } from "@zcode/shared/zcode-protocol-v4";
import { conversationSnapshotSchema } from "@zcode/shared/zcode-protocol-v4";
import { createAcpApp } from "../../src/app/acp/app.js";
import type { ZCodeApp, ZCodeAppOptions } from "../../src/app/types.js";
import { modelConfigHandlers } from "../../src/zcode-protocol-v4/commands/handlers/model-config.js";
import type {
  V4CommandCoreHost,
  V4SessionRecordView,
} from "../../src/zcode-protocol-v4/commands/types.js";
import { ProductProjection, V4CommandNoopError } from "../../src/zcode-protocol-v4/index.js";

const fixturePath = fileURLToPath(new URL("./fixtures/acp-test-agent.mjs", import.meta.url));
const BACKEND_ID = "custom:qoder";
const BACKEND_NAME = "Qoder CLI";

function createMemoryStore() {
  const sessions = new Map<string, unknown>();
  const messages = new Map<string, MessageWithParts["info"]>();
  const parts = new Map<string, MessagePart>();
  const entries: SessionEntryInfo[] = [];
  const store = {
    async getSession(id: SessionId) {
      return sessions.get(id) ?? null;
    },
    async createSession(input: { id: SessionId }) {
      sessions.set(input.id, input);
      return input;
    },
    async updateSession(input: { id: SessionId; title?: string }) {
      const existing = sessions.get(id) as Record<string, unknown> | undefined;
      const next = { ...existing, ...input };
      sessions.set(input.id, next);
      return next;
    },
    async saveMessage(info: MessageWithParts["info"]) {
      messages.set(info.id, info);
    },
    async savePart(part: MessagePart) {
      parts.set(part.id, part);
    },
    async messages(input: { sessionID: SessionId }) {
      return [...messages.values()]
        .filter((info) => info.sessionID === input.sessionID)
        .map((info) => ({
          info,
          parts: [...parts.values()].filter((part) => part.messageID === info.id),
        }));
    },
    async saveSessionEntry(entry: SessionEntryInfo) {
      const index = entries.findIndex((candidate) => candidate.id === entry.id);
      if (index >= 0) entries[index] = entry;
      else entries.push(entry);
    },
    async sessionEntries(input: { sessionID: SessionId; type?: string }) {
      return entries.filter(
        (entry) =>
          entry.sessionID === input.sessionID &&
          (input.type === undefined || entry.type === input.type),
      );
    },
  };
  return { store: store as unknown as SessionStorePort, entries };
}

function switchOptions(
  store: SessionStorePort,
  overrides?: { exposeModels?: boolean; modelId?: string },
): ZCodeAppOptions {
  return {
    agentBackend: {
      kind: "acp",
      command: process.execPath,
      args: [fixturePath],
      id: BACKEND_ID,
      displayName: BACKEND_NAME,
      ...(overrides?.exposeModels === false ? {} : { env: { ACP_TEST_MODELS: "1" } }),
      ...(overrides?.modelId ? { modelId: overrides.modelId } : {}),
    },
    runtimeConfig: { workingDirectory: process.cwd() },
    sessionStore: store,
    permissionBroker: { requestPermission: async () => ({ decision: "allow" }) },
  } as ZCodeAppOptions;
}

function recordOf(app: ZCodeApp): V4SessionRecordView {
  return {
    app,
    traceContext: { traceId: app.traceId as TraceId, sessionId: app.sessionId },
    workspace: { workspacePath: process.cwd() },
    persistence: "deferred",
  } as V4SessionRecordView;
}

function hostOf(record: V4SessionRecordView): V4CommandCoreHost {
  return { getRecord: (id) => (id === record.app.sessionId ? record : undefined) };
}

function envelope(sessionId: string, payload: unknown): CommandEnvelope {
  return {
    type: "switchModelConfig",
    payload,
    sessionId,
    commandId: "cmd-1",
    baseRevision: 0,
  } as unknown as CommandEnvelope;
}

function acpEntry(entries: SessionEntryInfo[], sessionId: SessionId) {
  return entries.find(
    (entry) => entry.type === "runtime/acp_session" && entry.sessionID === sessionId,
  );
}

function modelChangedEvents(events: SessionEvent[]): SessionEvent[] {
  return events.filter((event) => event.type === SessionEventType.AcpModelChanged);
}

describe("runtime.switchModel 单一写路径（§16.3）", () => {
  it("切换成功：setSessionModel 生效、发 AcpModelChanged、持久化、后续 turn 用新模型", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(switchOptions(memory.store));
    const events: SessionEvent[] = [];
    app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
    try {
      const result = await app.setAgentBackendModel!("model-b");
      expect(result).toEqual({ changed: true, previousModelId: "model-a" });
      const changed = modelChangedEvents(events);
      expect(changed).toHaveLength(1);
      expect(changed[0]!.payload).toEqual({
        modelId: "model-b",
        previousModelId: "model-a",
        backendId: BACKEND_ID,
        backendName: BACKEND_NAME,
      });
      expect(app.getAgentBackendState!()).toMatchObject({
        id: BACKEND_ID,
        name: BACKEND_NAME,
        modelId: "model-b",
      });
      const entry = acpEntry(memory.entries, app.sessionId);
      expect((entry?.data as { modelId?: string; id?: string }).modelId).toBe("model-b");
      expect((entry?.data as { id?: string }).id).toBe(BACKEND_ID);
      const started = await app.sendInput("切换后");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      expect((await started.completion).response).toContain("[model=model-b]");
    } finally {
      await app.close?.();
    }
  });

  it("同值切换：changed=false，不发事件、不改持久化", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(switchOptions(memory.store));
    const events: SessionEvent[] = [];
    app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
    try {
      const result = await app.setAgentBackendModel!("model-a");
      expect(result).toEqual({ changed: false, previousModelId: "model-a" });
      expect(modelChangedEvents(events)).toHaveLength(0);
      expect(app.getAgentBackendState!().modelId).toBe("model-a");
    } finally {
      await app.close?.();
    }
  });

  it("目标模型不在可用清单：可读拒绝，状态与持久化不变", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(switchOptions(memory.store));
    const events: SessionEvent[] = [];
    app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
    try {
      // entry 在首个 turn 才落盘（sessionPersisted 语义），先跑一轮建立持久化基线。
      const started = await app.sendInput("基线");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      await expect(app.setAgentBackendModel!("model-gone")).rejects.toThrow(
        "不在外部 ACP agent 的可用模型清单中",
      );
      expect(modelChangedEvents(events)).toHaveLength(0);
      expect(app.getAgentBackendState!().modelId).toBe("model-a");
      expect(
        (acpEntry(memory.entries, app.sessionId)?.data as { modelId?: string }).modelId,
      ).toBe("model-a");
    } finally {
      await app.close?.();
    }
  });

  it("agent 未暴露模型清单：可读拒绝（不静默 no-op）", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(switchOptions(memory.store, { exposeModels: false }));
    try {
      await expect(app.setAgentBackendModel!("model-b")).rejects.toThrow("未暴露模型清单");
    } finally {
      await app.close?.();
    }
  });

  it("resume：注册表 id 与持久化模型随恢复投影（§16.2）", async () => {
    const memory = createMemoryStore();
    const first = await createAcpApp(switchOptions(memory.store, { modelId: "model-b" }));
    const sessionId = first.sessionId;
    // entry 在首个 turn 才落盘：先跑一轮，resume 才有持久化状态可读。
    const started = await first.sendInput("持久化");
    if (started.kind !== "started_turn") throw new Error("unreachable");
    await started.completion;
    await first.close?.();
    // 恢复 config 不带 id/displayName（注册表条目可能已删）：投影仍能从持久化 entry 定位后端。
    const resumed = await createAcpApp({
      ...switchOptions(memory.store),
      agentBackend: {
        kind: "acp",
        command: process.execPath,
        args: [fixturePath],
        env: { ACP_TEST_MODELS: "1" },
      },
      sessionId,
      resume: true,
    } as ZCodeAppOptions);
    try {
      expect(resumed.getAgentBackendState!()).toMatchObject({
        id: BACKEND_ID,
        name: BACKEND_NAME,
        modelId: "model-b",
      });
    } finally {
      await resumed.close?.();
    }
  });
});

describe("switchModelConfig 命令 ACP 分支（§16.3）", () => {
  it("ACP + agentBackendModelId：经 facade 专用通道切换成功", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(switchOptions(memory.store));
    try {
      await expect(
        modelConfigHandlers.switchModelConfig(
          hostOf(recordOf(app)),
          envelope(app.sessionId, {
            provider: "",
            model: "",
            thought: "",
            agentBackendModelId: "model-b",
          }),
        ),
      ).resolves.toBeUndefined();
      expect(app.getAgentBackendState!().modelId).toBe("model-b");
    } finally {
      await app.close?.();
    }
  });

  it("ACP 携带原生 provider/model（无 agentBackendModelId）：可读拒绝", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(switchOptions(memory.store));
    try {
      await expect(
        modelConfigHandlers.switchModelConfig(
          hostOf(recordOf(app)),
          envelope(app.sessionId, { provider: "prov-a", model: "model-1", thought: "" }),
        ),
      ).rejects.toThrow("必须携带 agentBackendModelId");
    } finally {
      await app.close?.();
    }
  });

  it("ACP 同值切换：V4CommandNoopError(config.unchanged)", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(switchOptions(memory.store));
    try {
      await expect(
        modelConfigHandlers.switchModelConfig(
          hostOf(recordOf(app)),
          envelope(app.sessionId, {
            provider: "",
            model: "",
            thought: "",
            agentBackendModelId: "model-a",
          }),
        ),
      ).rejects.toMatchObject({ reasonCode: "config.unchanged" });
    } finally {
      await app.close?.();
    }
  });

  it("原生会话携带 agentBackendModelId：fail-closed 拒绝（不静默忽略）", async () => {
    const nativeApp = {
      sessionId: "s-native",
      traceId: "trace-native",
    } as unknown as ZCodeApp;
    await expect(
      modelConfigHandlers.switchModelConfig(
        hostOf(recordOf(nativeApp)),
        envelope("s-native", {
          provider: "prov-a",
          model: "model-1",
          thought: "",
          agentBackendModelId: "model-b",
        }),
      ),
    ).rejects.toThrow("仅适用于 ACP 会话后端");
  });
});

// ── 投影：种子 + AcpModelChanged reducer（§16.2/§16.4）──

function makeEvent(seq: number, payload: unknown): SessionEvent {
  return {
    id: `event-${seq}` as EventId,
    sessionId: "session-1" as SessionId,
    type: SessionEventType.AcpModelChanged,
    timestamp: new Date(1_700_000_000_000 + seq * 1000),
    traceId: "trace-1" as TraceId,
    sequenceNumber: seq,
    payload,
  };
}

const BACKEND_SEED = {
  provider: "",
  model: "",
  mode: "build",
  agentBackend: { id: BACKEND_ID, name: BACKEND_NAME, modelId: "model-a" },
};

describe("投影 agentBackend（§16.2）", () => {
  it("种子填充创建期后端事实：config 就位、revision 不动、schema 合法", () => {
    const projection = new ProductProjection("session-1", "epoch-1");
    projection.seedConfig(BACKEND_SEED);
    const snapshot = projection.getSnapshot();
    expect(snapshot.config.agentBackend).toEqual({
      id: BACKEND_ID,
      name: BACKEND_NAME,
      modelId: "model-a",
    });
    expect(snapshot.revision).toBe(0);
    expect(() => conversationSnapshotSchema.parse(snapshot)).not.toThrow();
  });

  it("AcpModelChanged：config.agentBackend.modelId 更新并产 state.updated delta", () => {
    const projection = new ProductProjection("session-1", "epoch-1");
    projection.seedConfig(BACKEND_SEED);
    const deltas = projection.applyEvent(
      makeEvent(1, {
        modelId: "model-b",
        previousModelId: "model-a",
        backendId: BACKEND_ID,
        backendName: BACKEND_NAME,
      }),
    );
    expect(deltas.some((delta) => delta.op === "state.updated")).toBe(true);
    const snapshot = projection.getSnapshot();
    expect(snapshot.config.agentBackend).toEqual({
      id: BACKEND_ID,
      name: BACKEND_NAME,
      modelId: "model-b",
    });
    expect(snapshot.revision).toBeGreaterThan(0);
    expect(() => conversationSnapshotSchema.parse(snapshot)).not.toThrow();
  });

  it("事件触碰后种子不覆盖：冷恢复重放序在前时日志值保持权威", () => {
    const projection = new ProductProjection("session-1", "epoch-1");
    projection.applyEvent(makeEvent(1, { modelId: "model-b", backendId: BACKEND_ID }));
    projection.seedConfig(BACKEND_SEED);
    expect(projection.getSnapshot().config.agentBackend?.modelId).toBe("model-b");
  });

  it("事件缺 backendId/backendName：沿用投影既有值（旧 runtime 兼容）", () => {
    const projection = new ProductProjection("session-1", "epoch-1");
    projection.seedConfig(BACKEND_SEED);
    projection.applyEvent(makeEvent(1, { modelId: "model-b" }));
    expect(projection.getSnapshot().config.agentBackend).toEqual({
      id: BACKEND_ID,
      name: BACKEND_NAME,
      modelId: "model-b",
    });
  });

  it("同值事件幂等：不产 delta", () => {
    const projection = new ProductProjection("session-1", "epoch-1");
    projection.seedConfig(BACKEND_SEED);
    const deltas = projection.applyEvent(
      makeEvent(1, { modelId: "model-a", backendId: BACKEND_ID, backendName: BACKEND_NAME }),
    );
    expect(deltas).toEqual([]);
  });

  it("旧 Host 种子无 id：仅名称/模型展示，schema 合法（fail-closed 由 UI 消费）", () => {
    const projection = new ProductProjection("session-1", "epoch-1");
    projection.seedConfig({
      provider: "",
      model: "",
      mode: "build",
      agentBackend: { name: BACKEND_NAME, modelId: "model-a" },
    });
    const snapshot = projection.getSnapshot();
    expect(snapshot.config.agentBackend).toEqual({ name: BACKEND_NAME, modelId: "model-a" });
    expect(() => conversationSnapshotSchema.parse(snapshot)).not.toThrow();
  });
});