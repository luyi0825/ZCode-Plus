// ACP runtime 拥有外部连接、turn 与持久化；事件统一经既有 sink/projection 链路（docs/acp-agent-backend.md §12.4/§12.5）。
import type { McpServer } from "@agentclientprotocol/sdk";
import {
  createAcpClient,
  createAcpSessionIdMap,
  type AcpBridgeEvent,
  type AcpConnection,
  type AcpPermissionOutcome,
  type AcpPermissionRequest,
} from "@zcode/adapters/acp";
import {
  createMessageId,
  createPartId,
  createProjectId,
  createSessionEvent,
  createTurnId,
  EventReducer,
  SESSION_ENTRY_ACP_SESSION,
  SessionEventType,
  type PermissionBrokerPort,
  type SessionEvent,
  type SessionEventSink,
  type SessionEventStorePort,
  type SessionId,
  type SessionProjection,
  type SessionStorePort,
  type ToolCallId,
  type TraceContext,
  type TurnId,
  type WorkspaceId,
} from "@zcode/contracts";
import type { TurnResult } from "@zcode/core";
import { ACP_REASONING_EFFORT_FLAGS } from "@zcode/shared";
import type { AcpAgentBackendConfig, AcpPersistedSessionState } from "./contract.js";
import { AcpBackendConfig } from "./backend-config.js";
import { adaptAcpBridgeEvent, adaptAcpTurnEnd, type AcpTurnAnchors } from "./event-adapter.js";
import {
  persistAcpTurnFinalize,
  trackAcpToolPart,
  type AcpToolRecord,
} from "./tool-part-persistence.js";
import { collectAcpTurnFileChanges } from "./file-change-summary.js";

export interface AcpSessionRuntimeOptions {
  sessionId: SessionId;
  /** 外部 agent 进程 cwd（规范化后的执行目录）。 */
  cwd: string;
  /** 协议入口 workspacePath；持久化保留它，避免冷恢复身份漂移（同 core persistSession）。 */
  workspacePath: string;
  workspaceIdentity?: string;
  config: AcpAgentBackendConfig;
  traceContext: TraceContext;
  version: string;
  parentSessionId?: SessionId;
  sessionStore?: SessionStorePort;
  /** 协议层 record 的内存事件账本；hydration 以它的 latest seq 为 raw 水位（§12.4 第 9 条）。 */
  eventStore?: SessionEventStorePort;
  permissionBroker?: PermissionBrokerPort;
  /** 冷恢复时读取的持久化映射；在场则尝试 loadSession 续接。 */
  resumeState?: AcpPersistedSessionState;
  /** 仅顶层 ACP 父会话注入受控子智能体 MCP；ACP child 必须缺省。 */
  mcpServers?: readonly McpServer[];
  /** 父取消/关闭时取消当前 MCP 委派的 child。 */
  cancelActiveSubagents?: () => void;
  /** 当前父请求的取消信号；启动中的 ACP 连接也归其所有。 */
  signal?: AbortSignal;
  logger?: {
    warn(message: string, context?: Record<string, unknown>): void;
    error(message: string, context?: Record<string, unknown>): void;
  };
}

interface ActiveAcpTurn {
  turnId: TurnId;
  anchors: AcpTurnAnchors;
  inputId?: string;
  text: string;
  reasoning: string;
  tools: Map<string, AcpToolRecord>;
  blockIndex: number;
  startedAt: number;
  tokenCount: number;
  /** turn 内排队的持久化写；finalize 前统一 await，保证落盘先于终态事件。 */
  pendingWrites: Promise<void>[];
  resolve: (result: TurnResult) => void;
}

// 与 core/runtime/helpers/project.ts 同语义（该 helper 未公开导出，不得跨包深导入）。
function titleFromInput(input: string): string {
  const compact = input.trim().replace(/\s+/g, " ");
  if (!compact) return "Untitled session";
  return compact.length <= 60 ? compact : `${compact.slice(0, 57)}...`;
}
function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "session";
}

