import { PassThrough } from "node:stream";
import { Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { ClientSideConnection, ndJsonStream } from "@agentclientprotocol/sdk";
import type { AcpBridgeNotification } from "@zcode/shared";
import {
  AcpBridgeRequestError,
  AcpBridgeUnavailableError,
  runAcpAgentServer,
  type AcpBridgeClient,
} from "../../src/acp-entry/index.js";
import type { AcpEntrySessionMap } from "../../src/acp-entry/sessionMap.js";

type BridgeRequest = { method: string; params: unknown };

/** 应用侧的替身：记录请求，按测试脚本来回应答，并能主动推送通知。 */
function createFakeBridge() {
  const notificationListeners = new Set<(notification: AcpBridgeNotification) => void>();
  const closeListeners = new Set<() => void>();
  const requests: BridgeRequest[] = [];
  let respond: (request: BridgeRequest) => Promise<unknown> = async () => ({});
  const client: AcpBridgeClient = {
    request: async (method, params) => {
      const request = { method, params };
      requests.push(request);
      return respond(request) as never;
    },
    onNotification: (listener) => {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onClose: (listener) => {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    dispose: () => {},
  };
  return {
    requests,
    client,
    respondWith(handler: (request: BridgeRequest) => Promise<unknown>) {
      respond = handler;
    },
    notify: (notification: AcpBridgeNotification) => {
      for (const listener of notificationListeners) listener(notification);
    },
    disconnect: () => {
      for (const listener of closeListeners) listener();
    },
  };
}

/** 内存版对应表：与落盘版行为一致，只是不写文件。 */
function memorySessionMap(): AcpEntrySessionMap {
  const byAcp = new Map<string, string>();
  const byZcode = new Map<string, string>();
  return {
    acpSessionId: (zcodeSessionId) => byZcode.get(zcodeSessionId),
    zcodeSessionId: (acpSessionId) => byAcp.get(acpSessionId),
    record: async (acpSessionId, zcodeSessionId) => {
      byAcp.set(acpSessionId, zcodeSessionId);
      byZcode.set(zcodeSessionId, acpSessionId);
    },
  };
}

/** 等待一个事件循环拍，让已经在途的请求与通知先送达。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** 启动被测的 agent，并用 SDK 的客户端连接驱动它。 */
async function startAgent(bridge: AcpBridgeClient, sessions = memorySessionMap()) {
  const agentInput = new PassThrough();
  const agentOutput = new PassThrough();
  const updates: Array<{ sessionId: string; update: Record<string, unknown> }> = [];
  const done = runAcpAgentServer({
    bridge,
    sessions,
    stdin: agentInput,
    stdout: agentOutput,
  });
  const client = new ClientSideConnection(
    () => ({
      sessionUpdate: async (params) => {
        updates.push(params as never);
      },
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      readTextFile: async () => {
        throw new Error("not used");
      },
      writeTextFile: async () => {
        throw new Error("not used");
      },
      createTerminal: async () => {
        throw new Error("not used");
      },
    }),
    ndJsonStream(Writable.toWeb(agentInput), Readable.toWeb(agentOutput)),
  );
  await client.initialize({ protocolVersion: 1, clientCapabilities: {} });
  const close = async () => {
    agentInput.end();
    await done;
  };
  return { client, updates, close };
}

describe("acp-entry agent server", () => {
  it("creates the ZCode session on the first prompt and streams the turn", async () => {
    const bridge = createFakeBridge();
    bridge.respondWith(async (request) => {
      if (request.method === "listModels")
        return { models: [{ modelId: "p/m", name: "m" }], currentModelId: "p/m" };
      if (request.method === "newSession") {
        // 与真实 Host 一致：应答之前就可能开始推送这一轮的内容。
        bridge.notify({
          method: "rows",
          params: {
            sessionId: "zcode-1",
            rows: [{ rowId: 2, kind: "text", text: "在", state: "streaming" }],
          },
        });
        return { sessionId: "zcode-1" };
      }
      throw new Error(`unexpected request: ${request.method}`);
    });
    const { client, updates, close } = await startAgent(bridge.client);
    try {
      const session = await client.newSession({ cwd: "/work/repo", mcpServers: [] });
      expect(session.sessionId).toMatch(/^zcode-acp-/);
      expect(session.models?.availableModels).toEqual([{ modelId: "p/m", name: "m" }]);

      await client.unstable_setSessionModel({ sessionId: session.sessionId, modelId: "p/m" });
      const turn = client.prompt({
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "列出文件" }],
      });
      await settle();
      bridge.notify({
        method: "text",
        params: { sessionId: "zcode-1", rowId: 2, append: "处理" },
      });
      bridge.notify({
        method: "turn",
        params: { sessionId: "zcode-1", state: "completed" },
      });

      expect(await turn).toEqual({ stopReason: "end_turn" });
      expect(bridge.requests.map((request) => request.method)).toEqual([
        "listModels",
        "newSession",
      ]);
      expect(bridge.requests[1]?.params).toEqual({
        cwd: "/work/repo",
        text: "列出文件",
        model: "p/m",
      });
      expect(updates).toEqual([
        {
          sessionId: session.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "在" } },
        },
        {
          sessionId: session.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "处理" },
          },
        },
      ]);
    } finally {
      await close();
    }
  });

  it("sends later prompts to the existing ZCode session and resolves a cancelled turn", async () => {
    const bridge = createFakeBridge();
    bridge.respondWith(async (request) =>
      request.method === "listModels" ? { models: [], currentModelId: null } : {},
    );
    const sessions: AcpEntrySessionMap = {
      acpSessionId: (zcodeSessionId) => (zcodeSessionId === "zcode-1" ? "acp-1" : undefined),
      zcodeSessionId: (acpSessionId) => (acpSessionId === "acp-1" ? "zcode-1" : undefined),
      record: async () => {},
    };
    const { client, close } = await startAgent(bridge.client, sessions);
    try {
      await client.loadSession({ sessionId: "acp-1", cwd: "/work/repo", mcpServers: [] });
      const turn = client.prompt({
        sessionId: "acp-1",
        prompt: [{ type: "text", text: "继续" }],
      });
      await settle();
      expect(bridge.requests).toEqual([
        { method: "sendText", params: { sessionId: "zcode-1", text: "继续" } },
      ]);

      void client.cancel({ sessionId: "acp-1" });
      // 取消先转成对 ZCode 会话的 cancel 请求；ZCode 随后把这一轮标记为已中断。
      await settle();
      expect(bridge.requests.at(-1)).toEqual({
        method: "cancel",
        params: { sessionId: "zcode-1" },
      });
      bridge.notify({
        method: "turn",
        params: { sessionId: "zcode-1", state: "interrupted" },
      });
      expect(await turn).toEqual({ stopReason: "cancelled" });
    } finally {
      await close();
    }
  });

  it("tells the client to open ZCode when the app is not running", async () => {
    const bridge = createFakeBridge();
    bridge.respondWith(async () => {
      throw new AcpBridgeUnavailableError("ZCode 桌面应用未运行，请先打开 ZCode");
    });
    const { client, close } = await startAgent(bridge.client);

    // ACP 的错误应答把原因放在 data 里。
    const failure = await client
      .newSession({ cwd: "/work/repo", mcpServers: [] })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ data: expect.stringContaining("请先打开 ZCode") });
    await close();
  });

  it("writes the reason into the conversation when a prompt cannot be sent", async () => {
    const bridge = createFakeBridge();
    bridge.respondWith(async () => {
      throw new AcpBridgeRequestError(
        "project_not_found",
        "This folder is not a ZCode project. Add it as a project in ZCode first.",
      );
    });
    const { client, updates, close } = await startAgent(bridge.client);
    try {
      // 首个 prompt 才会在 ZCode 创建会话，所以这里要先让「新建会话」那一步的模型查询成功。
      bridge.respondWith(async (request) => {
        if (request.method === "listModels") return { models: [], currentModelId: null };
        throw new AcpBridgeRequestError(
          "project_not_found",
          "This folder is not a ZCode project. Add it as a project in ZCode first.",
        );
      });
      const session = await client.newSession({ cwd: "/work/other", mcpServers: [] });

      expect(
        await client.prompt({
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: "你好" }],
        }),
      ).toEqual({ stopReason: "end_turn" });
      expect(updates.at(-1)?.update).toMatchObject({
        sessionUpdate: "agent_message_chunk",
        content: { text: expect.stringContaining("添加为项目") },
      });
    } finally {
      await close();
    }
  });

  it("ends the pending turn as cancelled when the connection to the app drops", async () => {
    const bridge = createFakeBridge();
    bridge.respondWith(async (request) =>
      request.method === "listModels"
        ? { models: [], currentModelId: null }
        : { sessionId: "zcode-1" },
    );
    const { client, close } = await startAgent(bridge.client);
    try {
      const session = await client.newSession({ cwd: "/work/repo", mcpServers: [] });
      const turn = client.prompt({
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "你好" }],
      });
      await settle();

      bridge.disconnect();
      expect(await turn).toEqual({ stopReason: "cancelled" });
    } finally {
      await close();
    }
  });
});
