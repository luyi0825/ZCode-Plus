import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  AgentSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type Agent,
  type InitializeRequest,
  type RequestPermissionRequest,
  type Stream,
} from "@agentclientprotocol/sdk";
import { createAcpClient, createAcpConnection } from "../../src/acp/client.js";
import type { AcpBridgeEvent, AcpBridgeHandlers } from "../../src/acp/contract.js";

function createStreamPair(): [Stream, Stream] {
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  return [
    ndJsonStream(clientToAgent.writable, agentToClient.readable),
    ndJsonStream(agentToClient.writable, clientToAgent.readable),
  ];
}

function createHandlers(overrides: Partial<AcpBridgeHandlers> = {}): {
  handlers: AcpBridgeHandlers;
  events: AcpBridgeEvent[];
} {
  const events: AcpBridgeEvent[] = [];
  return {
    events,
    handlers: {
      onEvent: (event) => events.push(event),
      onRequestPermission: async () => ({ outcome: "cancelled" }),
      ...overrides,
    },
  };
}

/** 测试 agent：prompt 时按脚本发 sessionUpdate / requestPermission。 */
function startTestAgent(
  stream: Stream,
  script: (conn: AgentSideConnection, sessionId: string) => Promise<void>,
): { initializeRequests: InitializeRequest[]; cancelled: string[] } {
  const initializeRequests: InitializeRequest[] = [];
  const cancelled: string[] = [];
  new AgentSideConnection(
    (conn): Agent => ({
      async initialize(params) {
        initializeRequests.push(params);
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { loadSession: true },
          agentInfo: { name: "test-agent", version: "0.0.0" },
        };
      },
      async newSession() {
        return { sessionId: "acp-test-1" };
      },
      async authenticate() {},
      async prompt(params) {
        await script(conn, params.sessionId);
        return { stopReason: "end_turn" };
      },
      async cancel(params) {
        cancelled.push(params.sessionId);
      },
    }),
    stream,
  );
  return { initializeRequests, cancelled };
}