export class AcpSessionRuntime {
  private readonly options: AcpSessionRuntimeOptions;
  private readonly idMap = createAcpSessionIdMap();
  private readonly reducer = new EventReducer();
  private readonly events: SessionEvent[] = [];
  private readonly sinks = new Set<SessionEventSink>();
  private readonly busyListeners = new Set<(busy: boolean) => void>();
  private connection: AcpConnection | undefined;
  private acpSessionId: string | undefined;
  /** 生效模型（§15.4）：创建期设置成功或 agent 默认；随 entry 持久化供 resume 重设。 */
  private effectiveModelId: string | undefined;
  /** ACP 配置状态机（§18/§19）：configOptions/modes/模型回退/思考/模式的唯一所有者。 */
  private readonly backendConfig: AcpBackendConfig;
  private turn: ActiveAcpTurn | undefined;
  private sequence = 0;
  private turnCount = 0;
  private sessionPersisted = false;
  // loadSession 历史回放期间丢弃全部事件：transcript 已由 ZCode 持久化，去重平凡成立（§12.5）。
  private replaying = false;
  private closing = false;
  private startupError: Error | undefined;
  private started = false;

  constructor(options: AcpSessionRuntimeOptions) {
    this.options = options;
    // 冷恢复的会话行必然已在 store（resume 由持久化会话触发）；与 facade 旧标志同语义。
    this.sessionPersisted = Boolean(options.resumeState);
    this.backendConfig = new AcpBackendConfig({
      sessionId: options.sessionId,
      traceId: options.traceContext.traceId,
      cwd: options.cwd,
      baseArgs: options.config.args,
      mcpServers: options.mcpServers,
      isBusy: () => this.turn !== undefined,
      setReplaying: (value) => {
        this.replaying = value;
      },
      createConnection: (args) => this.createConnection(args),
      getConnection: () => this.connection,
      getAcpSessionId: () => this.acpSessionId,
      emit: (event) => this.emit(event),
      nextSequence: () => this.nextSequence(),
      // 创建期 session 行尚未落盘时写 entry 会触发 FOREIGN KEY（session_entry.session_id）；
      // entry 持久化统一等 sessionPersisted 后的 admission/终态路径（§12.4）。
      persist: () => (this.sessionPersisted ? this.persistAcpEntry() : Promise.resolve()),
      ...(options.logger ? { logger: options.logger } : {}),
    });
  }

  get busy(): boolean {
    return this.turn !== undefined;
  }

  /** 会话行是否已落盘（draft 判定事实源；shim isSessionPersisted 读它）。 */
  get persisted(): boolean {
    return this.sessionPersisted;
  }

  get currentTurnId(): TurnId | undefined {
    return this.turn?.turnId;
  }

