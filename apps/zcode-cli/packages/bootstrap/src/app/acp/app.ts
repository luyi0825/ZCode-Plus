// ACP 会话 facade（docs/acp-agent-backend.md §12.3）：以 ZCodeApp 形态接入既有协议装配。
// 实现真实子集（输入/停止/恢复/transcript/标题/历史/只读 getter），其余命令显式拒绝。
// 拒绝矩阵用类型系统保证完整：ZCodeApp 必填方法缺一个都会编译失败。
import { resolve } from "node:path";
import {
  createProjectId,
  createSessionEvent,
  SessionEventType,
  SESSION_ENTRY_ACP_SESSION,
  type AcpChildExecutionRequest,
  type AcpChildExecutor,
  type InputHistoryKind,
  type MessageWithParts,
  type SessionEvent,
  type SessionId,
  type SupportedLocale,
  type TraceContext,
  type TurnId,
} from "@zcode/contracts";
import type { ResumeSessionResult, TurnResult } from "@zcode/core";
import { createInMemorySessionEventStore } from "@zcode/adapters/storage";
import { loadSessionTranscriptFromStore } from "../../session-transcript.js";
import type { PromptInput, SendInputOptions, ZCodeApp, ZCodeAppOptions } from "../types.js";
import {
  AcpUnsupportedCommandError,
  type AcpAgentBackendConfig,
  type AcpPersistedSessionState,
  type AcpParentSubagentPort,
} from "./contract.js";
import { createAcpRuntimeShim } from "./runtime-shim.js";
import { AcpSessionRuntime } from "./session-runtime.js";
import { createAcpParentSubagentPort } from "./subagent-parent-port.js";
import { createAcpSubagentMcpBroker, type AcpSubagentMcpBroker } from "./subagent-mcp-broker.js";

function normalizePromptText(input: PromptInput): string {
  return typeof input === "string" ? input : input.text;
}

function hasAttachments(input: PromptInput): boolean {
  return typeof input !== "string" && (input.attachments?.length ?? 0) > 0;
}

// 与 core/runtime/helpers/project.ts 同语义（未公开导出，不得跨包深导入）。
function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "session";
}

