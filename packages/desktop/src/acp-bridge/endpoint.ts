import { randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import type { MessagePortMain } from "electron";
import { ACP_BRIDGE_ENDPOINT_FILE_NAME, acpBridgeConnectSchema } from "@zcode/shared";

/** 单条消息的上限：提示词最大 1MB，留出封装余量；超过视为异常连接。 */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

/**
 * 外部 ACP 客户端的本机入口（docs/acp-agent-entry.md §3）。
 * 只监听回环地址，只做令牌校验与 JSON 转发：不解析业务请求，不保存会话状态。
 */
export function createAcpBridgeEndpoint(deps: {
  /** 数据根目录下的 `.zcode/v2`；入口文件写在这里，`zcode acp` 按同一规则读取。 */
  endpointDir: string;
  /** 为一条已通过令牌校验的连接取得通往本地 window Host 的端口；没有可用 Host 时抛错。 */
  attachHostPort: (attachmentId: string) => MessagePortMain;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}) {
  const token = randomBytes(32).toString("hex");
  const sockets = new Set<Socket>();
  let server: Server | undefined;
  let endpointFile: string | undefined;
  let nextAttachmentId = 0;

  async function start(): Promise<void> {
    server = createServer({ allowHalfOpen: false }, onConnection);
    const listening = new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, "127.0.0.1", () => {
        server!.off("error", reject);
        resolve();
      });
    });
    await listening;
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("acp bridge endpoint has no TCP port");
    endpointFile = `${deps.endpointDir}/${ACP_BRIDGE_ENDPOINT_FILE_NAME}`;
    await fs.mkdir(deps.endpointDir, { recursive: true });
    await fs.writeFile(endpointFile, JSON.stringify({ port: address.port, token }), "utf8");
    deps.logger.info(`[acp-bridge] listening on 127.0.0.1:${address.port}`);
  }

  function onConnection(socket: Socket): void {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buffered = "";
    let hostPort: MessagePortMain | undefined;
    const rejectConnection = (message: string) => {
      socket.end(`${JSON.stringify({ ok: false, error: { code: "unauthorized", message } })}\n`);
    };
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      if (Buffer.byteLength(buffered) > MAX_BUFFERED_BYTES) {
        socket.destroy();
        return;
      }
      let newline = buffered.indexOf("\n");
      while (newline !== -1) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
        if (!line) continue;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          socket.destroy();
          return;
        }
        if (!hostPort) {
          const connect = acpBridgeConnectSchema.safeParse(message);
          // 长度不同时 timingSafeEqual 会抛错，先比长度；比较保持恒定时间。
          const supplied = connect.success ? Buffer.from(connect.data.token) : undefined;
          if (
            !supplied ||
            supplied.length !== token.length ||
            !timingSafeEqual(supplied, Buffer.from(token))
          ) {
            rejectConnection("Invalid ACP bridge token");
            return;
          }
          try {
            hostPort = deps.attachHostPort(`acp-bridge-${++nextAttachmentId}`);
          } catch (error) {
            deps.logger.warn("[acp-bridge] no window host for incoming connection", error);
            rejectConnection("ZCode window is not available");
            return;
          }
          // Host 端口关闭（Host 退出或服务未就绪）时同步断开外部连接。
          // Bugfix: MessagePortMain 在调用 start() 之前不投递消息；不启动的话 Host 的应答一直排队，
          // 外部连接收不到任何回复（回归测试：test/acpBridgeEndpoint.test.ts）。
          hostPort.on("message", (event) => socket.write(`${JSON.stringify(event.data)}\n`));
          hostPort.start();
          hostPort.once("close", () => socket.destroy());
          continue;
        }
        hostPort.postMessage(message);
      }
    });
    socket.once("close", () => {
      sockets.delete(socket);
      hostPort?.close();
      hostPort = undefined;
    });
  }

  async function dispose(): Promise<void> {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => {
      if (server) server.close(() => resolve());
      else resolve();
    });
    server = undefined;
    if (endpointFile) await fs.rm(endpointFile, { force: true }).catch(() => undefined);
    endpointFile = undefined;
  }

  return { start, dispose };
}