  get currentInputId(): string | undefined {
    return this.turn?.inputId;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const { cwd, sessionId } = this.options;
    const signal = this.options.signal;
    const connections = new Set<AcpConnection>();
    try {
      signal?.throwIfAborted();
      const resumeState = this.options.resumeState;
      this.backendConfig.setInitialReasoningEffort(
        this.options.config.reasoningEffort ?? resumeState?.reasoningEffort,
      );
      let connection = this.createConnection();
      connections.add(connection);
      this.connection = connection;
      try {
        await connection.initialize();
      } catch (error) {
        throw this.startupError ?? (error instanceof Error ? error : new Error(String(error)));
      }
      signal?.throwIfAborted();
      // effort flag 依赖 initialize 后的 agentInfo.name 才能判定：需要时带 flag 重 spawn
      // 一次（会话创建前，无 resume 成本）；未登记 agent 不加 flag（§19）。
      const effortFlag = ACP_REASONING_EFFORT_FLAGS[connection.agentInfo?.name ?? ""];
      const desiredEffort = this.backendConfig.effort;
      if (
        effortFlag &&
        desiredEffort &&
        !(this.options.config.args ?? []).includes(effortFlag.flag)
      ) {
        const flagged = this.createConnection([
          ...(this.options.config.args ?? []),
          effortFlag.flag,
          desiredEffort,
        ]);
        connections.add(flagged);
        this.connection = flagged;
        try {
          await flagged.initialize();
        } catch (error) {
          throw this.startupError ?? (error instanceof Error ? error : new Error(String(error)));
        }
        signal?.throwIfAborted();
        await connection.close();
        connections.delete(connection);
        connection = flagged;
      }
      if (resumeState && connection.agentCapabilities?.loadSession === true) {
        this.replaying = true;
        try {
          const loaded = await connection.loadSession({
            sessionId: resumeState.acpSessionId,
            cwd,
            mcpServers: [...(this.options.mcpServers ?? [])],
          });
          signal?.throwIfAborted();
          this.acpSessionId = resumeState.acpSessionId;
          this.backendConfig.capture(loaded.configOptions, loaded.modes, loaded.models);
          this.effectiveModelId = await this.backendConfig.applySessionModel(
            connection,
            this.acpSessionId,
            "resume",
            this.options.config.modelId ?? resumeState.modelId,
          );
          await this.backendConfig.applyResumeThoughtLevel(resumeState.thoughtLevel);
        } finally {
          this.replaying = false;
        }
      } else {
        // 不支持 loadSession（或全新会话）：newSession 重建外部会话；历史展示仍由 ZCode transcript 承担。
        const session = await connection.newSession({
          cwd,
          mcpServers: [...(this.options.mcpServers ?? [])],
        });
        signal?.throwIfAborted();
        this.acpSessionId = session.sessionId;
        this.backendConfig.capture(session.configOptions, session.modes, session.models);
        this.effectiveModelId = await this.backendConfig.applySessionModel(
          connection,
          this.acpSessionId,
          "create",
          this.options.config.modelId,
        );
        await this.backendConfig.applyCreateThoughtAndMode(
          this.options.config.thoughtLevel,
          this.options.config.mode,
        );
      }
      signal?.throwIfAborted();
      this.idMap.set(sessionId, this.acpSessionId);
      this.emit(
        createSessionEvent(
          SessionEventType.SessionCreated,
          sessionId,
          { mode: "build", contextWindow: 0 },
          { traceId: this.options.traceContext.traceId, sequenceNumber: this.nextSequence() },
        ),
      );
      // configOptions 事实必须在 SessionCreated 之后发射，保住 seq-1 订阅回放边界（§12.4 第 8 条）。
      this.backendConfig.markReady();
      if (this.sessionPersisted) await this.persistAcpEntry();
    } catch (error) {
      await Promise.allSettled([...connections].map((connection) => connection.close()));
      this.connection = undefined;
      this.startupError = error instanceof Error ? error : new Error(String(error));
      throw this.startupError;
    }
  }

  private createConnection(args?: string[]): AcpConnection {
    const { config, cwd } = this.options;
    const resolvedArgs = args ?? config.args;
    return createAcpClient(
      {
        command: config.command,
        ...(resolvedArgs ? { args: resolvedArgs } : {}),
        ...(config.env ? { env: config.env } : {}),
        cwd,
        ...(config.displayName ? { displayName: config.displayName } : {}),
      },
      {
        onEvent: (event) => this.handleBridgeEvent(event),
        onRequestPermission: (request) => this.handlePermissionRequest(request),
        onError: (error) => this.handleConnectionError(error),
      },
    );
  }

