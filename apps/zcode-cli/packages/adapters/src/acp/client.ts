// ACP 客户端连接（IO 层，docs/acp-agent-backend.md §4.2）。
// createAcpConnection 是 stream 级（可注入内存流单测）；createAcpClient 负责 spawn
// 外部 agent + ndJsonStream(stdio) + 进程生命周期。事件一律经翻译器归一化后走
// handlers.onEvent；权限经 handlers.onRequestPermission 往返。
import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { ZCODE_REAL_HOME_ENV } from "@zcode/shared";
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type AgentCapabilities,
  type Client,
  type ClientCapabilities,
  type Implementation,
  type Stream,
} from "@agentclientprotocol/sdk";
import type { AcpAgentConfig, AcpBridgeHandlers, AcpConnection } from "./contract.js";
import {
  translatePermissionOutcome,
  translatePermissionRequest,
  translatePromptResponse,
  translateSessionUpdate,
} from "./translator.js";

const CLIENT_INFO: Implementation = { name: "zcode", version: "0.1.0" };

// dev 独立 home 会把 HOME/USERPROFILE 指向隔离目录，但外部 agent（qodercli 等）的登录态
// 与配置在真实用户 home 下；spawn 时必须还原，否则 ACP agent 读不到凭据而鉴权失败。
// 未隔离运行（无 ZCODE_REAL_HOME）时保持继承 env 不变。见 docs/dev-storage-isolation.md。
function resolveAcpAgentHomeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const realHome = env[ZCODE_REAL_HOME_ENV]?.trim();
  if (!realHome) {
    return {};
  }
  return process.platform === "win32"
    ? { HOME: realHome, USERPROFILE: realHome }
    : { HOME: realHome };
}

/** 提供哪些 fs/terminal 端口就 advertise 哪些能力（initialize 协商）。 */
function buildClientCapabilities(handlers: AcpBridgeHandlers): ClientCapabilities {
  const fs = {
    ...(handlers.readTextFile ? { readTextFile: true } : {}),
    ...(handlers.writeTextFile ? { writeTextFile: true } : {}),
  };
  return {
    ...(Object.keys(fs).length > 0 ? { fs } : {}),
    ...(handlers.createTerminal ? { terminal: true } : {}),
  };
}

function buildClient(handlers: AcpBridgeHandlers): Client {
  const client: Client = {
    async requestPermission(params) {
      const request = translatePermissionRequest(params);
      try {
        const outcome = await handlers.onRequestPermission(request);
        return translatePermissionOutcome(outcome);
      } catch {
        // broker 异常（含用户取消导致的拒绝）按 ACP 规范回 cancelled，不让 agent 挂起。
        return translatePermissionOutcome({ outcome: "cancelled" });
      }
    },
    async sessionUpdate(params) {
      const event = translateSessionUpdate(params.update);
      if (event) handlers.onEvent(event);
    },
  };
  if (handlers.readTextFile) client.readTextFile = (params) => handlers.readTextFile!(params);
  if (handlers.writeTextFile) client.writeTextFile = (params) => handlers.writeTextFile!(params);
  if (handlers.createTerminal) client.createTerminal = (params) => handlers.createTerminal!(params);
  if (handlers.terminalOutput) client.terminalOutput = (params) => handlers.terminalOutput!(params);
  if (handlers.releaseTerminal) client.releaseTerminal = (params) => handlers.releaseTerminal!(params);
  if (handlers.waitForTerminalExit)
    client.waitForTerminalExit = (params) => handlers.waitForTerminalExit!(params);
  if (handlers.killTerminal) client.killTerminal = (params) => handlers.killTerminal!(params);
  return client;
}

/** stream 级连接：不持有进程，close 只结束本端输出流（幂等）。 */
export function createAcpConnection(stream: Stream, handlers: AcpBridgeHandlers): AcpConnection {
  const connection = new ClientSideConnection(() => buildClient(handlers), stream);
  let agentCapabilities: AgentCapabilities | undefined;
  let agentInfo: Implementation | undefined;
  let closing = false;
  let closePromise: Promise<void> | undefined;
  connection.signal.addEventListener("abort", () => {
    if (!closing) handlers.onError?.(new Error("ACP connection closed unexpectedly"));
  });
  return {
    get agentCapabilities() {
      return agentCapabilities;
    },
    get agentInfo() {
      return agentInfo;
    },
    async initialize() {
      const response = await connection.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: buildClientCapabilities(handlers),
        clientInfo: CLIENT_INFO,
      });
      agentCapabilities = response.agentCapabilities;
      agentInfo = response.agentInfo ?? undefined;
      return response;
    },
    newSession: (params) => connection.newSession(params),
    loadSession: (params) => connection.loadSession(params),
    async prompt(params) {
      const response = await connection.prompt(params);
      handlers.onEvent(translatePromptResponse(response));
      return response;
    },
    cancel: (params) => connection.cancel(params),
    setSessionMode: (params) => connection.setSessionMode(params),
    setSessionModel: (params) => connection.unstable_setSessionModel(params),
    setSessionConfigOption: (params) => connection.setSessionConfigOption(params),
    close() {
      closePromise ??= (async () => {
        closing = true;
        try {
          await stream.writable.close();
        } catch {
          // 流可能已被对端/错误关闭；close 幂等，不再抛出。
        }
      })();
      return closePromise;
    },
  };
}

/** spawn 形态：外部 agent 进程 + stdio 流 + 连接生命周期。 */
export function createAcpClient(
  config: AcpAgentConfig,
  handlers: AcpBridgeHandlers,
): AcpConnection {
  const child = spawn(config.command, config.args ?? [], {
    cwd: config.cwd,
    env: { ...process.env, ...resolveAcpAgentHomeEnv(process.env), ...config.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // Windows 的 npm 全局 shim 是 .cmd/.bat，Node 要求经 shell 启动（CVE 修复后的强制约束）；
    // 命令来自 Host 受控注册表，.exe/裸 ELF 路径保持无 shell _spawn。
    ...(process.platform === "win32" && /\.(cmd|bat)$/i.test(config.command)
      ? { shell: true }
      : {}),
  });
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );
  const connection = createAcpConnection(stream, handlers);
  let closing = false;
  let closePromise: Promise<void> | undefined;
  const fail = (error: Error) => {
    if (closing) return;
    handlers.onError?.(error);
    closePromise ??= doClose();
    void closePromise;
  };
  const doClose = async () => {
    closing = true;
    await connection.close();
    // spawn 失败（如 ENOENT）时没有 pid，Windows 上 kill 会抛 EINVAL。
    if (child.pid !== undefined) child.kill();
    await exited;
  };
  child.once("error", (error) => fail(error));
  child.once("exit", (code, signal) => {
    if (!closing) fail(new Error(`ACP agent exited unexpectedly (code=${code}, signal=${signal})`));
  });
  return {
    get agentCapabilities() {
      return connection.agentCapabilities;
    },
    get agentInfo() {
      return connection.agentInfo;
    },
    initialize: () => connection.initialize(),
    newSession: (params) => connection.newSession(params),
    loadSession: (params) => connection.loadSession(params),
    prompt: (params) => connection.prompt(params),
    cancel: (params) => connection.cancel(params),
    setSessionMode: (params) => connection.setSessionMode(params),
    setSessionModel: (params) => connection.setSessionModel(params),
    setSessionConfigOption: (params) => connection.setSessionConfigOption(params),
    close() {
      closePromise ??= doClose();
      return closePromise;
    },
  };
}