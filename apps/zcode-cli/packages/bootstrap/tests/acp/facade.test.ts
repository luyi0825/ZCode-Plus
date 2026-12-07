import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createInMemorySessionEventStore,
  createSessionId,
  SessionEventType,
  type AcpFileChangesPayload,
  type MessagePart,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionId,
  type SessionStorePort,
  type LoggerFactory,
} from "@zcode/contracts";
import type { PermissionBrokerPort } from "@zcode/contracts";
import type { SessionEvent } from "@zcode/contracts";
import { createAcpApp, createAcpChildExecutor } from "../../src/app/acp/app.js";
import { createZCodeApp } from "../../src/app/create-app.js";
import { AcpUnsupportedCommandError } from "../../src/app/acp/contract.js";
import type { ZCodeAppOptions } from "../../src/app/types.js";

const fixturePath = fileURLToPath(new URL("./fixtures/acp-test-agent.mjs", import.meta.url));

/** 最小内存 sessionStore：只覆盖 facade 实际调用的方法。 */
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
  return { store: store as unknown as SessionStorePort, sessions, messages, parts, entries };
}

function baseOptions(store: SessionStorePort, broker?: PermissionBrokerPort): ZCodeAppOptions {
  return {
    agentBackend: { kind: "acp", command: process.execPath, args: [fixturePath] },
    runtimeConfig: { workingDirectory: process.cwd() },
    sessionStore: store,
    ...(broker ? { permissionBroker: broker } : {}),
  } as ZCodeAppOptions;
}

const allowBroker: PermissionBrokerPort = {
  requestPermission: async () => ({ decision: "allow" }),
};
const denyBroker: PermissionBrokerPort = {
  requestPermission: async () => ({ decision: "deny", reason: "用户拒绝" }),
};

const loggerFactory: LoggerFactory = {
  createLogger: () => ({
    debug() {},
    info() {},
    warn() {},
    error() {},
    child() {
      return this;
    },
  }),
  withContext: () => loggerFactory,
  setLevel() {},
};

async function collectTurn(app: Awaited<ReturnType<typeof createAcpApp>>) {
  const events: SessionEvent[] = [];
  app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
  const started = await app.sendInput("列出文件");
  expect(started.kind).toBe("started_turn");
  if (started.kind !== "started_turn") throw new Error("unreachable");
  const result = await started.completion;
  return { events, result };
}