  /**
   * 会话中途切换 ACP 模型（docs/acp-agent-backend.md §16）：清单校验 → session/set_model →
   * 成功才更新生效值、落盘并经同一事件 sink 发 AcpModelChanged；失败不改状态、不发事件。
   * 同值 → changed:false，由命令 handler 转 noop ACK（与原生 switchModelConfig 同语义）。
   */
  async switchModel(modelId: string): Promise<{ changed: boolean; previousModelId?: string }> {
    if (!this.connection || !this.acpSessionId) throw new Error("ACP 会话尚未就绪（外部 agent 未连接）");
    const models = this.backendConfig.modelsState;
    if (!models || models.availableModels.length === 0) {
      throw new Error("外部 ACP agent 未暴露模型清单，无法在会话内切换模型。");
    }
    if (!models.availableModels.some((model) => model.modelId === modelId)) {
      throw new Error(`模型「${modelId}」不在外部 ACP agent 的可用模型清单中，请重新选择。`);
    }
    const previousModelId = this.effectiveModelId;
    if (previousModelId === modelId) {
      return { changed: false, ...(previousModelId ? { previousModelId } : {}) };
    }
    await this.backendConfig.setModelOnAgent(this.connection, this.acpSessionId, modelId);
    this.effectiveModelId = modelId;
    await this.persistAcpEntry();
    const backend = this.getAgentBackendState();
    const payload = {
      modelId,
      ...(previousModelId ? { previousModelId } : {}),
      ...(backend.id ? { backendId: backend.id } : {}),
      ...(backend.name ? { backendName: backend.name } : {}),
    };
    this.emit(
      createSessionEvent(SessionEventType.AcpModelChanged, this.options.sessionId, payload, {
        traceId: this.options.traceContext.traceId,
        sequenceNumber: this.nextSequence(),
      }),
    );
    return { changed: true, ...(previousModelId ? { previousModelId } : {}) };
  }

  /** 思考程度切换（§18/§19）：委托配置状态机（thought_level 或 restart+loadSession）。 */
  switchThoughtLevel(value: string): Promise<{ changed: boolean }> {
    return this.backendConfig.switchThoughtLevel(value);
  }

  /** ZCode 模式词表切换（§18）：委托配置状态机映射 agent modes。 */
  setZCodeMode(zcodeMode: string): Promise<{ changed: boolean }> {
    return this.backendConfig.setZCodeMode(zcodeMode);
  }

  /** 会话态投影种子来源（§16/§18）：id/name 取 Host 受控配置（resume 回退 entry），modelId 取生效值。 */
  getAgentBackendState(): {
    id?: string;
    name?: string;
    modelId?: string;
  } & ReturnType<AcpBackendConfig["state"]> {
    const id = this.options.config.id ?? this.options.resumeState?.id;
    const name = this.options.config.displayName ?? this.options.resumeState?.displayName;
    return {
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
      ...(this.effectiveModelId ? { modelId: this.effectiveModelId } : {}),
      ...this.backendConfig.state(),
    };
  }

  subscribeEvents(sink: SessionEventSink): () => void {
    this.sinks.add(sink);
    // Bug 修复：start() 在协议层订阅前已发 SessionCreated（seq 1）；gateway raw-seq
    // reorder 从 seq 1 连续 drain，缺 seq 1 会让后续事件永久滞留 gap buffer（投影不更新）。
    // 订阅时按序回放已缓冲事件；gateway 按 eventId 去重，resume 重订阅不重复投影（§12.4 第 8 条）。
    for (const event of this.events) {
      try {
        void sink.onSessionEvent(event);
      } catch (error) {
        this.options.logger?.warn("ACP session event sink failed", {
          error: error instanceof Error ? error.message : String(error),
          eventType: event.type,
        });
      }
    }
    return () => {
      this.sinks.delete(sink);
    };
  }

  onBusyChanged(listener: (busy: boolean) => void): () => void {
    this.busyListeners.add(listener);
    return () => {
      this.busyListeners.delete(listener);
    };
  }

  getProjection(): SessionProjection {
    return this.reducer.reduce(this.events);
  }

  /** facade 自身事实（如自定义标题）经同一 sink 出口进入投影，不另建通道。 */
  emitExternalEvent(event: SessionEvent): void {
    this.emit(event);
  }

