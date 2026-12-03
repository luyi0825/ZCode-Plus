import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@agentclientprotocol/sdk";
import type { Logger } from "@zcode/contracts";
import {
  ACP_SUBAGENT_MCP_COMMAND,
  ACP_SUBAGENT_MCP_RUN_TIMEOUT_MS,
  ACP_SUBAGENT_MCP_SERVER_NAME,
  acpSubagentBrokerRequestSchema,
  acpSubagentBrokerResponseSchema,
} from "@zcode/contracts/acp-subagent-mcp";
import {
  ZCODE_ACP_SUBAGENT_MCP_SESSION_ENV,
  ZCODE_ACP_SUBAGENT_MCP_SOCKET_ENV,
  ZCODE_ACP_SUBAGENT_MCP_TOKEN_ENV,
} from "@zcode/shared/runtime-env";
import { officialPluginHostPrefixArgs } from "../official-plugin-runtime.js";
import type { AcpParentSubagentPort } from "./contract.js";

const MAX_REQUEST_BYTES = 1024 * 1024;

export interface AcpSubagentMcpBroker {
  mcpServer: McpServer;
  ready: Promise<void>;
  cancelActive(): void;
  close(): Promise<void>;
}

export function createAcpSubagentMcpBroker(input: {
  port: AcpParentSubagentPort;
  sessionId: string;
  cwd: string;
  logger: Logger;
  platform?: NodeJS.Platform | string;
}): AcpSubagentMcpBroker {
  const platform = input.platform ?? process.platform;
  const prefixArgs = officialPluginHostPrefixArgs(ACP_SUBAGENT_MCP_COMMAND);
  if (!prefixArgs) throw new Error("无法定位 ACP 子智能体 MCP host 入口");
  const socketPath =
    platform === "win32"
      ? `\\\\.\\pipe\\zcode-acp-subagent-${randomUUID()}`
      : join(tmpdir(), `zcode-acp-subagent-${randomUUID()}.sock`);
  const token = randomBytes(32).toString("hex");
  const mcpServer: McpServer = {
    name: ACP_SUBAGENT_MCP_SERVER_NAME,
    command: process.execPath,
    args: prefixArgs,
    env: [
      { name: "ELECTRON_RUN_AS_NODE", value: "1" },
      { name: ZCODE_ACP_SUBAGENT_MCP_SOCKET_ENV, value: socketPath },
      { name: ZCODE_ACP_SUBAGENT_MCP_TOKEN_ENV, value: token },
      { name: ZCODE_ACP_SUBAGENT_MCP_SESSION_ENV, value: input.sessionId },
    ],
  };
  const activeControllers = new Set<AbortController>();
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    void handleSocket(socket, { ...input, socketPath, token, activeControllers }).catch((error) => {
      input.logger.warn("ACP subagent MCP broker request failed", {
        event: "acp.subagent_mcp.request.failed",
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
  server.on("error", (error) => {
    input.logger.error("ACP subagent MCP broker failed", error, {
      event: "acp.subagent_mcp.failed",
    });
  });
  server.listen(socketPath);
  server.unref();
  const ready = new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  return {
    mcpServer,
    ready,
    cancelActive() {
      for (const controller of activeControllers) controller.abort(new Error("ACP 子智能体已取消。"));
    },
    async close() {
      await ready.catch(() => undefined);
      for (const controller of activeControllers) controller.abort(new Error("ACP 子智能体已取消。"));
      for (const socket of sockets) socket.destroy();
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
      if (platform !== "win32") await rm(socketPath, { force: true });
    },
  };
}

async function handleSocket(
  socket: Socket,
  input: {
    port: AcpParentSubagentPort;
    sessionId: string;
    logger: Logger;
    socketPath: string;
    token: string;
    activeControllers: Set<AbortController>;
  },
): Promise<void> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let requestStarted = false;
  socket.on("error", () => {
    if (requestStarted && !controller.signal.aborted) controller.abort();
  });
  socket.once("close", () => {
    if (requestStarted && !controller.signal.aborted) controller.abort();
  });
  let requestId: string = randomUUID();
  const respond = (response: unknown) => {
    if (!socket.writable) return;
    socket.end(`${JSON.stringify(response)}\n`);
  };
  try {
    const raw = await readLine(socket, controller.signal);
    const parsed = acpSubagentBrokerRequestSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error("ACP subagent MCP broker request is invalid");
    const request = parsed.data;
    requestId = request.id;
    authorize(request.token, request.sessionId, input);
    requestStarted = true;
    // CR 可能包含多轮工具执行；30 秒会把正常长任务误判为取消，超时只覆盖读取请求与空闲等待。
    timeout = setTimeout(() => {
      controller.abort(new Error("ACP subagent MCP broker request timed out"));
    }, request.op === "run" ? ACP_SUBAGENT_MCP_RUN_TIMEOUT_MS : 30_000);
    if (request.op === "list") {
      respond(
        acpSubagentBrokerResponseSchema.parse({
          id: request.id,
          ok: true,
          agents: await input.port.list(),
        }),
      );
      return;
    }
    input.activeControllers.add(controller);
    try {
      const report = await input.port.run({
        requestId: request.id,
        agentType: request.agentType,
        prompt: request.prompt,
        signal: controller.signal,
      });
      respond(
        acpSubagentBrokerResponseSchema.parse({
          id: request.id,
          ok: true,
          report,
        }),
      );
    } finally {
      input.activeControllers.delete(controller);
    }
  } catch (error) {
    respond({
      id: requestId,
      ok: false,
      error: (error instanceof Error ? error.message : String(error)).slice(0, 4000),
    });
  } finally {
    requestStarted = false;
    clearTimeout(timeout);
  }
}

function authorize(token: string, sessionId: string, input: { token: string; sessionId: string }) {
  const actual = Buffer.from(token);
  const expected = Buffer.from(input.token);
  if (
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected) ||
    sessionId !== input.sessionId
  ) {
    throw new Error("ACP subagent MCP broker request is not authorized");
  }
}

function readLine(socket: Socket, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onData = (chunk: Buffer) => {
      const newline = chunk.indexOf(0x0a);
      size += newline < 0 ? chunk.length : newline;
      if (size > MAX_REQUEST_BYTES) {
        cleanup();
        reject(new Error("ACP subagent MCP broker request exceeded 1 MiB"));
        return;
      }
      if (newline < 0) {
        chunks.push(chunk);
        return;
      }
      chunks.push(chunk.subarray(0, newline));
      cleanup();
      resolve(Buffer.concat(chunks, size).toString("utf8"));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("aborted", "AbortError"));
    };
    socket.on("data", onData);
    socket.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}
