// `zcode acp`：对外是 ACP agent（stdio），对内把请求转给 ZCode 桌面应用的 ACP bridge。
// 本进程不执行任何会话逻辑，只做编号对应、请求转发和内容翻译（docs/acp-agent-entry.md §4）。
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { AgentSideConnection, RequestError, ndJsonStream } from "@agentclientprotocol/sdk";
import type { AcpBridgeNotification } from "@zcode/shared";
import {
  AcpBridgeRequestError,
  AcpBridgeUnavailableError,
  type AcpBridgeClient,
} from "./bridgeClient.js";
import { createAcpEntryProjection } from "./projection.js";
import type { AcpEntrySessionMap } from "./sessionMap.js";

const PROTOCOL_VERSION = 1;
const AGENT_INFO = { name: "zcode-acp", version: "0.1.0" };
/** Host 的应答可能晚于它推送的首批内容；为尚未对应上的会话先缓存这些内容。 */
const MAX_UNMAPPED_NOTIFICATIONS = 200;

/** Host 的错误码 → 客户端可读的提示；未列出的错误码直接透出 Host 的说明。 */
const ERROR_MESSAGES: Record<string, string> = {
  app_not_running: "ZCode 桌面应用未运行，请先打开 ZCode",
  project_not_found: "这个文件夹还不是 ZCode 项目，请先在 ZCode 里把它添加为项目",
  session_not_found: "会话在 ZCode 中不存在",
  not_running: "会话当前没有在运行",
};

type TurnEnd = "end_turn" | "cancelled";

interface SessionSettings {
  /** 仅新建、尚未在 ZCode 创建的会话带有 cwd；首个 prompt 用它创建会话。 */
  cwd?: string;
  model?: string;
  /** 会话还在创建途中就收到取消：创建完成后立即停止。 */
  cancelRequested?: boolean;
}

interface PendingTurn {
  resolve(stopReason: TurnEnd): void;
}

export interface AcpAgentServerOptions {
  bridge: AcpBridgeClient;
  sessions: AcpEntrySessionMap;
  stdin: Readable;
  stdout: Writable;
}

function promptText(params: { prompt: Array<{ type: string; text?: string }> }): string {
  return params.prompt
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n");
}