  /** 父会话 subagent 事件与 ACP turn 共用 eventStore 的连续序号。 */
  async appendParentEvent(event: SessionEvent, _traceContext: TraceContext): Promise<void> {
    const sequenced = { ...event, sequenceNumber: this.nextSequence() };
    const stored = this.options.eventStore
      ? await this.options.eventStore.append(sequenced)
      : sequenced;
    this.events.push(stored);
    for (const sink of this.sinks) await sink.onSessionEvent(stored);
  }

  async sendInput(
    text: string,
    options?: { inputId?: string; traceContext?: TraceContext },
  ): Promise<{ turnId: TurnId; completion: Promise<TurnResult> }> {
    if (!this.connection || !this.acpSessionId) {
      throw new Error("ACP 会话尚未就绪（外部 agent 未连接）");
    }
    if (this.turn) {
      // ACP 后端不支持排队/steer：busy 输入显式拒绝，由用户稍后重发（§12.3）。
      throw new Error("ACP 会话正在执行上一轮，暂不支持排队输入，请等待本轮结束或停止后重试。");
    }
    await this.ensureSessionPersisted(text);
    const sessionId = this.options.sessionId;
    const traceId = options?.traceContext?.traceId ?? this.options.traceContext.traceId;
    const turnId = createTurnId();
    const userMessageId = createMessageId();
    const assistantMessageId = createMessageId();
    const now = Date.now();
    const turn: ActiveAcpTurn = {
      turnId,
      anchors: { sessionId, turnId, traceId, userMessageId, assistantMessageId },
      ...(options?.inputId ? { inputId: options.inputId } : {}),
      text: "",
      reasoning: "",
      tools: new Map(),
      blockIndex: 0,
      startedAt: now,
      tokenCount: 0,
      pendingWrites: [],
      resolve: () => {},
    };
    const completion = new Promise<TurnResult>((resolve) => {
      turn.resolve = resolve;
    });
    this.turn = turn;
    this.turnCount += 1;
    this.notifyBusy(true);
    // user/assistant 消息先落盘再发事件：冷恢复 transcript 与活投影同源（§12.4）。
    // anchor.turnId 是冷合并把本轮持久消息判归内存权威 turn 的唯一依据；缺它会让
    // transcript 与 live 各合成一套 turnHeader/userInput（§12.4 第 1 条）。
    await this.options.sessionStore?.saveMessage({
      id: userMessageId,
      sessionID: sessionId,
      role: "user",
      time: { created: now },
      agent: "acp-agent",
      anchor: {
        turnId,
        origin: this.options.parentSessionId ? "synthetic" : "realUser",
        ...(options?.inputId ? { sourceCommandId: options.inputId } : {}),
      },
      metadata: { acpBackend: true },
    });
    await this.options.sessionStore?.savePart({
      id: createPartId(),
      sessionID: sessionId,
      messageID: userMessageId,
      type: "text",
      text,
      blockIndex: 0,
      time: { start: now, end: now },
    });
    await this.options.sessionStore?.saveMessage({
      id: assistantMessageId,
      sessionID: sessionId,
      role: "assistant",
      time: { created: now },
      parentID: userMessageId,
      mode: "build",
      agent: "acp-agent",
      anchor: { turnId },
      path: { cwd: this.options.workspacePath, root: this.options.workspacePath },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      metadata: { acpBackend: true },
    });
    this.emit(
      createSessionEvent(
        SessionEventType.UserMessage,
        sessionId,
        { content: text },
        {
          turnId,
          traceId,
          sequenceNumber: this.nextSequence(),
        },
      ),
    );
    this.emit(
      createSessionEvent(
        SessionEventType.TurnStarted,
        sessionId,
        {
          turnNumber: this.turnCount,
          input: text,
          messageId: userMessageId,
          ...(options?.inputId ? { inputId: options.inputId } : {}),
        },
        { turnId, traceId, sequenceNumber: this.nextSequence() },
      ),
    );
    const acpSessionId = this.acpSessionId;
    void this.connection
      .prompt({ sessionId: acpSessionId, prompt: [{ type: "text", text }] })
      .catch((error: unknown) => {
        // prompt 通道失败（进程崩溃/协议错误）：若 turn 仍未被 turn_end 终结，按 TurnError 收尾。
        this.failActiveTurn(error instanceof Error ? error : new Error(String(error)));
      });
    return { turnId, completion };
  }