describe("createAcpApp 全链路（spawn 测试 agent）", () => {
  it("流式 turn：事件顺序、消息/部件持久化、projection 终态", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store, allowBroker));
    try {
      const { events, result } = await collectTurn(app);
      const types = events.map((event) => event.type);
      // SessionCreated 经订阅回放可见（见「订阅回放」用例）；这里以落盘会话行为准。
      expect(memory.sessions.has(app.sessionId)).toBe(true);
      expect(types).toContain(SessionEventType.TurnStarted);
      expect(types).toContain(SessionEventType.ModelStreaming);
      expect(types).toContain(SessionEventType.ToolCallScheduled);
      expect(types).toContain(SessionEventType.ToolCallResult);
      expect(types).toContain(SessionEventType.PermissionRequested);
      expect(types).toContain(SessionEventType.PermissionResolved);
      expect(types.at(-1)).toBe(SessionEventType.TurnComplete);
      expect(result.response).toBe("echo: 列出文件 done");
      // user + assistant 消息落盘；assistant 带文本块与 completed 工具块。
      const persisted = await memory.store.messages({ sessionID: app.sessionId });
      expect(persisted).toHaveLength(2);
      const assistant = persisted.find((message) => message.info.role === "assistant");
      expect(
        assistant?.parts.some(
          (part) => part.type === "text" && part.text === "echo: 列出文件 done",
        ),
      ).toBe(true);
      expect(
        assistant?.parts.some((part) => part.type === "tool" && part.state.status === "completed"),
      ).toBe(true);
      // ACP entry 随会话持久化（冷恢复事实源）。
      expect(memory.entries.some((entry) => entry.type === "runtime/acp_session")).toBe(true);
      const projection = await app.runtime.getProjection();
      expect(projection.status).toBe("idle");
    } finally {
      await app.close?.();
    }
  });

  it("ACP child executor 持久化后回报 ready，并按所选模型运行与恢复", async () => {
    const memory = createMemoryStore();
    const eventStore = createInMemorySessionEventStore();
    const sessionId = "sess_acp_child_executor" as SessionId;
    const traceContext = { traceId: crypto.randomUUID(), sessionId };
    const requestPermission = vi.fn<PermissionBrokerPort["requestPermission"]>(async () => ({
      decision: "allow",
    }));
    const permissionBroker: PermissionBrokerPort = { requestPermission };
    const config = {
      kind: "acp" as const,
      id: "fixture",
      displayName: "Fixture",
      command: process.execPath,
      args: [fixturePath],
      env: { ACP_TEST_MODELS: "1" },
    };
    const executor = createAcpChildExecutor({
      resolveBackend: (backendId) => (backendId === "fixture" ? config : undefined),
      version: "0.0.0",
      sessionStore: memory.store,
      eventStore,
      permissionBroker,
    });
    let ready = false;
    const first = await executor.run({
      agentId: "agent-child",
      executionId: "execution-1",
      agentType: "reviewer",
      backendId: "fixture",
      modelId: "model-b",
      sessionId,
      parentSessionId: createSessionId("sess_acp_parent"),
      systemPrompt: "ACP system instructions",
      prompt: "child prompt",
      workingDirectory: process.cwd(),
      workspaceRoot: process.cwd(),
      traceContext,
      permissionBroker,
      onSessionReady: async () => {
        expect(memory.sessions.has(sessionId)).toBe(true);
        expect(memory.entries.some((entry) => entry.type === "runtime/acp_session")).toBe(true);
        ready = true;
      },
    });
    expect(ready).toBe(true);
    expect(first.response).toContain("ACP system instructions\n\nchild prompt");
    expect(first.response).toContain("[model=model-b]");
    expect(first.events.at(-1)?.type).toBe(SessionEventType.TurnComplete);
    expect(first.events.map((event) => event.type)).toContain(SessionEventType.PermissionRequested);
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(await memory.store.messages({ sessionID: sessionId })).toHaveLength(2);

    const resumed = await executor.run({
      agentId: "agent-child",
      executionId: "execution-2",
      agentType: "reviewer",
      backendId: "fixture",
      modelId: "model-b",
      sessionId,
      parentSessionId: createSessionId("sess_acp_parent"),
      prompt: "resume prompt",
      workingDirectory: process.cwd(),
      workspaceRoot: process.cwd(),
      traceContext,
      permissionBroker,
      resumeFromStore: true,
    });
    expect(resumed.response).toContain("echo: resume prompt");
    expect(resumed.response).not.toContain("REPLAYED_HISTORY");
    expect(resumed.events.at(-1)?.type).toBe(SessionEventType.TurnComplete);
  });

  it("Protocol ACP 父会话补默认 loggerFactory 后 new/load 注入受控 MCP，ACP child 不注入", async () => {
    const memory = createMemoryStore();
    const sessionId = createSessionId("sess_acp_parent_mcp");
    const readSubagentRuntimeConfig = async () => ({
      kind: "ready" as const,
      profiles: [
        {
          name: "reviewer",
          description: "Reviewer",
          source: "user" as const,
          systemPrompt: "Review.",
          agentBackend: { kind: "acp" as const, backendId: "fixture", modelId: "model-b" },
        },
      ],
      builtInModelSelectionOverrides: {},
      pluginAgentModelSelectionOverrides: {},
      builtInAcpOverrides: {},
      pluginAgentAcpOverrides: {},
      acpBackends: {
        fixture: {
          kind: "acp" as const,
          id: "fixture",
          command: process.execPath,
          args: [fixturePath],
          env: { ACP_TEST_MODELS: "1" },
        },
      },
    });
    const parentOptions = {
      ...baseOptions(memory.store, allowBroker),
      sessionId,
      agentBackend: {
        kind: "acp" as const,
        command: process.execPath,
        args: [fixturePath],
        env: { ACP_TEST_REQUIRE_MCP: "zcode_subagents" },
      },
      readSubagentRuntimeConfig,
    } as ZCodeAppOptions;
    const parent = await createZCodeApp(parentOptions);
    try {
      const started = await parent.sendInput("parent turn");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
    } finally {
      await parent.close?.();
    }

    const resumed = await createZCodeApp({ ...parentOptions, resume: true });
    try {
      expect(resumed.sessionId).toBe(sessionId);
    } finally {
      await resumed.close?.();
    }

    const executor = createAcpChildExecutor({
      resolveBackend: () => ({
        kind: "acp",
        id: "fixture",
        command: process.execPath,
        args: [fixturePath],
        env: { ACP_TEST_FORBID_MCP: "1" },
      }),
      version: "0.0.0",
      sessionStore: memory.store,
      eventStore: createInMemorySessionEventStore(),
      permissionBroker: allowBroker,
    });
    const child = await executor.run({
      agentId: "agent-child-no-mcp",
      agentType: "reviewer",
      backendId: "fixture",
      sessionId: createSessionId("sess_acp_child_no_mcp"),
      parentSessionId: sessionId,
      prompt: "child turn",
      workingDirectory: process.cwd(),
      workspaceRoot: process.cwd(),
      traceContext: { traceId: crypto.randomUUID(), sessionId },
    });
    expect(child.response).toContain("child turn");
  });

  it("ACP child 启动失败保留 spawn 原始错误，不被连接关闭错误覆盖", async () => {
    const memory = createMemoryStore();
    const executor = createAcpChildExecutor({
      resolveBackend: () => ({
        kind: "acp",
        id: "missing",
        command: "definitely-missing-acp-command",
        displayName: "Missing",
      }),
      version: "0.0.0",
      sessionStore: memory.store,
      eventStore: createInMemorySessionEventStore(),
    });
    await expect(
      executor.run({
        agentId: "agent-child-missing",
        agentType: "reviewer",
        backendId: "missing",
        sessionId: createSessionId("sess_acp_child_missing"),
        parentSessionId: createSessionId("sess_acp_parent_missing"),
        prompt: "child turn",
        workingDirectory: process.cwd(),
        workspaceRoot: process.cwd(),
        traceContext: {
          traceId: crypto.randomUUID(),
          sessionId: createSessionId("sess_acp_parent_missing"),
        },
      }),
    ).rejects.toThrow(/spawn definitely-missing-acp-command ENOENT/u);
  });

  it("ACP child 初始化期间取消会关闭启动中的连接", async () => {
    const memory = createMemoryStore();
    const controller = new AbortController();
    const executor = createAcpChildExecutor({
      resolveBackend: () => ({
        kind: "acp",
        id: "fixture",
        command: process.execPath,
        args: [fixturePath],
        env: { ACP_TEST_INIT_DELAY_MS: "1000" },
      }),
      version: "0.0.0",
      sessionStore: memory.store,
      eventStore: createInMemorySessionEventStore(),
      permissionBroker: allowBroker,
    });
    const running = executor.run({
      agentId: "agent-child-cancel-start",
      agentType: "reviewer",
      backendId: "fixture",
      sessionId: createSessionId("sess_acp_child_cancel_start"),
      parentSessionId: createSessionId("sess_acp_parent_cancel_start"),
      prompt: "child turn",
      workingDirectory: process.cwd(),
      workspaceRoot: process.cwd(),
      traceContext: {
        traceId: crypto.randomUUID(),
        sessionId: createSessionId("sess_acp_parent_cancel_start"),
      },
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    const outcome = await Promise.race([
      running.then(
        () => "completed",
        () => "rejected",
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 500)),
    ]);
    await running.catch(() => undefined);
    expect(outcome).toBe("rejected");
  });

  it("draft admission：ensureSessionPersistedForExternalActivity 先落 session 行与 ACP entry（session_input 外键前置）", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store, allowBroker));
    try {
      // 首发前是 draft：session 行不在场（deferred 语义）。
      expect(app.runtime.isSessionPersisted()).toBe(false);
      expect(memory.sessions.has(app.sessionId)).toBe(false);
      // v4-bridge admitInputCommand 对 deferred draft 的同形调用；no-op 会让
      // session_input 账本（外键 → session(id)）FOREIGN KEY constraint failed。
      await app.runtime.ensureSessionPersistedForExternalActivity("你好");
      expect(memory.sessions.has(app.sessionId)).toBe(true);
      expect(app.runtime.isSessionPersisted()).toBe(true);
      expect(memory.entries.some((entry) => entry.type === "runtime/acp_session")).toBe(true);
      // 随后 sendInput 复用同一 session 行：消息正常落盘，不重复创建。
      const started = await app.sendInput("你好");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      expect(memory.sessions.size).toBe(1);
      const persisted = await memory.store.messages({ sessionID: app.sessionId });
      expect(persisted).toHaveLength(2);
    } finally {
      await app.close?.();
    }
  });

  it("订阅回放：迟到 sink 先收到 SessionCreated(seq 1)，turn 事件连续无缺口（gateway raw-seq drain 前置）", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store, allowBroker));
    try {
      const events: SessionEvent[] = [];
      app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
      // start() 早于订阅发出的 SessionCreated 必须回放：gateway 从 seq 1 连续 drain，
      // 缺 seq 1 会让后续全部事件滞留 gap buffer，助手回复永不进投影。
      expect(events[0]?.type).toBe(SessionEventType.SessionCreated);
      expect(events[0]?.sequenceNumber).toBe(1);
      const started = await app.sendInput("你好");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      expect(events.map((event) => event.sequenceNumber)).toEqual(
        Array.from({ length: events.length }, (_, index) => index + 1),
      );
      expect(events.at(-1)?.type).toBe(SessionEventType.TurnComplete);
    } finally {
      await app.close?.();
    }
  });

  it("事件账本：每条事件同步 append 到注入的 eventStore，水位=末条 seq（hydration 不重放已投影 live 事件）", async () => {
    const memory = createMemoryStore();
    // unbounded 排除 turn-window 淘汰干扰，断言账本与 sink 全等；生产默认 turn-window
    // 只淘汰瞬态 delta，latestSequenceNumber 水位语义不变（§12.4 第 9 条）。
    const eventStore = createInMemorySessionEventStore({ retention: "unbounded" });
    const app = await createAcpApp({
      ...baseOptions(memory.store, allowBroker),
      eventStore,
    });
    try {
      const events: SessionEvent[] = [];
      app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
      const started = await app.sendInput("你好");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      const stored = await eventStore.getEvents(app.sessionId);
      expect(stored.map((event) => event.id)).toEqual(events.map((event) => event.id));
      expect(stored.map((event) => event.sequenceNumber)).toEqual(
        Array.from({ length: stored.length }, (_, index) => index + 1),
      );
      // 水位必须等于末条 seq：gateway rehydrate 后只重放 seq > 水位 的 raw tail，
      // 水位为 0 会把已投影的 live 事件全量重放，产生幽灵 turnHeader/userInput。
      expect(await eventStore.getLatestSequenceNumber(app.sessionId)).toBe(events.length);
      expect(stored.at(-1)?.type).toBe(SessionEventType.TurnComplete);
    } finally {
      await app.close?.();
    }
  });

  it("文件变更摘要：成功 Edit 入参聚合为 AcpFileChanges，先于 TurnComplete 且入账本（§17）", async () => {
    const memory = createMemoryStore();
    const eventStore = createInMemorySessionEventStore({ retention: "unbounded" });
    const app = await createAcpApp({
      ...baseOptions(memory.store, allowBroker),
      eventStore,
    });
    try {
      const events: SessionEvent[] = [];
      app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
      const started = await app.sendInput("编辑文件");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      const types = events.map((event) => event.type);
      const acpIndex = types.indexOf(SessionEventType.AcpFileChanges);
      expect(acpIndex).toBeGreaterThanOrEqual(0);
      expect(acpIndex).toBeLessThan(types.indexOf(SessionEventType.TurnComplete));
      const payload = events[acpIndex]!.payload as AcpFileChangesPayload;
      expect(payload.files).toBe(1);
      expect(payload.additions).toBe(2);
      expect(payload.deletions).toBe(1);
      expect(payload.items[0]?.path).toBe("notes.md");
      expect(payload.items[0]?.patches.length).toBeGreaterThan(0);
      expect(payload.messageId).toBeTruthy();
      const stored = await eventStore.getEvents(app.sessionId);
      expect(stored.some((event) => event.type === SessionEventType.AcpFileChanges)).toBe(true);
    } finally {
      await app.close?.();
    }
  });

  it("文件变更摘要：失败 Edit 不入摘要，无 AcpFileChanges（§17.1）", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store, allowBroker));
    try {
      const events: SessionEvent[] = [];
      app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
      const started = await app.sendInput("编辑失败");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      expect(events.some((event) => event.type === SessionEventType.AcpFileChanges)).toBe(false);
    } finally {
      await app.close?.();
    }
  });

  it("transcript 锚点：user/assistant message 带 anchor.turnId，user 另带 origin/sourceCommandId（冷合并不重复合成 turn）", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store, allowBroker));
    try {
      const events: SessionEvent[] = [];
      app.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
      const started = await app.sendInput("你好", { inputId: "cmd-anchor-test" });
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      const runtimeTurnId = String(
        events.find((event) => event.type === SessionEventType.TurnStarted)?.turnId,
      );
      const persisted = await memory.store.messages({ sessionID: app.sessionId });
      const user = persisted.find((message) => message.info.role === "user");
      const assistant = persisted.find((message) => message.info.role === "assistant");
      // 缺 anchor.turnId 时冷合并无法把本轮持久消息判归内存权威 turn，
      // transcript 与 live 各合成一套 turnHeader/userInput（§12.4 第 1 条）。
      expect(user?.info.anchor?.turnId).toBe(runtimeTurnId);
      expect(user?.info.anchor?.origin).toBe("realUser");
      expect(user?.info.anchor?.sourceCommandId).toBe("cmd-anchor-test");
      // finalize 整行覆盖写回后 anchor 仍在。
      expect(assistant?.info.anchor?.turnId).toBe(runtimeTurnId);
    } finally {
      await app.close?.();
    }
  });

  it("权限拒绝 → 工具 failed → ToolCallError，turn 仍正常结束", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store, denyBroker));
    try {
      const { events } = await collectTurn(app);
      expect(events.map((event) => event.type)).toContain(SessionEventType.ToolCallError);
      expect(events.at(-1)?.type).toBe(SessionEventType.TurnComplete);
      const resolved = events.find((event) => event.type === SessionEventType.PermissionResolved);
      expect(resolved?.payload).toMatchObject({ decision: "deny" });
    } finally {
      await app.close?.();
    }
  });

  it("无 broker → 权限取消，工具 failed，不崩溃", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store));
    try {
      const { events } = await collectTurn(app);
      expect(events.map((event) => event.type)).toContain(SessionEventType.ToolCallError);
      expect(events.at(-1)?.type).toBe(SessionEventType.TurnComplete);
    } finally {
      await app.close?.();
    }
  });

  it("不支持命令显式拒绝（setModel/steerTurn/fork 面）", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(baseOptions(memory.store, allowBroker));
    try {
      expect(() => app.setModel({ providerId: "p", modelId: "m" } as never)).toThrow(
        AcpUnsupportedCommandError,
      );
      expect(() => app.steerTurn("x")).toThrow(AcpUnsupportedCommandError);
      expect(() => app.generateWorkspaceText({} as never)).toThrow(AcpUnsupportedCommandError);
      // admission：无模型目录且无选择 → listModels 空、getSessionModelSelection undefined。
      expect(app.listModels()).toEqual([]);
      expect(app.runtime.getSessionModelSelection()).toBeUndefined();
    } finally {
      await app.close?.();
    }
  });

  it("冷恢复：loadSession 回放被丢弃，无重复投影行", async () => {
    const memory = createMemoryStore();
    const first = await createAcpApp(baseOptions(memory.store, allowBroker));
    const firstSessionId = first.sessionId;
    await collectTurn(first);
    await first.close?.();
    // entry 必须在场，否则 resume 走 newSession，回放断言会空转。
    expect(memory.entries.some((entry) => entry.type === "runtime/acp_session")).toBe(true);
    // 用同一 sessionId + resume 重建：entry 在场 → loadSession 回放 REPLAYED_HISTORY。
    const resumed = await createAcpApp({
      ...baseOptions(memory.store, allowBroker),
      sessionId: firstSessionId,
      resume: true,
    } as ZCodeAppOptions);
    try {
      const events: SessionEvent[] = [];
      resumed.runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
      // 回放事件不得进入投影；新 turn 正常。
      const started = await resumed.sendInput("第二轮");
      if (started.kind !== "started_turn") throw new Error("unreachable");
      await started.completion;
      const streaming = events.filter((event) => event.type === SessionEventType.ModelStreaming);
      expect(
        streaming.some((event) =>
          (event.payload as { delta: string }).delta.includes("REPLAYED_HISTORY"),
        ),
      ).toBe(false);
      expect(events.map((event) => event.type)).toContain(SessionEventType.TurnComplete);
    } finally {
      await resumed.close?.();
    }
  });

  it("共存：同 workspace 两个 ACP 会话并行，id 映射与消息互不串话（§9.7）", async () => {
    const memory = createMemoryStore();
    const appA = await createAcpApp(baseOptions(memory.store, allowBroker));
    const appB = await createAcpApp(baseOptions(memory.store, allowBroker));
    try {
      expect(appA.sessionId).not.toBe(appB.sessionId);
      // 两个独立 agent 进程交错完成 turn；各自外部会话 id 必须不同。
      const [resultA, resultB] = await Promise.all([
        (async () => {
          const started = await appA.sendInput("甲");
          if (started.kind !== "started_turn") throw new Error("unreachable");
          return started.completion;
        })(),
        (async () => {
          const started = await appB.sendInput("乙");
          if (started.kind !== "started_turn") throw new Error("unreachable");
          return started.completion;
        })(),
      ]);
      expect(resultA.response).toBe("echo: 甲 done");
      expect(resultB.response).toBe("echo: 乙 done");
      const messagesA = await memory.store.messages({ sessionID: appA.sessionId });
      const messagesB = await memory.store.messages({ sessionID: appB.sessionId });
      expect(messagesA.some((message) => JSON.stringify(message).includes("乙"))).toBe(false);
      expect(messagesB.some((message) => JSON.stringify(message).includes("甲"))).toBe(false);
      const acpEntries = memory.entries.filter((entry) => entry.type === "runtime/acp_session");
      expect(acpEntries).toHaveLength(2);
      const externalIds = acpEntries.map(
        (entry) => (entry.data as { acpSessionId?: string }).acpSessionId,
      );
      expect(externalIds[0]).toBeDefined();
      expect(externalIds[0]).not.toBe(externalIds[1]);
    } finally {
      await appA.close?.();
      await appB.close?.();
    }
  });
});