export function createAcpChildExecutor(options: {
  resolveBackend: (backendId: string) => AcpAgentBackendConfig | undefined;
  version: string;
  sessionStore?: ZCodeAppOptions["sessionStore"];
  eventStore?: ZCodeAppOptions["eventStore"];
  permissionBroker?: ZCodeAppOptions["permissionBroker"];
  loggerFactory?: ZCodeAppOptions["loggerFactory"];
}): AcpChildExecutor {
  return {
    async run(request: AcpChildExecutionRequest) {
      request.signal?.throwIfAborted();
      const resolved = options.resolveBackend(request.backendId);
      if (!resolved) {
        throw new Error(`ACP 子智能体后端「${request.backendId}」不可用或已停用。`);
      }
      const systemPrompt = request.systemPrompt?.trim();
      const promptText = systemPrompt ? `${systemPrompt}\n\n${request.prompt}` : request.prompt;
      let resumeState: AcpPersistedSessionState | undefined;
      if (request.resumeFromStore && options.sessionStore?.sessionEntries) {
        const entries = await options.sessionStore.sessionEntries({ sessionID: request.sessionId });
        resumeState = entries.find((entry) => entry.type === SESSION_ENTRY_ACP_SESSION)?.data as
          | AcpPersistedSessionState
          | undefined;
      }
      const logger = options.loggerFactory?.createLogger("zcode.acp.subagent");
      const runtime = new AcpSessionRuntime({
        sessionId: request.sessionId,
        cwd: request.workingDirectory,
        workspacePath: request.workspaceRoot,
        ...(request.workspaceIdentity ? { workspaceIdentity: request.workspaceIdentity } : {}),
        config: {
          ...resolved,
          ...(request.modelId ? { modelId: request.modelId } : {}),
          ...(request.thoughtLevel ? { thoughtLevel: request.thoughtLevel } : {}),
          ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
        },
        traceContext: request.traceContext,
        version: options.version,
        parentSessionId: request.parentSessionId,
        ...(request.signal ? { signal: request.signal } : {}),
        ...(options.sessionStore ? { sessionStore: options.sessionStore } : {}),
        ...(options.eventStore ? { eventStore: options.eventStore } : {}),
        ...(request.permissionBroker ? { permissionBroker: request.permissionBroker } : {}),
        ...(resumeState ? { resumeState } : {}),
        ...(logger
          ? {
              logger: {
                warn: (message: string, context?: Record<string, unknown>) =>
                  logger.warn(message, context),
                error: (message: string, context?: Record<string, unknown>) =>
                  logger.error(message, undefined, context),
              },
            }
          : {}),
      });
      const events: SessionEvent[] = [];
      const unsubscribe = runtime.subscribeEvents({
        onSessionEvent: (event) => {
          events.push(event);
          request.reportActivity?.();
          request.onEvent?.(event);
        },
      });
      let closePromise: Promise<void> | undefined;
      const closeRuntime = () => (closePromise ??= runtime.close());
      const cancel = () => {
        runtime.cancel();
        void closeRuntime().catch((error: unknown) => {
          logger?.warn("ACP child close after abort failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      };
      request.signal?.addEventListener("abort", cancel, { once: true });
      try {
        await runtime.start();
        await runtime.ensureSessionPersisted(promptText);
        await request.onSessionReady?.();
        const started = await runtime.sendInput(promptText, {
          traceContext: request.traceContext,
        });
        const result = await started.completion;
        const terminal = events.findLast(
          (event) =>
            event.turnId === started.turnId &&
            (event.type === SessionEventType.TurnComplete ||
              event.type === SessionEventType.TurnError),
        );
        if (!terminal || terminal.type !== SessionEventType.TurnComplete) {
          const payload = terminal?.payload as { error?: { message?: string } } | undefined;
          throw new Error(payload?.error?.message ?? "ACP 子智能体未返回终态。");
        }
        const completion = terminal.payload as { resultType?: string; tokenCount?: number };
        if (completion.resultType === "cancelled") {
          throw new Error("ACP 子智能体已取消。");
        }
        return {
          response: result.response,
          traceId: result.traceId,
          events,
          ...(typeof completion.tokenCount === "number"
            ? { totalTokens: completion.tokenCount }
            : {}),
        };
      } finally {
        request.signal?.removeEventListener("abort", cancel);
        unsubscribe();
        await closeRuntime();
      }
    },
  };
}

export async function createAcpApp(options: ZCodeAppOptions): Promise<ZCodeApp> {
  const config = options.agentBackend;
  if (!config || config.kind !== "acp") {
    throw new Error('createAcpApp requires options.agentBackend.kind === "acp"');
  }
  const sessionId = (options.sessionId ?? `sess_${crypto.randomUUID()}`) as SessionId;
  const traceContext = options.traceContext ?? {
    traceId: crypto.randomUUID() as TraceContext["traceId"],
    sessionId,
  };
  const cwd = resolve(options.runtimeConfig?.workingDirectory ?? process.cwd());
  const workspacePath = options.runtimeConfig?.workspacePath ?? cwd;
  const workspaceIdentity = options.runtimeConfig?.memory?.workspaceIdentity?.trim();
  const sessionStore = options.sessionStore;
  const runtimeEventStore = options.eventStore ?? createInMemorySessionEventStore();
  const logger = options.loggerFactory?.createLogger("zcode.acp");

  // 冷恢复：读取持久化的外部会话映射（§12.5）；command 仍来自 Host 受控配置。
  let resumeState: AcpPersistedSessionState | undefined;
  if (options.resume && sessionStore?.sessionEntries) {
    const entries = await sessionStore.sessionEntries({ sessionID: sessionId });
    const entry = entries.find((candidate) => candidate.type === SESSION_ENTRY_ACP_SESSION);
    if (entry) resumeState = entry.data as AcpPersistedSessionState;
  }

  let runtime!: AcpSessionRuntime;
  let parentSubagentPort: AcpParentSubagentPort | undefined;
  let subagentBroker: AcpSubagentMcpBroker | undefined;
  try {
    if (options.readSubagentRuntimeConfig && options.loggerFactory && logger) {
      const acpBackends = new Map<string, AcpAgentBackendConfig>();
      const acpChildExecutor = createAcpChildExecutor({
        resolveBackend: (backendId) => acpBackends.get(backendId),
        version: options.version ?? "0.0.0",
        ...(sessionStore ? { sessionStore } : {}),
        eventStore: runtimeEventStore,
        ...(options.permissionBroker ? { permissionBroker: options.permissionBroker } : {}),
        loggerFactory: options.loggerFactory,
      });
      parentSubagentPort = createAcpParentSubagentPort({
        sessionId,
        traceContext,
        workingDirectory: cwd,
        workspaceRoot: workspacePath,
        workspaceIdentity,
        outputRootDir: options.runtimeConfig?.subagents?.outputRootDir,
        readSubagentRuntimeConfig: options.readSubagentRuntimeConfig,
        acpChildExecutor,
        acpBackends,
        eventStore: runtimeEventStore,
        ...(sessionStore ? { sessionStore } : {}),
        ...(options.permissionBroker ? { permissionBroker: options.permissionBroker } : {}),
        loggerFactory: options.loggerFactory,
        getCurrentTurnId: () => runtime.currentTurnId,
        appendParentEvent: (event, eventTraceContext) =>
          runtime.appendParentEvent(event, eventTraceContext),
        ...(options.eventSink
          ? { onChildEvent: (event: SessionEvent) => options.eventSink?.onSessionEvent(event) }
          : {}),
      });
      subagentBroker = createAcpSubagentMcpBroker({
        port: parentSubagentPort,
        sessionId,
        cwd,
        logger,
      });
      await subagentBroker.ready;
    }

    runtime = new AcpSessionRuntime({
      sessionId,
      cwd,
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      config,
      traceContext,
      version: options.version ?? "0.0.0",
      ...(sessionStore ? { sessionStore } : {}),
      eventStore: runtimeEventStore,
      ...(options.permissionBroker ? { permissionBroker: options.permissionBroker } : {}),
      ...(resumeState ? { resumeState } : {}),
      ...(subagentBroker ? { mcpServers: [subagentBroker.mcpServer] } : {}),
      cancelActiveSubagents: () => subagentBroker?.cancelActive(),
      // contracts Logger.error 签名是 (message, error?, context?)，facade 结构类型是
      // (message, context?)；在唯一边界适配，避免把 Error 位误传成 context。
      ...(logger
        ? {
            logger: {
              warn: (message: string, context?: Record<string, unknown>) =>
                logger.warn(message, context),
              error: (message: string, context?: Record<string, unknown>) =>
                logger.error(message, undefined, context),
            },
          }
        : {}),
    });
    await runtime.start();
  } catch (error) {
    await parentSubagentPort?.close().catch(() => undefined);
    await subagentBroker?.close().catch(() => undefined);
    await (runtime as AcpSessionRuntime | undefined)?.close().catch(() => undefined);
    throw error;
  }

  let customTitle: string | undefined;
  const setCustomSessionTitle = async (input: {
    title: string;
    traceContext?: TraceContext;
  }): Promise<void> => {
    const previousTitle = customTitle ?? "";
    customTitle = input.title;
    await sessionStore?.updateSession({
      id: sessionId,
      title: input.title,
      titleSource: "custom",
    });
    // 标题事实经既有事件链路同步三端任务索引（同 core setCustomSessionTitle 收敛路径）。
    runtime.emitExternalEvent(
      createSessionEvent(
        SessionEventType.SessionTitleUpdated,
        sessionId,
        { previousTitle, source: "custom", title: input.title },
        { traceId: (input.traceContext ?? traceContext).traceId },
      ),
    );
  };
  const shim = createAcpRuntimeShim(runtime, {
    setCustomSessionTitle,
    isSessionPersisted: () => runtime.persisted,
  });

  const projectId = createProjectId(slugify(workspacePath).slice(0, 80) || "default");
  const sendInput = async (
    input: PromptInput,
    sendOptions?: SendInputOptions,
  ): Promise<{ kind: "started_turn"; turnId: TurnId; completion: Promise<TurnResult> }> => {
    if (hasAttachments(input)) {
      throw new AcpUnsupportedCommandError("attachments（ACP 后端当前仅支持纯文本输入）");
    }
    const text = normalizePromptText(input);
    const started = await runtime.sendInput(text, {
      ...(sendOptions?.inputId ? { inputId: sendOptions.inputId } : {}),
      ...(sendOptions?.traceContext ? { traceContext: sendOptions.traceContext } : {}),
    });
    return { kind: "started_turn", turnId: started.turnId, completion: started.completion };
  };

  const reject = (command: string) => (): never => {
    throw new AcpUnsupportedCommandError(command);
  };

  const implemented = {
    sessionId,
    traceId: traceContext.traceId as string,
    runtime: shim,
    agentBackendKind: "acp" as const,
    // 会话态后端标识与模型切换（§16）：投影种子读 runtime 真值；切换走专用通道，
    // 原生 setModel 仍在拒绝矩阵（两套模型身份不混用）。
    getAgentBackendState: () => runtime.getAgentBackendState(),
    setAgentBackendModel: (modelId: string) => runtime.switchModel(modelId),
    setAgentBackendThoughtLevel: (value: string) => runtime.switchThoughtLevel(value),
    setAgentBackendMode: (zcodeMode: string) => runtime.setZCodeMode(zcodeMode),
    close: async () => {
      try {
        await parentSubagentPort?.close();
      } finally {
        try {
          await subagentBroker?.close();
        } finally {
          await runtime.close();
        }
      }
    },
    getMode: () => "build" as const,
    // ACP agent 自管模型；空串表示无 ZCode 模型身份（admission 见 §12.2）。
    getModel: () => "",
    getLocale: () =>
      (String(options.uiLocale ?? "").startsWith("zh") ? "zh-CN" : "en-US") as SupportedLocale,
    getTheme: () => "auto" as const,
    getDefaultThoughtLevel: () => undefined,
    getThoughtLevel: () => undefined,
    listModels: () => [],
    listThoughtLevels: () => [],
    loadSessionTranscript: () => loadSessionTranscriptFromStore({ sessionId, sessionStore }),
    readTodos: async () => [],
    readTarget: async () => null,
    readSubagents: async () => ({
      revision: 0,
      childSessionIds: [],
      running: [],
      ended: { total: 0, items: [] },
    }),
    setCustomSessionTitle,
    recordInputHistory: async (input: PromptInput, kind: InputHistoryKind = "prompt") => {
      if (!options.inputHistoryStore) return null;
      return options.inputHistoryStore.recordInputHistory({
        projectID: projectId,
        sessionID: sessionId,
        text: normalizePromptText(input),
        kind,
      });
    },
    recallPreviousInputHistory: async (skip?: number) => {
      if (!options.inputHistoryStore) return null;
      return options.inputHistoryStore.recallPreviousInputHistory({
        projectID: projectId,
        ...(skip !== undefined ? { skip } : {}),
      });
    },
    resume: async (resumeOptions?: {
      persistedMessages?: MessageWithParts[];
    }): Promise<ResumeSessionResult> => ({
      directory: cwd,
      persistedMessagesReloadRequired: false,
      readFileStateRestoredCount: 0,
      readFileStateSkippedUnreadableEditCount: 0,
      traceId: traceContext.traceId,
      appliedMessageCount: 0,
      interruptedToolCount: 0,
      messageCount: resumeOptions?.persistedMessages?.length ?? 0,
      partCount: 0,
    }),
    sendInput,
    submitPrompt: async (prompt: PromptInput): Promise<TurnResult> => {
      const started = await sendInput(prompt);
      return started.completion;
    },
  };

  // 显式拒绝矩阵：ACP agent 自管模型/模式/执行，ZCode 自持 history 的能力不适用。
  const unsupported = {
    callMcpToolForUi: reject("callMcpToolForUi"),
    clearQueueItems: reject("clearQueueItems"),
    clearTarget: reject("goal"),
    completeExternalQueueDrain: reject("queue"),
    connectMcpServer: reject("mcp"),
    continueActiveTarget: reject("goal"),
    disconnectMcpServer: reject("mcp"),
    editQueueItem: reject("editQueueItem"),
    expertWorkflowStatus: reject("expertWorkflow"),
    forkFromCheckpoint: reject("checkpoint"),
    generateWorkspaceText: reject("generateWorkspaceText"),
    getMcpAppConnectionSnapshot: reject("mcp"),
    getMcpToolVisibility: reject("mcp"),
    getPluginReferenceCatalog: reject("plugins"),
    getSkillCatalog: reject("skills"),
    listCheckpoints: reject("checkpoint"),
    listMcpResourceTemplatesForUi: reject("mcp"),
    listMcpResourcesForUi: reject("mcp"),
    listMcpServers: reject("mcp"),
    listPlugins: reject("plugins"),
    lockQueueItemEdit: reject("editQueueItem"),
    markQueueItemPromoting: reject("queue"),
    onMcpAppConnectionInvalidated: reject("mcp"),
    reconnectMcpAppConnection: reject("mcp"),
    readBackgroundBashOutput: reject("backgroundTask"),
    readMcpResource: reject("mcp"),
    readMcpResourceForUi: reject("mcp"),
    readPromptAttachment: reject("attachments"),
    readSubagentTranscript: reject("subagent"),
    readToolResultArtifact: reject("toolArtifact"),
    releaseQueueItemEdit: reject("editQueueItem"),
    releaseQueueItemReservation: reject("queue"),
    reloadWorkspaceHookTrust: reject("workspaceHook"),
    removeQueueItem: reject("removeQueueItem"),
    reorderQueueItem: reject("reorderQueueItem"),
    replaceMcpAppProvidedTools: reject("mcp"),
    requestWorkspaceHookReview: reject("workspaceHook"),
    reserveQueueItem: reject("queue"),
    resolvePromptAttachmentPreviewSource: reject("attachments"),
    respondWorkspaceHookReview: reject("workspaceHook"),
    resumeExpertWorkflow: reject("expertWorkflow"),
    revokeWorkspaceHookTrust: reject("workspaceHook"),
    runExpertWorkflow: reject("expertWorkflow"),
    sampleModel: reject("sampleModel"),
    setFollowupMode: reject("setFollowupMode"),
    setLocale: reject("setLocale"),
    setMode: reject("setMode"),
    setModel: reject("setModel"),
    setPluginEnabled: reject("plugins"),
    setQueueAutoDrain: reject("queue"),
    setTarget: reject("goal"),
    setThoughtLevel: reject("setThoughtLevel"),
    steerTurn: reject("steerTurn"),
    stopExpertWorkflow: reject("expertWorkflow"),
    subscribeMcpResourceForUi: reject("mcp"),
    testModelConnectivity: reject("testModelConnectivity"),
    toggleWorkspaceHookReviewItem: reject("workspaceHook"),
    uninstallPlugin: reject("plugins"),
    unsubscribeMcpResourceForUi: reject("mcp"),
    unsubscribeMcpResourcesForUi: reject("mcp"),
    updateTargetStatus: reject("goal"),
    waitForMcpAppConnection: reject("mcp"),
    writePromptAttachment: reject("attachments"),
  };

  const app: ZCodeApp = { ...implemented, ...unsupported };
  return app;
}