  cancel(): void {
    this.options.cancelActiveSubagents?.();
    if (!this.connection) return;
    if (!this.turn || !this.acpSessionId) {
      void this.connection.close();
      return;
    }
    void this.connection.cancel({ sessionId: this.acpSessionId }).catch((error: unknown) => {
      this.options.logger?.warn("ACP cancel notification failed", {
        error: error instanceof Error ? error.message : String(error),
        sessionId: this.options.sessionId,
      });
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.options.cancelActiveSubagents?.();
    this.failActiveTurn(new Error("ACP 会话已关闭"));
    await this.connection?.close();
  }

  private nextSequence(): number {
    this.sequence += 1;
    return this.sequence;
  }

  private emit(event: SessionEvent): void {
    this.events.push(event);
    // Bug 修复：事件必须同步写入 record 的内存账本（§12.4 第 9 条）。否则 hydration
    // 的 sourceEventSeq 恒为 0，rehydrate 后已投影的 live 事件被全量重放，同一轮
    // 出现幽灵 turnHeader/userInput。append 保留 runtime seq（>0），失败只 warn。
    const eventStore = this.options.eventStore;
    if (eventStore) {
      void eventStore.append(event).catch((error: unknown) => {
        this.options.logger?.warn("ACP session event store append failed", {
          error: error instanceof Error ? error.message : String(error),
          eventType: event.type,
          sessionId: this.options.sessionId,
        });
      });
    }
    for (const sink of this.sinks) {
      try {
        void sink.onSessionEvent(event);
      } catch (error) {
        this.options.logger?.warn("ACP session event sink failed", {
          error: error instanceof Error ? error.message : String(error),
          eventType: event.type,
        });
      }
    }
  }

  private notifyBusy(busy: boolean): void {
    for (const listener of this.busyListeners) listener(busy);
  }

  private handleBridgeEvent(event: AcpBridgeEvent): void {
    if (this.replaying || this.closing) return;
    // configOptions/mode 是会话级事实，不依赖 turn 在场（§18）；先于 turn 守卫处理。
    if (event.kind === "config_options") {
      this.backendConfig.handleConfigOptions(event.options);
      return;
    }
    if (event.kind === "mode_update") {
      this.backendConfig.handleModeUpdate(event.modeId);
      return;
    }
    const turn = this.turn;
    // turn 代次防护：终态后迟到的 chunk/update 不得回填到新 turn 或游离投影（§5.1）。
    if (!turn) return;
    if (event.kind === "turn_end") {
      void this.finalizeTurn(event);
      return;
    }
    if (event.kind === "agent_message_chunk") turn.text += event.text;
    if (event.kind === "agent_thought_chunk") turn.reasoning += event.text;
    if (event.kind === "usage") turn.tokenCount = event.used;
    if (event.kind === "tool_call" || event.kind === "tool_call_update") {
      this.trackTool(turn, event);
    }
    for (const sessionEvent of adaptAcpBridgeEvent(event, turn.anchors, () =>
      this.nextSequence(),
    )) {
      this.emit(sessionEvent);
    }
  }

  private trackTool(
    turn: ActiveAcpTurn,
    event: Extract<AcpBridgeEvent, { kind: "tool_call" | "tool_call_update" }>,
  ): void {
    const store = this.options.sessionStore;
    if (!store) return;
    trackAcpToolPart({
      store,
      sessionId: this.options.sessionId,
      turn,
      event,
      ...(this.options.logger ? { logger: this.options.logger } : {}),
    });
  }

  private async finalizeTurn(event: Extract<AcpBridgeEvent, { kind: "turn_end" }>): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    this.turn = undefined;
    await Promise.all(turn.pendingWrites);
    const now = Date.now();
    const store = this.options.sessionStore;
    if (store) {
      await persistAcpTurnFinalize({
        store,
        sessionId: this.options.sessionId,
        turn,
        now,
        usage: event.usage,
        stopReason: event.stopReason,
        workspacePath: this.options.workspacePath,
        ...(this.options.logger ? { logger: this.options.logger } : {}),
      });
    }
    const summary = {
      response: turn.text,
      tokenCount: event.usage?.totalTokens ?? turn.tokenCount,
      toolCallCount: turn.tools.size,
      duration: now - turn.startedAt,
    };
    // 文件变更摘要（§17）：先于 TurnComplete 发射，投影在同一轮终态前写入 header.fileChanges。
    const fileChanges = collectAcpTurnFileChanges(
      turn.tools.values(),
      turn.anchors.assistantMessageId,
    );
    if (fileChanges) {
      this.emit(
        createSessionEvent(SessionEventType.AcpFileChanges, this.options.sessionId, fileChanges, {
          turnId: turn.anchors.turnId,
          traceId: turn.anchors.traceId,
          sequenceNumber: this.nextSequence(),
        }),
      );
    }
    this.emit(adaptAcpTurnEnd(event, turn.anchors, summary, () => this.nextSequence()));
    this.notifyBusy(false);
    turn.resolve({
      response: turn.text,
      turnId: turn.turnId,
      traceId: turn.anchors.traceId,
      events: [...this.events],
      projection: this.getProjection(),
    });
  }

  private failActiveTurn(error: Error): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = undefined;
    this.emit(
      createSessionEvent(
        SessionEventType.TurnError,
        this.options.sessionId,
        {
          error: { type: "acp_connection", message: error.message },
          turnPhase: "acp_prompt",
        },
        {
          turnId: turn.turnId,
          traceId: turn.anchors.traceId,
          sequenceNumber: this.nextSequence(),
        },
      ),
    );
    this.notifyBusy(false);
    turn.resolve({
      response: turn.text,
      turnId: turn.turnId,
      traceId: turn.anchors.traceId,
      events: [...this.events],
      projection: this.getProjection(),
    });
  }

