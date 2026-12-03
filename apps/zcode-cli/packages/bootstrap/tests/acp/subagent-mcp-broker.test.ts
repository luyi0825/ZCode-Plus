import { createConnection } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createSessionId, type Logger } from "@zcode/contracts";
import { createAcpSubagentMcpBroker } from "../../src/app/acp/subagent-mcp-broker.js";
import type { AcpParentSubagentPort } from "../../src/app/acp/contract.js";

const logger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return logger;
  },
};

function exchange(socketPath: string, payload: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    let settled = false;
    const finish = (error?: unknown, value?: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.once("connect", () => socket.write(`${JSON.stringify(payload)}\n`));
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        finish(undefined, JSON.parse(buffer.slice(0, newline)));
      } catch (error) {
        finish(error);
      }
    });
    socket.once("error", finish);
    socket.once("close", () => finish(new Error("broker socket closed before response")));
  });
}

describe("ACP subagent MCP broker", () => {
  it("校验私有 token/session，并转发 list/run", async () => {
    const sessionId = createSessionId("sess_acp_mcp_broker");
    const port: AcpParentSubagentPort = {
      list: vi.fn(async () => [{ name: "claude-reviewer", description: "Review" }]),
      run: vi.fn(async () => "CR report"),
      cancelActive: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    const broker = createAcpSubagentMcpBroker({
      port,
      sessionId,
      cwd: process.cwd(),
      logger,
    });
    try {
      await broker.ready;
      const env = broker.mcpServer.env;
      const socketPath = env.find((item) => item.name === "ZCODE_ACP_SUBAGENT_MCP_SOCKET")!.value;
      const token = env.find((item) => item.name === "ZCODE_ACP_SUBAGENT_MCP_TOKEN")!.value;
      expect(token).toMatch(/^[0-9a-f]{64}$/u);

      const denied = await exchange(socketPath, {
        id: "denied",
        token: "0".repeat(64),
        sessionId,
        op: "list",
      });
      expect(denied.ok).toBe(false);
      expect(port.list).not.toHaveBeenCalled();

      const listed = await exchange(socketPath, {
        id: "list-1",
        token,
        sessionId,
        op: "list",
      });
      expect(listed).toEqual({
        id: "list-1",
        ok: true,
        agents: [{ name: "claude-reviewer", description: "Review" }],
      });

      const ran = await exchange(socketPath, {
        id: "run-1",
        token,
        sessionId,
        op: "run",
        agentType: "claude-reviewer",
        prompt: "Review diff",
      });
      expect(ran).toEqual({ id: "run-1", ok: true, report: "CR report" });
      expect(port.run).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: "run-1",
          agentType: "claude-reviewer",
          prompt: "Review diff",
        }),
      );
    } finally {
      await broker.close();
    }
  });

  it("run 请求超过 30 秒仍等待 child，不被 broker 超时取消", async () => {
    const runStarted = Promise.withResolvers<void>();
    const port: AcpParentSubagentPort = {
      list: async () => [],
      run: vi.fn(async (input) => {
        runStarted.resolve();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 31_000);
          input.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(input.signal.reason);
            },
            { once: true },
          );
        });
        return "CR报告✓";
      }),
      cancelActive() {},
      close: vi.fn(async () => undefined),
    };
    const sessionId = createSessionId("sess_acp_mcp_long_run");
    const broker = createAcpSubagentMcpBroker({
      port,
      sessionId,
      cwd: process.cwd(),
      logger,
    });
    try {
      await broker.ready;
      const env = broker.mcpServer.env;
      const socketPath = env.find((item) => item.name === "ZCODE_ACP_SUBAGENT_MCP_SOCKET")!.value;
      const token = env.find((item) => item.name === "ZCODE_ACP_SUBAGENT_MCP_TOKEN")!.value;
      vi.useFakeTimers();
      const response = exchange(socketPath, {
        id: "long-run",
        token,
        sessionId,
        op: "run",
        agentType: "claude-reviewer",
        prompt: "Review",
      });
      await runStarted.promise;
      await vi.advanceTimersByTimeAsync(31_000);
      await expect(response).resolves.toEqual({ id: "long-run", ok: true, report: "CR报告✓" });
    } finally {
      await broker.close();
      vi.useRealTimers();
    }
  });

  it("关闭会销毁未完成请求的空闲连接", async () => {
    const sessionId = createSessionId("sess_acp_mcp_idle");
    const broker = createAcpSubagentMcpBroker({
      port: {
        list: async () => [],
        run: async () => "",
        cancelActive() {},
        close: async () => undefined,
      },
      sessionId,
      cwd: process.cwd(),
      logger,
    });
    await broker.ready;
    const env = broker.mcpServer.env;
    const socketPath = env.find((item) => item.name === "ZCODE_ACP_SUBAGENT_MCP_SOCKET")!.value;
    const socket = createConnection(socketPath);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const closed = await Promise.race([
      broker.close().then(() => "closed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 500)),
    ]);
    socket.destroy();
    expect(closed).toBe("closed");
  });

  it("关闭时取消 active run", async () => {
    const sessionId = createSessionId("sess_acp_mcp_cancel");
    let runSignal: AbortSignal | undefined;
    const port: AcpParentSubagentPort = {
      list: async () => [],
      run: async (input) => {
        runSignal = input.signal;
        return await new Promise<string>((_resolve, reject) => {
          input.signal.addEventListener("abort", () => reject(input.signal.reason), { once: true });
        });
      },
      cancelActive: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    const broker = createAcpSubagentMcpBroker({
      port,
      sessionId,
      cwd: process.cwd(),
      logger,
    });
    try {
      await broker.ready;
      const env = broker.mcpServer.env;
      const socketPath = env.find((item) => item.name === "ZCODE_ACP_SUBAGENT_MCP_SOCKET")!.value;
      const token = env.find((item) => item.name === "ZCODE_ACP_SUBAGENT_MCP_TOKEN")!.value;
      const pending = exchange(socketPath, {
        id: "run-cancel",
        token,
        sessionId,
        op: "run",
        agentType: "claude-reviewer",
        prompt: "Review",
      });
      await vi.waitFor(() => expect(runSignal).toBeDefined());
      broker.cancelActive();
      const response = await pending;
      expect(response.ok).toBe(false);
      expect(runSignal?.aborted).toBe(true);
    } finally {
      await broker.close();
    }
  });
});
