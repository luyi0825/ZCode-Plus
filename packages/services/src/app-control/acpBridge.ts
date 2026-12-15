import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  acpBridgeNewSessionParamsSchema,
  acpBridgeRequestSchema,
  acpBridgeSendTextParamsSchema,
  acpBridgeSessionParamsSchema,
  type AcpBridgeNotification,
  type AcpBridgeResponse,
  type AcpBridgeResults,
  type AcpBridgeRow,
  type AcpBridgeTurnState,
} from "@zcode/shared";
import type { ConversationRow, ConversationSnapshot } from "@zcode/shared/zcode-protocol-v4";
import {
  SessionControlError,
  type AppSessionRef,
  type AppTrustedContext,
} from "@zcode/session-control/contracts";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { IProjectService, VirtualProject } from "#src/project/contract.js";
import type { AppControlServiceHandle } from "#src/app-control/contract.js";
import {
  observeAppConversation,
  readAppLiveSummary,
  type AppConversationObservation,
} from "#src/app-control/observation.js";
import type { IZCodeAgentService } from "#src/zcode-agent/zcodeAgent.js";
import type { ZodType } from "zod";

const logger = createServiceLogger("acp-bridge");

/** 桌面 Host 为每个外部连接装配一个 bridge；send 把应答与通知写回该连接。 */
export interface AcpBridgeDependencies {
  appControl: AppControlServiceHandle;
  projects: Pick<IProjectService, "readProjects" | "readTree">;
  agent: IZCodeAgentService;
  models: Pick<IModelSelectionService, "getView">;
  send: (message: AcpBridgeResponse | AcpBridgeNotification) => void;
}

export interface AcpBridge {
  /** 处理一条来自外部进程的请求；连 id 都读不出的消息只记日志。 */
  handle(raw: unknown): Promise<void>;
  /** 连接关闭：中止全部订阅，此后到达的请求一律按取消处理。 */
  dispose(): Promise<void>;
}

/** 面向外部的错误：code 供 `zcode acp` 翻译成客户端可读的提示。 */
class AcpBridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** bridge 跟随的轮：由发起它的命令确定；轮头可能滚出尾窗，所以同时记下 turnId 与 rowId。 */
interface SessionFollow {
  observation?: AppConversationObservation;
  commandId: string;
  turnId?: string;
  headerRowId?: number;
  state?: AcpBridgeTurnState;
  executionId?: string;
  /** 订阅已结束（失效或流关闭）；再次跟随时需要重新订阅。 */
  ended?: boolean;
  /** 已推送行的序列化内容；只推送发生变化的行。 */
  sent: Map<number, string>;
}

const TURN_STATE_BY_HEADER_STATE: Record<string, AcpBridgeTurnState> = {
  running: "running",
  completedSuccess: "completed",
  completedInterrupted: "interrupted",
  failed: "failed",
};

function isSameOrUnder(root: string, target: string): boolean {
  const normalize = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const rootPath = normalize(root);
  const targetPath = normalize(target);
  return targetPath === rootPath || targetPath.startsWith(rootPath + path.sep);
}

function shapeRow(row: ConversationRow): AcpBridgeRow | undefined {
  switch (row.kind) {
    case "assistantText":
      return {
        rowId: row.rowId,
        kind: "text",
        text: row.text,
        state: row.state,
      };
    case "reasoning":
      return {
        rowId: row.rowId,
        kind: "reasoning",
        text: row.text,
        state: row.state,
      };
    case "toolCall":
      return {
        rowId: row.rowId,
        kind: "tool",
        toolCallId: row.toolCallId,
        toolName: row.toolName,
        status: row.status,
        inputText: row.inputText,
        ...(row.output ? { outputText: row.output.text } : {}),
        ...(row.error ? { error: row.error.message } : {}),
      };
    default:
      return undefined;
  }
}