  private handleConnectionError(error: Error): void {
    if (this.closing) return;
    if (!this.connection) {
      this.startupError ??= error;
      return;
    }
    this.options.cancelActiveSubagents?.();
    this.options.logger?.error("ACP agent connection failed", {
      error: error.message,
      sessionId: this.options.sessionId,
    });
    this.failActiveTurn(error);
  }

  private async handlePermissionRequest(
    request: AcpPermissionRequest,
  ): Promise<AcpPermissionOutcome> {
    const broker = this.options.permissionBroker;
    const turn = this.turn;
    const toolCallId = request.toolCallId as ToolCallId;
    const toolName = request.title ?? "acp_tool";
    if (!broker || !turn) return { outcome: "cancelled" };
    const requestId = crypto.randomUUID();
    this.emit(
      createSessionEvent(
        SessionEventType.PermissionRequested,
        this.options.sessionId,
        {
          requestId,
          toolCallId,
          toolName,
          riskLevel: "medium",
          reason: request.title ?? "外部 ACP agent 请求执行工具",
          input: {},
        },
        {
          turnId: turn.turnId,
          traceId: turn.anchors.traceId,
          sequenceNumber: this.nextSequence(),
        },
      ),
    );
    try {
      const result = await broker.requestPermission({
        requestId,
        sessionId: this.options.sessionId,
        turnId: turn.turnId,
        traceId: turn.anchors.traceId,
        toolCallId,
        toolName,
        input: {},
        mode: "build",
        ruleId: `acp:${request.toolCallId}`,
        reason: request.title ?? "外部 ACP agent 请求执行工具",
        riskLevel: "medium",
        requestedAt: new Date(),
      });
      this.emit(
        createSessionEvent(
          SessionEventType.PermissionResolved,
          this.options.sessionId,
          {
            requestId,
            toolCallId,
            decision: result.decision,
            ...(result.reason ? { reason: result.reason } : {}),
          },
          {
            turnId: turn.turnId,
            traceId: turn.anchors.traceId,
            sequenceNumber: this.nextSequence(),
          },
        ),
      );
      const allowed = result.decision === "allow" || result.decision === "modify";
      const preferred = allowed
        ? (["allow_once", "allow_always"] as const)
        : (["reject_once", "reject_always"] as const);
      for (const kind of preferred) {
        const option = request.options.find((candidate) => candidate.kind === kind);
        if (option) return { outcome: "selected", optionId: option.optionId };
      }
      return { outcome: "cancelled" };
    } catch (error) {
      this.options.logger?.warn("ACP permission broker roundtrip failed", {
        error: error instanceof Error ? error.message : String(error),
        toolCallId: request.toolCallId,
      });
      return { outcome: "cancelled" };
    }
  }

