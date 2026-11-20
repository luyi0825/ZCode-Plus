// ACP configOptions / 模式映射 / 思考程度回归（docs/acp-agent-backend.md §18/§19）。
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  type AcpBackendConfigChangedPayload,
  type MessagePart,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionId,
  type SessionStorePort,
} from "@zcode/contracts";
import { resolveAcpAgentMode } from "@zcode/shared";
import { createAcpApp } from "../../src/app/acp/app.js";
import type { ZCodeAppOptions } from "../../src/app/types.js";

const fixturePath = fileURLToPath(new URL("./fixtures/acp-test-agent.mjs", import.meta.url));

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
      const existing = sessions.get(input.id) as Record<string, unknown> | undefined;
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

function baseOptions(store: SessionStorePort, env?: Record<string, string>): ZCodeAppOptions {
  return {
    agentBackend: {
      kind: "acp",
      command: process.execPath,
      args: [fixturePath],
      ...(env ? { env } : {}),
    },
    runtimeConfig: { workingDirectory: process.cwd() },
    sessionStore: store,
  } as ZCodeAppOptions;
}

async function startApp(env?: Record<string, string>) {
  const memory = createMemoryStore();
  const app = await createAcpApp(baseOptions(memory.store, env));
  const events: SessionEvent[] = [];
  app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
  return { app, events, memory };
}

function configEvents(events: SessionEvent[]): AcpBackendConfigChangedPayload[] {
  return events
    .filter((event) => event.type === SessionEventType.AcpBackendConfigChanged)
    .map((event) => event.payload as AcpBackendConfigChangedPayload);
}

describe("ACP configOptions 链路（§18）", () => {
  it("newSession 响应捕获 configOptions/modes 并在 SessionCreated 后投影", async () => {
    const { app, events } = await startApp();
    try {
      const types = events.map((event) => event.type);
      const configIndex = types.indexOf(SessionEventType.AcpBackendConfigChanged);
      expect(configIndex).toBeGreaterThan(types.indexOf(SessionEventType.SessionCreated));
      const payload = configEvents(events)[0]!;
      expect(payload.configOptions?.some((option) => option.category === "thought_level")).toBe(
        true,
      );
      expect(payload.availableModes?.map((mode) => mode.id)).toContain("auto");
      const state = app.getAgentBackendState!();
      expect(state.thoughtLevel).toBe("off");
      expect(state.modeId).toBe("default");
    } finally {
      await app.close?.();
    }
  });

  it("thought_level 会话内切换经 set_config_option 生效并回显", async () => {
    const { app, events } = await startApp();
    try {
      const result = await app.setAgentBackendThoughtLevel!("on");
      expect(result.changed).toBe(true);
      expect(app.getAgentBackendState!().thoughtLevel).toBe("on");
      expect(configEvents(events).at(-1)?.thoughtLevel).toBe("on");
      const noop = await app.setAgentBackendThoughtLevel!("on");
      expect(noop.changed).toBe(false);
      await expect(app.setAgentBackendThoughtLevel!("bogus")).rejects.toThrow(/可选清单/);
    } finally {
      await app.close?.();
    }
  });

  it("ZCode 模式词表映射 agent modes：guarded→auto，同值 noop", async () => {
    const { app, events } = await startApp();
    try {
      const result = await app.setAgentBackendMode!("guarded");
      expect(result.changed).toBe(true);
      expect(app.getAgentBackendState!().modeId).toBe("auto");
      expect(configEvents(events).at(-1)?.modeId).toBe("auto");
      expect((await app.setAgentBackendMode!("guarded")).changed).toBe(false);
    } finally {
      await app.close?.();
    }
  });

  it("无 thought_level 且未登记 effort flag 的 agent：思考切换可读拒绝", async () => {
    const { app } = await startApp({ ACP_TEST_NO_THOUGHT: "1" });
    try {
      expect(app.getAgentBackendState!().thoughtLevel).toBeUndefined();
      await expect(app.setAgentBackendThoughtLevel!("on")).rejects.toThrow(/不支持思考程度切换/);
    } finally {
      await app.close?.();
    }
  });

  it("创建期 thoughtLevel：entry 不得先于 session 行落盘（FOREIGN KEY 回归）", async () => {
    const memory = createMemoryStore();
    const order: string[] = [];
    const store = memory.store as unknown as SessionStorePort & {
      createSession: (input: { id: SessionId }) => Promise<unknown>;
      saveSessionEntry: (entry: SessionEntryInfo) => Promise<void>;
    };
    const origCreate = store.createSession.bind(store);
    const origEntry = store.saveSessionEntry.bind(store);
    store.createSession = async (input) => {
      order.push("session");
      return origCreate(input);
    };
    store.saveSessionEntry = async (entry) => {
      order.push("entry");
      return origEntry(entry);
    };
    const app = await createAcpApp({
      ...baseOptions(memory.store),
      agentBackend: {
        kind: "acp",
        command: process.execPath,
        args: [fixturePath],
        thoughtLevel: "on",
      },
    } as ZCodeAppOptions);
    try {
      // start() 内创建期思考切换不得写 entry（session 行尚未存在）。
      expect(order).toEqual([]);
      expect(app.getAgentBackendState!().thoughtLevel).toBe("on");
      const started = await app.sendInput("你好");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      expect(order[0]).toBe("session");
      expect(memory.entries.some((entry) => entry.type === "runtime/acp_session")).toBe(true);
    } finally {
      await app.close?.();
    }
  });
});

describe("ZCode 模式映射表（§18）", () => {
  const qoderModes = [
    { id: "default" },
    { id: "acceptEdits" },
    { id: "auto" },
    { id: "dontAsk" },
    { id: "yolo" },
  ];
  it("Qoder 无 plan：plan 映射缺失，其余档位可用", () => {
    expect(resolveAcpAgentMode("plan", qoderModes)).toBeUndefined();
    expect(resolveAcpAgentMode("build", qoderModes)).toBe("default");
    expect(resolveAcpAgentMode("guarded", qoderModes)).toBe("auto");
    expect(resolveAcpAgentMode("yolo", qoderModes)).toBe("yolo");
  });
  it("Kimi 有 plan：全档位可用", () => {
    const kimiModes = [{ id: "default" }, { id: "plan" }, { id: "auto" }, { id: "yolo" }];
    expect(resolveAcpAgentMode("plan", kimiModes)).toBe("plan");
  });
});