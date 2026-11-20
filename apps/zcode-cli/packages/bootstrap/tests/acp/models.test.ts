// 创建期 ACP 模型选择与探测（docs/acp-agent-backend.md §15）：
// fixture agent 以 ACP_TEST_MODELS=1 暴露 model-a/model-b 并实现 session/set_model，
// prompt 回显附带当前模型，断言「选定模型真正生效」而非仅协议往返。
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type {
  MessagePart,
  MessageWithParts,
  SessionEntryInfo,
  SessionId,
  SessionStorePort,
} from "@zcode/contracts";
import { createAcpApp } from "../../src/app/acp/app.js";
import { probeAcpAgentModels } from "../../src/app/acp/probe.js";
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

function modelsOptions(
  store: SessionStorePort,
  overrides?: { modelId?: string; exposeModels?: boolean },
): ZCodeAppOptions {
  return {
    agentBackend: {
      kind: "acp",
      command: process.execPath,
      args: [fixturePath],
      ...(overrides?.exposeModels === false ? {} : { env: { ACP_TEST_MODELS: "1" } }),
      ...(overrides?.modelId ? { modelId: overrides.modelId } : {}),
    },
    runtimeConfig: { workingDirectory: process.cwd() },
    sessionStore: store,
    permissionBroker: { requestPermission: async () => ({ decision: "allow" }) },
  } as ZCodeAppOptions;
}

async function turnResponse(app: Awaited<ReturnType<typeof createAcpApp>>): Promise<string> {
  const started = await app.sendInput("探测");
  if (started.kind !== "started_turn") throw new Error("unreachable");
  return (await started.completion).response;
}

function acpEntry(entries: SessionEntryInfo[], sessionId: SessionId) {
  return entries.find(
    (entry) => entry.type === "runtime/acp_session" && entry.sessionID === sessionId,
  );
}

describe("ACP 创建期模型选择（§15.4）", () => {
  it("选定非默认模型 → setSessionModel 生效并随 entry 持久化", async () => {
    const memory = createMemoryStore();
    const app = await createAcpApp(modelsOptions(memory.store, { modelId: "model-b" }));
    try {
      expect(await turnResponse(app)).toContain("[model=model-b]");
      const entry = acpEntry(memory.entries, app.sessionId);
      expect((entry?.data as { modelId?: string }).modelId).toBe("model-b");
    } finally {
      await app.close?.();
    }
  });

  it("选定模型等于 currentModelId → 免调用仍生效；未选模型 → 持久化 agent 默认", async () => {
    const memory = createMemoryStore();
    const explicit = await createAcpApp(modelsOptions(memory.store, { modelId: "model-a" }));
    const implicit = await createAcpApp(modelsOptions(memory.store));
    try {
      expect(await turnResponse(explicit)).toContain("[model=model-a]");
      expect(await turnResponse(implicit)).toContain("[model=model-a]");
      expect(
        (acpEntry(memory.entries, explicit.sessionId)?.data as { modelId?: string }).modelId,
      ).toBe("model-a");
      expect(
        (acpEntry(memory.entries, implicit.sessionId)?.data as { modelId?: string }).modelId,
      ).toBe("model-a");
    } finally {
      await explicit.close?.();
      await implicit.close?.();
    }
  });

  it("选定模型不在可用清单 → 创建可读拒绝（不静默回落默认）", async () => {
    const memory = createMemoryStore();
    await expect(
      createAcpApp(modelsOptions(memory.store, { modelId: "model-gone" })),
    ).rejects.toThrow("不在外部 ACP agent 的可用模型清单中");
  });

  it("agent 未暴露模型清单却指定模型 → 创建可读拒绝", async () => {
    const memory = createMemoryStore();
    await expect(
      createAcpApp(modelsOptions(memory.store, { modelId: "model-b", exposeModels: false })),
    ).rejects.toThrow("未暴露模型清单");
  });

  it("resume：entry 持久化模型与 agent 默认不同 → 重设生效", async () => {
    const memory = createMemoryStore();
    const first = await createAcpApp(modelsOptions(memory.store, { modelId: "model-b" }));
    const sessionId = first.sessionId;
    await turnResponse(first);
    await first.close?.();
    // 新 agent 进程的 loadSession 回到默认 model-a；config 不带 modelId，
    // 期望模型回退 entry 持久化值（真实链路由 server-operations 重建，语义一致）。
    const resumed = await createAcpApp({
      ...modelsOptions(memory.store),
      sessionId,
      resume: true,
    } as ZCodeAppOptions);
    try {
      expect(await turnResponse(resumed)).toContain("[model=model-b]");
    } finally {
      await resumed.close?.();
    }
  });

  it("resume：持久化模型已不可用 → warn + agent 默认，不阻断恢复", async () => {
    const memory = createMemoryStore();
    const first = await createAcpApp(modelsOptions(memory.store, { modelId: "model-b" }));
    const sessionId = first.sessionId;
    await turnResponse(first);
    await first.close?.();
    const entry = acpEntry(memory.entries, sessionId);
    (entry?.data as { modelId?: string }).modelId = "model-gone";
    const warnings: string[] = [];
    const resumed = await createAcpApp({
      ...modelsOptions(memory.store),
      sessionId,
      resume: true,
      loggerFactory: {
        createLogger: () => ({
          warn: (message: string) => warnings.push(message),
          error: () => {},
          info: () => {},
          debug: () => {},
        }),
      },
    } as unknown as ZCodeAppOptions);
    try {
      expect(await turnResponse(resumed)).toContain("[model=model-a]");
      expect(warnings.some((message) => message.includes("model unavailable"))).toBe(true);
    } finally {
      await resumed.close?.();
    }
  });
});

describe("probeAcpAgentModels（§15.2）", () => {
  it("暴露模型的 agent → 返回清单与 currentModelId，进程被终止", async () => {
    const result = await probeAcpAgentModels({
      command: process.execPath,
      args: [fixturePath],
      env: { ACP_TEST_MODELS: "1" },
      cwd: process.cwd(),
    });
    expect(result.currentModelId).toBe("model-a");
    expect(result.models.map((model) => model.modelId)).toEqual(["model-a", "model-b"]);
    expect(result.models[1]?.description).toBe("Second model");
  });

  it("未暴露模型的 agent → 空清单 + null（不是错误）", async () => {
    const result = await probeAcpAgentModels({
      command: process.execPath,
      args: [fixturePath],
      cwd: process.cwd(),
    });
    expect(result.models).toEqual([]);
    expect(result.currentModelId).toBeNull();
  });

  it("命令不可用 → 可读错误", async () => {
    await expect(
      probeAcpAgentModels({
        command: "zcode-acp-probe-missing-command",
        cwd: process.cwd(),
      }),
    ).rejects.toThrow("ACP 模型探测失败");
  });
});
