// `zcode acp` ↔ ZCode 桌面应用的本机连接（docs/acp-agent-entry.md §3.2）。
// 只在第一个请求时连接；断开后下一个请求重新连接，应用未运行时抛 AcpBridgeUnavailableError。
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ACP_BRIDGE_ENDPOINT_FILE_NAME,
  acpBridgeEndpointFileSchema,
  acpBridgeNotificationSchema,
  acpBridgeResponseSchema,
  type AcpBridgeMethod,
  type AcpBridgeNotification,
  type AcpBridgeResults,
} from "@zcode/shared";

const CONNECT_TIMEOUT_MS = 5_000;

/** 应用未运行、入口文件不可用或连接被拒绝。 */
export class AcpBridgeUnavailableError extends Error {
  readonly code = "app_not_running";
  constructor(message: string) {
    super(message);
    this.name = "AcpBridgeUnavailableError";
  }
}

/** 应用拒绝了请求；code 与 message 来自 Host 的 ACP bridge。 */
export class AcpBridgeRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AcpBridgeRequestError";
  }
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export interface AcpBridgeClient {
  request<M extends AcpBridgeMethod>(
    method: M,
    params: AcpBridgeParams<M>,
  ): Promise<AcpBridgeResults[M]>;
  onNotification(listener: (notification: AcpBridgeNotification) => void): () => void;
  /** 连接断开（应用退出或连接异常）；待处理的请求以 AcpBridgeUnavailableError 结束。 */
  onClose(listener: () => void): () => void;
  dispose(): void;
}

/** 各方法的入参形状；与 Host 端校验用的 schema 一致。 */
export type AcpBridgeParams<M extends AcpBridgeMethod> = M extends "newSession"
  ? { cwd: string; text: string; model?: string }
  : M extends "sendText"
    ? { sessionId: string; text: string; model?: string }
    : M extends "listModels"
      ? Record<string, never>
      : { sessionId: string };

/** 与 Host 的 getDataBaseDir 同规则：ZCODE_DATA_BASE_DIR 优先，否则用户主目录。 */
export function resolveAcpBridgeDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.ZCODE_DATA_BASE_DIR?.trim() || homedir();
}

export function createAcpBridgeClient(options: { dataDir?: string } = {}): AcpBridgeClient {
  const endpointFile = join(
    options.dataDir ?? resolveAcpBridgeDataDir(),
    ".zcode",
    "v2",
    ACP_BRIDGE_ENDPOINT_FILE_NAME,
  );
  const notificationListeners = new Set<(notification: AcpBridgeNotification) => void>();
  const closeListeners = new Set<() => void>();
  const pending = new Map<string, PendingRequest>();
  let socket: Socket | undefined;
  let connecting: Promise<Socket> | undefined;
  let buffered = "";
  let disposed = false;

  function failPending(error: Error): void {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }

  function handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const notification = acpBridgeNotificationSchema.safeParse(message);
    if (notification.success) {
      for (const listener of notificationListeners) listener(notification.data);
      return;
    }
    // 令牌不符时应用回的应答没有 id：整条连接不可用。
    const unauthorized = message as { id?: unknown; ok?: unknown; error?: { message?: unknown } } | null;
    if (unauthorized?.ok === false && typeof unauthorized.id !== "string") {
      failPending(
        new AcpBridgeUnavailableError(
          typeof unauthorized.error?.message === "string"
            ? unauthorized.error.message
            : "ZCode 拒绝了 ACP 入口连接",
        ),
      );
      socket?.destroy();
      return;
    }
    const response = acpBridgeResponseSchema.safeParse(message);
    if (!response.success) return;
    const entry = pending.get(response.data.id);
    if (!entry) return;
    pending.delete(response.data.id);
    if (response.data.ok) entry.resolve(response.data.result);
    else
      entry.reject(
        new AcpBridgeRequestError(
          response.data.error.code,
          response.data.error.message,
        ),
      );
  }

  function connect(): Promise<Socket> {
    if (socket && !socket.destroyed) return Promise.resolve(socket);
    connecting ??= openSocket().catch((error: unknown) => {
      connecting = undefined;
      throw error;
    });
    return connecting;
  }

  async function openSocket(): Promise<Socket> {
    let endpoint;
    try {
      endpoint = acpBridgeEndpointFileSchema.parse(
        JSON.parse(await fs.readFile(endpointFile, "utf8")),
      );
    } catch {
      throw new AcpBridgeUnavailableError("ZCode 桌面应用未运行，请先打开 ZCode");
    }
    const connected = await new Promise<Socket>((resolve, reject) => {
      const candidate = createConnection({ host: "127.0.0.1", port: endpoint.port });
      const timer = setTimeout(() => {
        candidate.destroy();
        reject(new AcpBridgeUnavailableError("连接 ZCode 超时，请确认 ZCode 正在运行"));
      }, CONNECT_TIMEOUT_MS);
      candidate.once("connect", () => {
        clearTimeout(timer);
        resolve(candidate);
      });
      candidate.once("error", () => {
        clearTimeout(timer);
        reject(new AcpBridgeUnavailableError("无法连接 ZCode，请先打开 ZCode"));
      });
    });
    connected.setEncoding("utf8");
    connected.on("data", (chunk: string) => {
      buffered += chunk;
      let newline = buffered.indexOf("\n");
      while (newline !== -1) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
        if (line) handleLine(line);
      }
    });
    connected.once("close", () => {
      if (socket === connected) socket = undefined;
      connecting = undefined;
      failPending(new AcpBridgeUnavailableError("与 ZCode 的连接已断开"));
      for (const listener of closeListeners) listener();
    });
    connected.write(`${JSON.stringify({ type: "connect", token: endpoint.token })}\n`);
    socket = connected;
    return connected;
  }

  return {
    async request(method, params) {
      if (disposed) throw new AcpBridgeUnavailableError("ACP 入口已关闭");
      const active = await connect();
      const id = randomUUID();
      return new Promise<AcpBridgeResults[AcpBridgeMethod]>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        active.write(`${JSON.stringify({ id, method, params })}\n`);
      }) as Promise<AcpBridgeResults[typeof method]>;
    },
    onNotification(listener) {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    dispose() {
      disposed = true;
      socket?.destroy();
      socket = undefined;
      failPending(new AcpBridgeUnavailableError("ACP 入口已关闭"));
    },
  };
}