  /** 首发持久化边界（幂等）：sendInput 与 shim 的外部活动/admission 路径共用。 */
  async ensureSessionPersisted(input: string): Promise<void> {
    const store = this.options.sessionStore;
    if (!store || this.sessionPersisted) return;
    const existing = await store.getSession(this.options.sessionId);
    if (!existing) {
      const title = titleFromInput(input);
      await store.createSession({
        id: this.options.sessionId,
        projectID: createProjectId(slugify(this.options.workspacePath).slice(0, 80) || "default"),
        // workspaceIdentity 是上游不透明隔离键，只做类型品牌化，不能用会改写字符串的生成器
        // （同 core persistSession；否则冷恢复按 workspaceID 查 registry 会漂移）。
        ...(this.options.workspaceIdentity
          ? { workspaceID: this.options.workspaceIdentity as WorkspaceId }
          : {}),
        ...(this.options.parentSessionId ? { parentID: this.options.parentSessionId } : {}),
        ...(this.options.parentSessionId ? { taskType: "subagent_child" as const } : {}),
        traceID: this.options.traceContext.traceId,
        slug: slugify(this.options.sessionId),
        directory: this.options.workspacePath,
        path: this.options.workspacePath,
        title,
        titleSource: "first_input",
        version: this.options.version,
        permission: { mode: "build" },
        time: { created: Date.now(), updated: Date.now() },
      });
      // 与 core persistSession 同一收敛路径：首条标题事件让三端任务索引同步器更新侧栏。
      this.emit(
        createSessionEvent(
          SessionEventType.SessionTitleUpdated,
          this.options.sessionId,
          { previousTitle: "", source: "first_input", title },
          {
            traceId: this.options.traceContext.traceId,
            sequenceNumber: this.nextSequence(),
          },
        ),
      );
    }
    this.sessionPersisted = true;
    await this.persistAcpEntry();
  }

  private async persistAcpEntry(): Promise<void> {
    const store = this.options.sessionStore;
    if (!store?.saveSessionEntry || !this.acpSessionId) return;
    const state: AcpPersistedSessionState = {
      acpSessionId: this.acpSessionId,
      command: this.options.config.command,
      ...(this.options.config.args ? { args: this.options.config.args } : {}),
      ...(this.options.config.env ? { env: this.options.config.env } : {}),
      ...(this.options.config.displayName ? { displayName: this.options.config.displayName } : {}),
      ...(this.effectiveModelId ? { modelId: this.effectiveModelId } : {}),
      ...(this.options.config.id ? { id: this.options.config.id } : {}),
      ...(this.backendConfig.effort ? { reasoningEffort: this.backendConfig.effort } : {}),
      ...(this.backendConfig.state().thoughtLevel
        ? { thoughtLevel: this.backendConfig.state().thoughtLevel }
        : {}),
    };
    await store.saveSessionEntry({
      id: `${this.options.sessionId}:acp`,
      sessionID: this.options.sessionId,
      type: SESSION_ENTRY_ACP_SESSION,
      time: { created: Date.now(), updated: Date.now() },
      data: state,
    });
  }
}
