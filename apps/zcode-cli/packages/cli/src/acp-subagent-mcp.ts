import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { Server, type Tool } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import {
  ACP_SUBAGENT_MCP_LIST_TOOL_NAME,
  ACP_SUBAGENT_MCP_RUN_TOOL_NAME,
  ACP_SUBAGENT_MCP_SERVER_NAME,
  acpSubagentBrokerResponseSchema,
  acpSubagentMcpListInputJsonSchema,
  acpSubagentMcpListInputSchema,
  acpSubagentMcpRunInputJsonSchema,
  acpSubagentMcpRunInputSchema,
  type AcpSubagentBrokerResponse,
} from "@zcode/contracts/acp-subagent-mcp";
import {
  ZCODE_ACP_SUBAGENT_MCP_SESSION_ENV,
  ZCODE_ACP_SUBAGENT_MCP_SOCKET_ENV,
  ZCODE_ACP_SUBAGENT_MCP_TOKEN_ENV,
} from "@zcode/shared/runtime-env";

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ERROR_CHARS = 4000;

type BrokerClientRequest =
  | { id: string; op: "list" }
  | { id: string; op: "run"; agentType: string; prompt: string };

const tools: Tool[] = [
  {
    name: ACP_SUBAGENT_MCP_LIST_TOOL_NAME,
    description:
      "List ACP-backed subagents available in the current ZCode parent session. Returns names and descriptions only.",
    inputSchema: acpSubagentMcpListInputJsonSchema as Tool["inputSchema"],
  },
  {
    name: ACP_SUBAGENT_MCP_RUN_TOOL_NAME,
    description:
      "Run one configured ACP-backed subagent synchronously and return its final report. Use list_subagents first when the agent name is unknown.",
    inputSchema: acpSubagentMcpRunInputJsonSchema as Tool["inputSchema"],
  },
];

export async function runAcpSubagentMcpCommand(): Promise<number> {
  process.title = "zcode-acp-subagent-mcp";
  const config = readBrokerConfig(process.env);
  delete process.env[ZCODE_ACP_SUBAGENT_MCP_SOCKET_ENV];
  delete process.env[ZCODE_ACP_SUBAGENT_MCP_TOKEN_ENV];
  delete process.env[ZCODE_ACP_SUBAGENT_MCP_SESSION_ENV];

  const server = new Server(
    { name: ACP_SUBAGENT_MCP_SERVER_NAME, version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Use these tools only to delegate bounded work to ZCode-configured ACP subagents. They do not accept backend commands, paths, session ids, or background execution.",
    },
  );
  server.setRequestHandler("tools/list", async () => ({ tools }));
  server.setRequestHandler("tools/call", async (request, extra) => {
    const name = request.params.name;
    try {
      if (name === ACP_SUBAGENT_MCP_LIST_TOOL_NAME) {
        acpSubagentMcpListInputSchema.parse(request.params.arguments ?? {});
        const response = await sendBrokerRequest(
          config,
          {
            id: requestId(extra.mcpReq.id),
            op: "list",
          },
          extra.mcpReq.signal,
        );
        if (!("agents" in response))
          throw new Error("ACP subagent broker returned an invalid list response");
        return textResult(JSON.stringify(response.agents, null, 2));
      }
      if (name === ACP_SUBAGENT_MCP_RUN_TOOL_NAME) {
        const input = acpSubagentMcpRunInputSchema.parse(request.params.arguments ?? {});
        const response = await sendBrokerRequest(
          config,
          {
            id: requestId(extra.mcpReq.id),
            op: "run",
            agentType: input.agent_type,
            prompt: input.prompt,
          },
          extra.mcpReq.signal,
        );
        if (!("report" in response))
          throw new Error("ACP subagent broker returned an invalid run response");
        return textResult(response.report);
      }
      return errorResult(`Unknown tool: ${name}`);
    } catch (error) {
      return errorResult(errorMessage(error));
    }
  });

  const handle = serveStdio(() => server, { legacy: "serve" });
  let shutdownStarted = false;
  await new Promise<void>((resolve) => {
    const shutdown = () => {
      if (shutdownStarted) return;
      shutdownStarted = true;
      void handle
        .close()
        .catch(() => undefined)
        .finally(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    process.stdin.once("end", shutdown);
    process.stdin.once("close", shutdown);
  });
  return 0;
}

function readBrokerConfig(env: NodeJS.ProcessEnv): {
  socketPath: string;
  token: string;
  sessionId: string;
} {
  const socketPath = env[ZCODE_ACP_SUBAGENT_MCP_SOCKET_ENV]?.trim();
  const token = env[ZCODE_ACP_SUBAGENT_MCP_TOKEN_ENV]?.trim();
  const sessionId = env[ZCODE_ACP_SUBAGENT_MCP_SESSION_ENV]?.trim();
  if (!socketPath || !token || !sessionId) {
    throw new Error("ACP subagent MCP broker configuration is missing");
  }
  return { socketPath, token, sessionId };
}

function requestId(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.slice(0, 200);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return randomUUID();
}

async function sendBrokerRequest(
  config: { socketPath: string; token: string; sessionId: string },
  request: BrokerClientRequest,
  signal: AbortSignal,
): Promise<AcpSubagentBrokerResponse> {
  const payload = { ...request, token: config.token, sessionId: config.sessionId };
  const raw = await exchange(config.socketPath, payload, signal);
  const parsed = acpSubagentBrokerResponseSchema.safeParse(raw);
  if (!parsed.success) throw new Error("ACP subagent broker returned an invalid response");
  if (parsed.data.id !== request.id) throw new Error("ACP subagent broker response id mismatch");
  if (!parsed.data.ok) throw new Error(parsed.data.error);
  return parsed.data;
}

function exchange(socketPath: string, payload: unknown, signal: AbortSignal): Promise<unknown> {
  const line = JSON.stringify(payload);
  if (Buffer.byteLength(line) > MAX_REQUEST_BYTES) {
    return Promise.reject(new Error("ACP subagent broker request exceeded 1 MiB"));
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let settled = false;
    let size = 0;
    const chunks: Buffer[] = [];
    const finish = (error?: unknown, value?: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => finish(signal.reason ?? new DOMException("aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", () => socket.write(`${line}\n`));
    socket.on("data", (chunk: Buffer) => {
      const newline = chunk.indexOf(0x0a);
      size += newline < 0 ? chunk.length : newline;
      if (size > MAX_RESPONSE_BYTES) {
        finish(new Error("ACP subagent broker response exceeded 1 MiB"));
        return;
      }
      if (newline < 0) {
        chunks.push(chunk);
        return;
      }
      chunks.push(chunk.subarray(0, newline));
      try {
        finish(undefined, JSON.parse(Buffer.concat(chunks, size).toString("utf8")));
      } catch (error) {
        finish(error);
      }
    });
    socket.once("error", finish);
    socket.once("close", () => {
      if (!settled) finish(new Error("ACP subagent broker closed before returning a response"));
    });
    if (signal.aborted) onAbort();
  });
}

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message.slice(0, MAX_ERROR_CHARS) }],
    isError: true,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
