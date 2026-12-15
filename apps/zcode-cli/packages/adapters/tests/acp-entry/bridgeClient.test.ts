import { promises as fs } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACP_BRIDGE_ENDPOINT_FILE_NAME, type AcpBridgeNotification } from "@zcode/shared";
import {
  AcpBridgeUnavailableError,
  createAcpBridgeClient,
} from "../../src/acp-entry/index.js";
import { loadAcpEntrySessionMap } from "../../src/acp-entry/sessionMap.js";

async function makeDataDir(): Promise<string> {
  return fs.mkdtemp(join(tmpdir(), "acp-entry-"));
}

/** 假的应用入口：记录收到的每一行，按脚本回应。 */
async function listen(onRequest: (socket: Socket, request: { id: string }) => void) {
  const sockets = new Set<Socket>();
  const lines: string[] = [];
  const server = await new Promise<Server>((resolve) => {
    const created = createServer((socket) => {
      sockets.add(socket);
      socket.setEncoding("utf8");
      let buffered = "";
      socket.on("data", (chunk: string) => {
        buffered += chunk;
        let newline = buffered.indexOf("\n");
        while (newline !== -1) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          newline = buffered.indexOf("\n");
          lines.push(line);
          if (lines.length > 1) onRequest(socket, JSON.parse(line));
        }
      });
    });
    created.listen(0, "127.0.0.1", () => resolve(created));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no TCP port");
  return {
    port: address.port,
    lines,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function writeEndpointFile(dataDir: string, port: number, token: string) {
  await fs.mkdir(join(dataDir, ".zcode", "v2"), { recursive: true });
  await fs.writeFile(
    join(dataDir, ".zcode", "v2", ACP_BRIDGE_ENDPOINT_FILE_NAME),
    JSON.stringify({ port, token }),
  );
}

describe("acp-entry bridge client", () => {
  it("reports a missing endpoint file as the app not running", async () => {
    const client = createAcpBridgeClient({ dataDir: await makeDataDir() });

    await expect(client.request("listModels", {})).rejects.toBeInstanceOf(
      AcpBridgeUnavailableError,
    );
  });

  it("connects with the token, resolves requests and delivers notifications", async () => {
    const dataDir = await makeDataDir();
    const server = await listen((socket, request) => {
      socket.write(
        `${JSON.stringify({ id: request.id, ok: true, result: { models: [], currentModelId: null } })}\n`,
      );
      socket.write(
        `${JSON.stringify({ method: "turn", params: { sessionId: "zcode-1", state: "completed" } })}\n`,
      );
    });
    await writeEndpointFile(dataDir, server.port, "token-1");
    const client = createAcpBridgeClient({ dataDir });
    const notifications: AcpBridgeNotification[] = [];
    client.onNotification((notification) => notifications.push(notification));

    expect(await client.request("listModels", {})).toEqual({
      models: [],
      currentModelId: null,
    });
    expect(server.lines).toHaveLength(2);
    expect(server.lines[0]).toBe(JSON.stringify({ type: "connect", token: "token-1" }));
    expect(JSON.parse(server.lines[1]!)).toMatchObject({ method: "listModels", params: {} });
    expect(notifications).toEqual([
      { method: "turn", params: { sessionId: "zcode-1", state: "completed" } },
    ]);
    client.dispose();
    await server.close();
  });

  it("treats a rejected token as an unavailable app connection", async () => {
    const dataDir = await makeDataDir();
    const server = await listen((socket) => {
      socket.write(
        `${JSON.stringify({ ok: false, error: { code: "unauthorized", message: "Invalid ACP bridge token" } })}\n`,
      );
    });
    await writeEndpointFile(dataDir, server.port, "wrong-token");
    const client = createAcpBridgeClient({ dataDir });

    await expect(client.request("listModels", {})).rejects.toThrow(/Invalid ACP bridge token/);
    await server.close();
  });
});

describe("acp-entry session map", () => {
  it("keeps the mapping for a later process", async () => {
    const dataDir = await makeDataDir();
    const sessions = await loadAcpEntrySessionMap(dataDir);
    expect(sessions.zcodeSessionId("acp-1")).toBeUndefined();

    await sessions.record("acp-1", "zcode-1");
    const reloaded = await loadAcpEntrySessionMap(dataDir);
    expect(reloaded.zcodeSessionId("acp-1")).toBe("zcode-1");
    expect(reloaded.acpSessionId("zcode-1")).toBe("acp-1");
  });
});
