import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ACP_BRIDGE_ENDPOINT_FILE_NAME } from "@zcode/shared";
import { createAcpBridgeEndpoint } from "#src/acp-bridge/index.js";

type Listener = (event: { data: unknown }) => void;

/**
 * 假的 Host 端口，按 Electron MessagePortMain 的语义实现：
 * 调用 start() 之前到达的消息一直排队，调用后才投递给监听者。
 */
function createFakeHostPort() {
  const listeners = new Set<Listener>();
  const queued: { data: unknown }[] = [];
  let started = false;
  const deliver = (event: { data: unknown }) => {
    if (!started) {
      queued.push(event);
      return;
    }
    for (const listener of listeners) listener(event);
  };
  return {
    on(_event: "message", listener: Listener) {
      listeners.add(listener);
    },
    once() {},
    // Main → Host 的请求：假 Host 用同一个 id 立即应答。
    postMessage(message: { id: string }) {
      deliver({ data: { id: message.id, ok: true, result: {} } });
    },
    start() {
      started = true;
      for (const event of queued.splice(0)) deliver(event);
    },
    close() {},
  };
}

it("外部连接的请求能得到 Host 的应答（主进程一侧的端口必须启动）", async () => {
  const endpointDir = await mkdtemp(join(tmpdir(), "acp-bridge-endpoint-"));
  const endpoint = createAcpBridgeEndpoint({
    endpointDir,
    attachHostPort: () => createFakeHostPort(),
    logger: { info: () => {}, warn: () => {} },
  });
  try {
    await endpoint.start();
    const { port, token } = JSON.parse(
      await readFile(join(endpointDir, ACP_BRIDGE_ENDPOINT_FILE_NAME), "utf8"),
    );
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setEncoding("utf8");
    let received = "";
    const reply = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply, received: ${received}`)), 2_000);
      socket.on("data", (chunk: string) => {
        received += chunk;
        if (received.includes('"id":"r1"')) {
          clearTimeout(timer);
          resolve(received);
        }
      });
    });
    await new Promise<void>((resolve) => socket.once("connect", resolve));
    socket.write(`${JSON.stringify({ type: "connect", token })}\n`);
    socket.write(`${JSON.stringify({ id: "r1", method: "listModels", params: {} })}\n`);

    expect(await reply).toContain('"ok":true');
    socket.destroy();
  } finally {
    await endpoint.dispose();
    await rm(endpointDir, { recursive: true, force: true });
  }
});