export function createAcpBridge(deps: AcpBridgeDependencies): AcpBridge {
  const sourceServerId = deps.appControl.sourceServerId;
  const controller = new AbortController();
  const connectionId = `acp-bridge:${randomUUID()}`;
  const follows = new Map<string, SessionFollow>();
  let disposed = false;
  let contextPromise: Promise<AppTrustedContext> | undefined;

  // 客户端类调用方（docs/plugins/extension-host.md §17.2）：来源 acpClient 只在这里注入。
  const binding = {
    kind: "client" as const,
    clientId: "acp-bridge",
    connectionId,
    sourceServerId,
    inputSource: { kind: "acpClient" as const },
    signal: controller.signal,
    assertCurrent: () => {
      if (disposed) throw new SessionControlError("cancelled", "ACP bridge connection closed");
    },
  };

  function context(): Promise<AppTrustedContext> {
    contextPromise ??= deps.appControl.service.bindClient(binding);
    return contextPromise;
  }

  /** 只在本 Host 的任务里按会话 ID 找引用；找不到视为不存在。 */
  async function sessionRefById(sessionId: string): Promise<AppSessionRef> {
    const task = (await deps.projects.readTree()).tasks.find(
      (item) => item.taskId === sessionId && item.hostId === sourceServerId,
    );
    if (!task) throw new AcpBridgeError("session_not_found", "Session is not found in ZCode");
    return {
      kind: "app",
      sourceServerId,
      workspacePath: task.workspacePath,
      ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
      sessionId: task.taskId,
      ...(task.projectId
        ? {
            project: {
              kind: "app" as const,
              projectId: task.projectId,
              sourceServerId,
            },
          }
        : {}),
    };
  }

  /** cwd 等于某个 root 或位于其下时，取 root 最长的未删除项目。 */
  async function resolveProject(cwd: string): Promise<VirtualProject> {
    const projects = await deps.projects.readProjects({
      includeDeleted: false,
      hostId: sourceServerId,
    });
    let matched: { project: VirtualProject; rootLength: number } | undefined;
    for (const project of projects) {
      for (const root of project.roots) {
        if (!isSameOrUnder(root.rootPath, cwd)) continue;
        if (!matched || root.rootPath.length > matched.rootLength)
          matched = { project, rootLength: root.rootPath.length };
      }
    }
    if (!matched)
      throw new AcpBridgeError(
        "project_not_found",
        "This folder is not a ZCode project. Add it as a project in ZCode first.",
      );
    return matched.project;
  }

  function pushSnapshot(
    sessionId: string,
    current: SessionFollow,
    snapshot: ConversationSnapshot,
  ): void {
    const rows = snapshot.rows.window;
    const header = rows.findLast(
      (row) => row.kind === "turnHeader" && row.sourceCommandId === current.commandId,
    );
    if (header?.kind === "turnHeader") {
      current.turnId = header.turnId;
      current.headerRowId = header.rowId;
    }
    // 新一轮的头行还没出现时不推送，避免把上一轮的内容算进来。
    if (current.headerRowId === undefined || current.turnId === undefined) return;
    const changed: AcpBridgeRow[] = [];
    for (const row of rows) {
      if (row.rowId <= current.headerRowId || row.turnId !== current.turnId) continue;
      const shaped = shapeRow(row);
      if (!shaped) continue;
      const key = JSON.stringify(shaped);
      if (current.sent.get(row.rowId) === key) continue;
      current.sent.set(row.rowId, key);
      changed.push(shaped);
    }
    if (changed.length) deps.send({ method: "rows", params: { sessionId, rows: changed } });

    const work = snapshot.control.activeWorks.find(
      (item) => item.sourceCommandId === current.commandId,
    );
    if (work?.foregroundExecutionId) current.executionId = work.foregroundExecutionId;
    const state = turnState(
      current,
      header?.kind === "turnHeader" ? header.state : undefined,
      work !== undefined,
    );
    if (state && state !== current.state) {
      current.state = state;
      deps.send({ method: "turn", params: { sessionId, state } });
    }
  }

  function turnState(
    current: SessionFollow,
    headerState: string | undefined,
    hasActiveWork: boolean,
  ): AcpBridgeTurnState | undefined {
    if (headerState) return TURN_STATE_BY_HEADER_STATE[headerState];
    if (hasActiveWork) return "running";
    // shortcut: 轮头滚出尾窗后分不清 completed 与 failed，按 completed 处理；长轮次终态补齐见 docs/acp-agent-entry.md §7。
    return current.state === "running" ? "completed" : undefined;
  }

  async function pump(sessionId: string, current: SessionFollow): Promise<void> {
    const observation = current.observation;
    if (!observation) return;
    try {
      for await (const next of observation.updates) {
        if ("invalidated" in next) {
          deps.send({ method: "invalidated", params: { sessionId, reason: next.invalidated } });
          return;
        }
        pushSnapshot(sessionId, current, next);
      }
    } catch (error) {
      if (!disposed) logger.warn(undefined, "acp bridge observation failed", error);
    } finally {
      if (follows.get(sessionId) === current) current.ended = true;
    }
  }

  /** 让 bridge 跟随 session 中由 commandId 发起的那一轮；未结束的订阅按会话复用。 */
  async function follow(session: AppSessionRef, commandId: string): Promise<void> {
    const sessionId = session.sessionId;
    const existing = follows.get(sessionId);
    if (existing && !existing.ended) {
      existing.commandId = commandId;
      existing.turnId = undefined;
      existing.headerRowId = undefined;
      existing.state = undefined;
      existing.sent.clear();
      return;
    }
    await existing?.observation?.close();
    const current: SessionFollow = { commandId, sent: new Map() };
    follows.set(sessionId, current);
    const observation = await observeAppConversation(
      deps.agent,
      { session, sessionId, commandId },
      controller.signal,
      connectionId,
      {
        onRowDelta: (delta) => {
          // 只转发当前轮正文行的流式追加：轮头之后、下一轮开始之前的行都属于当前轮。
          if (
            delta.path === "text" &&
            current.headerRowId !== undefined &&
            delta.rowId > current.headerRowId
          )
            deps.send({
              method: "text",
              params: { sessionId, rowId: delta.rowId, append: delta.append },
            });
        },
      },
    );
    current.observation = observation;
    pushSnapshot(sessionId, current, observation.initial);
    void pump(sessionId, current);
  }

  function parse<T>(schema: ZodType<T>, value: unknown, code: string): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new AcpBridgeError(code, "Invalid request parameters");
    return parsed.data;
  }

  async function dispatch(
    id: string,
    method: keyof AcpBridgeResults,
    params: unknown,
  ): Promise<AcpBridgeResults[keyof AcpBridgeResults]> {
    const control = deps.appControl.service.control;
    switch (method) {
      case "newSession": {
        const input = parse(acpBridgeNewSessionParamsSchema, params, "invalid_params");
        const project = await resolveProject(input.cwd);
        const created = await control.createSession(await context(), {
          project: { kind: "app", projectId: project.id },
          prompt: input.text,
          requestId: id,
          ...(input.model ? { model: input.model } : {}),
        });
        if (created.creation !== "created" || !created.session || !created.operation)
          throw new AcpBridgeError(
            "session_create_rejected",
            created.reason ?? "ZCode rejected session creation",
          );
        await follow(created.session, created.operation.commandId);
        return { sessionId: created.session.sessionId };
      }
      case "sendText": {
        const input = parse(acpBridgeSendTextParamsSchema, params, "invalid_params");
        const session = await sessionRefById(input.sessionId);
        const sent = await control.sendToSession(await context(), {
          sessionId: input.sessionId,
          prompt: input.text,
          requestId: id,
          ...(input.model ? { model: input.model } : {}),
        });
        if (sent.admission === "rejected")
          throw new AcpBridgeError("send_rejected", sent.reason ?? "ZCode rejected the message");
        await follow(session, sent.operation.commandId);
        return {};
      }
      case "cancel": {
        const input = parse(acpBridgeSessionParamsSchema, params, "invalid_params");
        const running = follows.get(input.sessionId);
        const executionId =
          running?.executionId ??
          (await readAppLiveSummary(deps.agent, await sessionRefById(input.sessionId)))
            ?.executionId;
        if (!executionId) throw new AcpBridgeError("not_running", "The session is not running");
        const stopped = await control.interruptSession(await context(), {
          sessionId: input.sessionId,
          expectedExecutionId: executionId,
          requestId: id,
        });
        if (stopped.status !== "applied")
          throw new AcpBridgeError(
            "cancel_rejected",
            stopped.reason ?? "ZCode could not stop the session",
          );
        return {};
      }
      case "loadSession": {
        const input = parse(acpBridgeSessionParamsSchema, params, "invalid_params");
        await sessionRefById(input.sessionId);
        return {};
      }
      case "listModels": {
        const view = await deps.models.getView();
        const models = view.providers
          .filter((provider) => provider.config.visibility !== "hidden")
          .flatMap((provider) =>
            provider.models.map((model) => ({
              modelId: `${provider.providerId}/${model.modelId}`,
              name: model.modelId,
            })),
          );
        const preferred = view.preferredSelection;
        return {
          models,
          currentModelId: preferred ? `${preferred.providerId}/${preferred.modelId}` : null,
        };
      }
    }
  }

  function toBridgeError(error: unknown): { code: string; message: string } {
    if (error instanceof AcpBridgeError) return { code: error.code, message: error.message };
    if (error instanceof SessionControlError) return { code: error.code, message: error.message };
    logger.warn(undefined, "acp bridge request failed", error);
    return { code: "internal", message: "ACP bridge request failed" };
  }

  return {
    async handle(raw) {
      const parsed = acpBridgeRequestSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn(undefined, "dropped malformed acp bridge request");
        return;
      }
      const { id, method, params } = parsed.data;
      try {
        if (disposed) throw new SessionControlError("cancelled", "ACP bridge connection closed");
        const result = await dispatch(id, method, params);
        deps.send({ id, ok: true, result });
      } catch (error) {
        deps.send({ id, ok: false, error: toBridgeError(error) });
      }
    },
    async dispose() {
      disposed = true;
      controller.abort();
      const closing = Array.from(follows.values(), (current) => current.observation?.close());
      follows.clear();
      await Promise.all(closing);
    },
  };
}