/** 运行到 stdin 关闭为止；关闭时结束待处理的 prompt 并释放与应用的连接。 */
export async function runAcpAgentServer(options: AcpAgentServerOptions): Promise<void> {
  const { bridge, sessions, stdin, stdout } = options;
  const projection = createAcpEntryProjection();
  const settings = new Map<string, SessionSettings>();
  const pendingTurns = new Map<string, PendingTurn>();
  const unmapped: AcpBridgeNotification[] = [];
  /** 客户端直接用 ZCode 会话 ID 调 session/load 的会话：两种编号相同，不经对应表。 */
  const directSessionIds = new Set<string>();
  let conn: AgentSideConnection;

  function zcodeSessionIdOf(acpSessionId: string): string | undefined {
    return (
      sessions.zcodeSessionId(acpSessionId) ??
      (directSessionIds.has(acpSessionId) ? acpSessionId : undefined)
    );
  }

  function acpSessionIdOf(zcodeSessionId: string): string | undefined {
    return (
      sessions.acpSessionId(zcodeSessionId) ??
      (directSessionIds.has(zcodeSessionId) ? zcodeSessionId : undefined)
    );
  }

  function endTurn(acpSessionId: string, stopReason: TurnEnd): void {
    const pending = pendingTurns.get(acpSessionId);
    if (!pending) return;
    pendingTurns.delete(acpSessionId);
    pending.resolve(stopReason);
  }

  function endAllTurns(): void {
    for (const acpSessionId of Array.from(pendingTurns.keys()))
      endTurn(acpSessionId, "cancelled");
  }

  function handleNotification(notification: AcpBridgeNotification): void {
    const acpSessionId = acpSessionIdOf(notification.params.sessionId);
    // 会话还没对应上（Host 的应答尚未到达）：先缓存，对应关系建立后补发。
    if (!acpSessionId) {
      if (unmapped.length < MAX_UNMAPPED_NOTIFICATIONS) unmapped.push(notification);
      return;
    }
    for (const update of projection.ingest(acpSessionId, notification))
      void conn.sessionUpdate({ sessionId: acpSessionId, update });
    if (notification.method === "turn") {
      const state = notification.params.state;
      if (state === "completed") endTurn(acpSessionId, "end_turn");
      else if (state === "interrupted") endTurn(acpSessionId, "cancelled");
      else if (state === "failed") {
        // ACP 没有表示失败的 stopReason：先把失败告知客户端，再按正常结束收尾。
        void conn.sessionUpdate({
          sessionId: acpSessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "\n[ZCode] 这一轮执行失败。" },
          },
        });
        endTurn(acpSessionId, "end_turn");
      }
    } else if (notification.method === "invalidated") endTurn(acpSessionId, "cancelled");
  }

  /** 把应用侧的错误换算成用户能看懂的原因。 */
  function requestFailure(error: unknown): Error {
    if (error instanceof AcpBridgeUnavailableError || error instanceof AcpBridgeRequestError)
      return new Error(ERROR_MESSAGES[error.code] ?? error.message);
    return error instanceof Error ? error : new Error(String(error));
  }

  async function bridgeRequest<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw requestFailure(error);
    }
  }

  /** 新建、加载会话只能用错误应答报告失败；原因放在应答的 data 里。 */
  async function strictRequest<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await bridgeRequest(run);
    } catch (error) {
      throw RequestError.internalError((error as Error).message);
    }
  }

  const unsubscribeNotifications = bridge.onNotification(handleNotification);
  const unsubscribeClose = bridge.onClose(endAllTurns);

  conn = new AgentSideConnection(
    () => ({
      async initialize() {
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { loadSession: true },
          agentInfo: AGENT_INFO,
          authMethods: [],
        };
      },
      async newSession(params) {
        // 先确认应用在运行：未运行时在新建会话这一步就给出明确提示，而不是等到第一条消息。
        const models = await strictRequest(() => bridge.request("listModels", {}));
        const sessionId = `zcode-acp-${randomUUID()}`;
        settings.set(sessionId, { cwd: params.cwd });
        const availableModels = models.models.map((model) => ({
          modelId: model.modelId,
          name: model.name,
        }));
        return {
          sessionId,
          // 有可选模型时才声明 models：声明后客户端才会调用 session/set_model。
          ...(availableModels.length > 0
            ? {
                models: {
                  availableModels,
                  currentModelId:
                    models.currentModelId ?? availableModels[0]!.modelId,
                },
              }
            : {}),
        };
      },
      async loadSession(params) {
        const zcodeSessionId = sessions.zcodeSessionId(params.sessionId);
        if (!zcodeSessionId) {
          // 不是本入口发过的编号：按 ZCode 会话 ID 原样处理，不存在时由应用报错。
          await strictRequest(() =>
            bridge.request("loadSession", { sessionId: params.sessionId }),
          );
          directSessionIds.add(params.sessionId);
        }
        if (!settings.has(params.sessionId)) settings.set(params.sessionId, {});
        return {};
      },
      async unstable_setSessionModel(params) {
        const current = settings.get(params.sessionId);
        if (!current) throw RequestError.invalidParams("Unknown session");
        current.model = params.modelId;
        return {};
      },
      async prompt(params) {
        const text = promptText(params);
        const current = settings.get(params.sessionId);
        if (!current) throw RequestError.invalidParams("Unknown session");
        if (!text.trim()) throw RequestError.invalidParams("Only text prompts are supported");
        const model = current.model;
        // 先登记待处理的轮再发请求：创建途中到达的 cancel 才找得到这一轮。
        const turn = new Promise<TurnEnd>((resolve) =>
          pendingTurns.set(params.sessionId, { resolve }),
        );
        try {
          const known = zcodeSessionIdOf(params.sessionId);
          if (known) {
            await bridgeRequest(() =>
              bridge.request("sendText", {
                sessionId: known,
                text,
                ...(model ? { model } : {}),
              }),
            );
          } else {
            const created = await bridgeRequest(() =>
              bridge.request("newSession", {
                cwd: current.cwd ?? "",
                text,
                ...(model ? { model } : {}),
              }),
            );
            await sessions.record(params.sessionId, created.sessionId);
            for (const buffered of unmapped.splice(0)) handleNotification(buffered);
          }
        } catch (error) {
          pendingTurns.delete(params.sessionId);
          // ACP 的错误应答只把原因放在附带数据里，客户端未必展示；写进对话用户一定能看到。
          void conn.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: `[ZCode] ${(error as Error).message}` },
            },
          });
          return { stopReason: "end_turn" };
        }
        if (current.cancelRequested) {
          current.cancelRequested = false;
          const created = zcodeSessionIdOf(params.sessionId);
          if (created)
            await bridgeRequest(() => bridge.request("cancel", { sessionId: created }));
        }
        return { stopReason: await turn };
      },
      async cancel(params) {
        // 本协议库版本的取消通知带有要取消的会话编号；不是待处理的轮时忽略。
        const acpSessionId = params.sessionId;
        if (!pendingTurns.has(acpSessionId)) return;
        const zcodeSessionId = zcodeSessionIdOf(acpSessionId);
        if (zcodeSessionId) {
          void bridge.request("cancel", { sessionId: zcodeSessionId }).catch(() => undefined);
        } else {
          const current = settings.get(acpSessionId);
          if (current) current.cancelRequested = true;
        }
      },
      async authenticate() {
        return {};
      },
    }),
    ndJsonStream(
      Writable.toWeb(stdout),
      Readable.toWeb(stdin) as ReadableStream<Uint8Array>,
    ),
  );

  const release = () => {
    unsubscribeNotifications();
    unsubscribeClose();
    endAllTurns();
    bridge.dispose();
  };
  if (stdin.readableEnded || stdin.destroyed) {
    release();
    return;
  }
  await new Promise<void>((resolve) => {
    stdin.once("end", resolve);
    stdin.once("close", resolve);
  });
  release();
}