describe("createAcpConnection（内存流 wire）", () => {
  it("initialize 协商版本/能力，并按注入端口 advertise fs/terminal", async () => {
    const [clientStream, agentStream] = createStreamPair();
    const agent = startTestAgent(agentStream, async () => {});
    const { handlers } = createHandlers({
      readTextFile: async () => ({ content: "x" }),
      createTerminal: async () => ({ terminalId: "t" }),
    });
    const connection = createAcpConnection(clientStream, handlers);
    expect(connection.agentCapabilities).toBeUndefined();
    const response = await connection.initialize();
    expect(response.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(connection.agentCapabilities?.loadSession).toBe(true);
    expect(connection.agentInfo?.name).toBe("test-agent");
    // SDK 的 zod schema 会给 capabilities 填默认值（false），用 toMatchObject 断言关键位。
    expect(agent.initializeRequests[0]?.clientCapabilities).toMatchObject({
      fs: { readTextFile: true },
      terminal: true,
    });
    await connection.close();
  });

  it("未注入 fs/terminal 端口时不 advertise 对应能力", async () => {
    const [clientStream, agentStream] = createStreamPair();
    const agent = startTestAgent(agentStream, async () => {});
    const { handlers } = createHandlers();
    const connection = createAcpConnection(clientStream, handlers);
    await connection.initialize();
    expect(agent.initializeRequests[0]?.clientCapabilities).toMatchObject({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    });
    await connection.close();
  });

  it("prompt turn：流式更新归一化进 onEvent，返回后发 turn_end", async () => {
    const [clientStream, agentStream] = createStreamPair();
    startTestAgent(agentStream, async (conn, sessionId) => {
      await conn.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "hi" },
        },
      });
      await conn.sessionUpdate({
        sessionId,
        update: { sessionUpdate: "tool_call", toolCallId: "t-1", title: "Read" },
      });
      await conn.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "t-1",
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: "done" } }],
        },
      });
    });
    const { handlers, events } = createHandlers();
    const connection = createAcpConnection(clientStream, handlers);
    await connection.initialize();
    const session = await connection.newSession({ cwd: "/tmp", mcpServers: [] });
    const response = await connection.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: "go" }],
    });
    expect(response.stopReason).toBe("end_turn");
    expect(events).toEqual([
      { kind: "agent_message_chunk", text: "hi" },
      { kind: "tool_call", toolCallId: "t-1", title: "Read", status: "pending" },
      { kind: "tool_call_update", toolCallId: "t-1", status: "completed", text: "done" },
      { kind: "turn_end", stopReason: "end_turn" },
    ]);
    await connection.close();
  });

  it("权限请求经 handler 往返，selected/cancelled 正确回传 agent", async () => {
    const [clientStream, agentStream] = createStreamPair();
    const permissionRequest: RequestPermissionRequest = {
      sessionId: "acp-test-1",
      toolCall: { toolCallId: "t-9", title: "Write" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    };
    let agentSeenOutcome: unknown;
    startTestAgent(agentStream, async (conn) => {
      agentSeenOutcome = await conn.requestPermission(permissionRequest);
    });
    const seen: unknown[] = [];
    const { handlers } = createHandlers({
      onRequestPermission: async (request) => {
        seen.push(request);
        return { outcome: "selected", optionId: "allow" };
      },
    });
    const connection = createAcpConnection(clientStream, handlers);
    await connection.initialize();
    await connection.prompt({ sessionId: "acp-test-1", prompt: [{ type: "text", text: "go" }] });
    expect(seen).toEqual([
      {
        acpSessionId: "acp-test-1",
        toolCallId: "t-9",
        title: "Write",
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      },
    ]);
    expect(agentSeenOutcome).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    await connection.close();
  });

  it("handler 抛错时按 ACP 规范回 cancelled，不让 agent 挂起", async () => {
    const [clientStream, agentStream] = createStreamPair();
    let agentSeenOutcome: unknown;
    startTestAgent(agentStream, async (conn) => {
      agentSeenOutcome = await conn.requestPermission({
        sessionId: "acp-test-1",
        toolCall: { toolCallId: "t-9" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
    });
    const { handlers } = createHandlers({
      onRequestPermission: async () => {
        throw new Error("broker rejected");
      },
    });
    const connection = createAcpConnection(clientStream, handlers);
    await connection.initialize();
    await connection.prompt({ sessionId: "acp-test-1", prompt: [{ type: "text", text: "go" }] });
    expect(agentSeenOutcome).toEqual({ outcome: { outcome: "cancelled" } });
    await connection.close();
  });

  it("cancel 通知到达 agent；close 幂等", async () => {
    const [clientStream, agentStream] = createStreamPair();
    const agent = startTestAgent(agentStream, async () => {});
    const { handlers } = createHandlers();
    const connection = createAcpConnection(clientStream, handlers);
    await connection.initialize();
    await connection.cancel({ sessionId: "acp-test-1" });
    expect(agent.cancelled).toEqual(["acp-test-1"]);
    await connection.close();
    await connection.close();
  });

  it("fs 端口透传：agent readTextFile 命中 handler", async () => {
    const [clientStream, agentStream] = createStreamPair();
    let fileContent: string | undefined;
    startTestAgent(agentStream, async (conn) => {
      const response = await conn.readTextFile({ sessionId: "acp-test-1", path: "/a.txt" });
      fileContent = response.content;
    });
    const { handlers } = createHandlers({
      readTextFile: async (params) => ({ content: `body:${params.path}` }),
    });
    const connection = createAcpConnection(clientStream, handlers);
    await connection.initialize();
    await connection.prompt({ sessionId: "acp-test-1", prompt: [{ type: "text", text: "go" }] });
    expect(fileContent).toBe("body:/a.txt");
    await connection.close();
  });
});

describe("createAcpClient（spawn 真实进程）", () => {
  it("spawn echo agent：initialize/newSession/prompt/close 全链路", async () => {
    const fixture = fileURLToPath(new URL("./fixtures/echo-agent.mjs", import.meta.url));
    const { handlers, events } = createHandlers();
    const connection = createAcpClient(
      { command: process.execPath, args: [fixture], cwd: process.cwd() },
      handlers,
    );
    try {
      await connection.initialize();
      expect(connection.agentInfo?.name).toBe("echo-agent");
      expect(connection.agentCapabilities?.loadSession).toBe(true);
      const session = await connection.newSession({ cwd: process.cwd(), mcpServers: [] });
      expect(session.sessionId).toBe("acp-echo-1");
      await connection.prompt({
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "hi" }],
      });
      expect(events).toEqual([
        { kind: "agent_message_chunk", text: "echo:hi" },
        { kind: "turn_end", stopReason: "end_turn" },
      ]);
    } finally {
      await connection.close();
      await connection.close();
    }
  });

  it("spawn 失败经 onError 上报且 close 可收尾", async () => {
    const errors: Error[] = [];
    const errored = Promise.withResolvers<void>();
    const { handlers } = createHandlers({
      onError: (error) => {
        errors.push(error);
        errored.resolve();
      },
    });
    const connection = createAcpClient(
      { command: "zcode-acp-nonexistent-agent", cwd: process.cwd() },
      handlers,
    );
    // spawn error 是异步事件；主动 close 会抑制后续错误上报，所以先等错误到达。
    await errored.promise;
    await expect(connection.initialize()).rejects.toThrow(/spawn zcode-acp-nonexistent-agent ENOENT/u);
    await connection.close();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/spawn zcode-acp-nonexistent-agent ENOENT/u);
  });

  it("dev 隔离 home 下 spawn 还原真实 home（ZCODE_REAL_HOME）", async () => {
    const fixture = fileURLToPath(new URL("./fixtures/home-env-agent.mjs", import.meta.url));
    vi.stubEnv("HOME", "/dev-isolated-home");
    vi.stubEnv("USERPROFILE", "/dev-isolated-home");
    vi.stubEnv("ZCODE_REAL_HOME", "/real-user-home");
    const { handlers } = createHandlers();
    const connection = createAcpClient(
      { command: process.execPath, args: [fixture], cwd: process.cwd() },
      handlers,
    );
    try {
      await connection.initialize();
      const session = await connection.newSession({ cwd: process.cwd(), mcpServers: [] });
      const expected =
        process.platform === "win32"
          ? "/real-user-home|/real-user-home"
          : "/real-user-home|/dev-isolated-home";
      expect(session.sessionId).toBe(expected);
    } finally {
      await connection.close();
      vi.unstubAllEnvs();
    }
  });

  it("未隔离运行（无 ZCODE_REAL_HOME）时继承当前 HOME", async () => {
    const fixture = fileURLToPath(new URL("./fixtures/home-env-agent.mjs", import.meta.url));
    vi.stubEnv("HOME", "/plain-home");
    vi.stubEnv("ZCODE_REAL_HOME", "");
    const { handlers } = createHandlers();
    const connection = createAcpClient(
      { command: process.execPath, args: [fixture], cwd: process.cwd() },
      handlers,
    );
    try {
      await connection.initialize();
      const session = await connection.newSession({ cwd: process.cwd(), mcpServers: [] });
      expect(session.sessionId.startsWith("/plain-home|")).toBe(true);
    } finally {
      await connection.close();
      vi.unstubAllEnvs();
    }
  });
});