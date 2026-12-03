// ACP 后端配置状态机（docs/acp-agent-backend.md §18/§19）：configOptions/modes/模型回退/
// 思考程度/模式映射的唯一所有者。runtime 持有连接与 turn 生命周期，这里只持有配置事实
// 与切换协议往返；经 ports 复用 runtime 的连接工厂/事件 sink/持久化，不另建投影通道。
import type { McpServer } from "@agentclientprotocol/sdk";
import {
  createSessionEvent,
  SessionEventType,
  type AcpBackendConfigChangedPayload,
  type SessionEvent,
  type SessionId,
  type TraceId,
} from "@zcode/contracts";
import {
  normalizeAcpConfigOptions,
  type AcpConfigOption,
  type AcpConnection,
} from "@zcode/adapters/acp";
import { ACP_REASONING_EFFORT_FLAGS, resolveAcpAgentMode } from "@zcode/shared";

export interface AcpBackendConfigPorts {
  sessionId: SessionId;
  traceId: TraceId;
  cwd: string;
  baseArgs: readonly string[] | undefined;
  mcpServers?: readonly McpServer[];
  isBusy(): boolean;
  setReplaying(value: boolean): void;
  createConnection(args?: string[]): AcpConnection;
  getConnection(): AcpConnection | undefined;
  getAcpSessionId(): string | undefined;
  emit(event: SessionEvent): void;
  nextSequence(): number;
  persist(): Promise<void>;
  logger?: { warn(message: string, context?: Record<string, unknown>): void };
}

export interface AcpBackendConfigState {
  configOptions?: AcpConfigOption[];
  availableModes?: { id: string; name: string }[];
  modeId?: string;
  reasoningEffort?: string;
  thoughtLevel?: string;
  effortLevels?: string[];
}

type SessionModels = { availableModels: { modelId: string }[]; currentModelId: string };
type SessionModes = { availableModes?: { id: string; name?: string }[]; currentModeId?: string };

export class AcpBackendConfig {
  private configOptionsState: AcpConfigOption[] = [];
  private modesState: { id: string; name: string }[] = [];
  private currentModeId: string | undefined;
  private reasoningEffort: string | undefined;
  private models: SessionModels | null | undefined;
  private modelSource: "models" | "configOption" = "models";
  /** SessionCreated 已发射后才允许 config 事件（seq-1 回放边界，§12.4 第 8 条）。 */
  private configEventReady = false;

  constructor(private readonly ports: AcpBackendConfigPorts) {}

  get modelsState(): SessionModels | null | undefined {
    return this.models;
  }

  get effort(): string | undefined {
    return this.reasoningEffort;
  }

  setInitialReasoningEffort(value: string | undefined): void {
    this.reasoningEffort = value;
  }

  markReady(): void {
    this.configEventReady = true;
    this.emitBackendConfigEvent();
  }

  /** newSession/loadSession 响应捕获（回放守卫期间 bridge 事件会被丢弃，响应捕获不受影响）。 */
  capture(
    options: Parameters<typeof normalizeAcpConfigOptions>[0],
    modes: SessionModes | null | undefined,
    models: SessionModels | null | undefined,
  ): void {
    this.configOptionsState = normalizeAcpConfigOptions(options);
    this.syncDerivedFromConfigOptions(modes);
    if (models && models.availableModels.length > 0) {
      this.models = models;
      this.modelSource = "models";
    } else {
      this.applyModelFallbackFromConfigOptions();
    }
  }

  handleConfigOptions(options: AcpConfigOption[]): void {
    this.configOptionsState = options;
    this.syncDerivedFromConfigOptions();
    this.emitBackendConfigEvent();
  }

  handleModeUpdate(modeId: string): void {
    this.currentModeId = modeId;
    this.emitBackendConfigEvent();
  }

  state(): AcpBackendConfigState {
    const thought = this.configOptionsState.find((option) => option.category === "thought_level");
    const effortLevels = this.effortFlag()?.levels;
    return {
      ...(this.configOptionsState.length > 0 ? { configOptions: this.configOptionsState } : {}),
      ...(this.modesState.length > 0 ? { availableModes: this.modesState } : {}),
      ...(this.currentModeId ? { modeId: this.currentModeId } : {}),
      ...(this.reasoningEffort ? { reasoningEffort: this.reasoningEffort } : {}),
      ...(typeof thought?.currentValue === "string" ? { thoughtLevel: thought.currentValue } : {}),
      ...(effortLevels ? { effortLevels: [...effortLevels] } : {}),
    };
  }

  /**
   * 创建期模型设置（§15.4）：desired 缺席 = agent 默认；create 不可用 → 可读拒绝；
   * resume 不可用 → warn + 默认。返回生效模型 id 供 runtime 持久化。
   */
  async applySessionModel(
    connection: AcpConnection,
    acpSessionId: string,
    phase: "create" | "resume",
    desired: string | undefined,
  ): Promise<string | undefined> {
    const models = this.models;
    if (!desired) return models?.currentModelId;
    const unavailable = !models || models.availableModels.length === 0;
    const unknown = !unavailable && !models.availableModels.some((m) => m.modelId === desired);
    if (unavailable || unknown) {
      const detail = unavailable
        ? "外部 ACP agent 未暴露模型清单"
        : `模型「${desired}」不在外部 ACP agent 的可用模型清单中`;
      if (phase === "create") {
        throw new Error(`${detail}，无法指定该模型，请改用默认模型或重新选择。`);
      }
      this.ports.logger?.warn("ACP resume model unavailable, keeping agent default", {
        modelId: desired,
        detail,
        sessionId: this.ports.sessionId,
      });
      return models?.currentModelId;
    }
    if (desired !== models.currentModelId) {
      try {
        await this.setModelOnAgent(connection, acpSessionId, desired);
      } catch (error) {
        if (phase === "create") throw error;
        this.ports.logger?.warn("ACP resume setSessionModel failed, keeping agent default", {
          modelId: desired,
          error: error instanceof Error ? error.message : String(error),
          sessionId: this.ports.sessionId,
        });
        return models.currentModelId;
      }
    }
    return desired;
  }

  /** 模型设置按清单来源选协议通道（§18.1）：models → set_model；configOption → set_config_option。 */
  async setModelOnAgent(
    connection: AcpConnection,
    acpSessionId: string,
    modelId: string,
  ): Promise<void> {
    if (this.modelSource === "configOption") {
      const response = await connection.setSessionConfigOption({
        sessionId: acpSessionId,
        configId: "model",
        value: modelId,
      });
      this.absorbConfigOptionResponse(response);
      return;
    }
    await connection.setSessionModel({ sessionId: acpSessionId, modelId });
  }

  async applyResumeThoughtLevel(desired: string | undefined): Promise<void> {
    const connection = this.ports.getConnection();
    const acpSessionId = this.ports.getAcpSessionId();
    if (!desired || !connection || !acpSessionId) return;
    const option = this.configOptionsState.find(
      (item) => item.category === "thought_level" && item.type === "select",
    );
    if (!option || option.currentValue === desired) return;
    try {
      const response = await connection.setSessionConfigOption({
        sessionId: acpSessionId,
        configId: option.id,
        value: desired,
      });
      this.absorbConfigOptionResponse(response);
    } catch (error) {
      this.ports.logger?.warn("ACP resume thought level restore failed", {
        thoughtLevel: desired,
        error: error instanceof Error ? error.message : String(error),
        sessionId: this.ports.sessionId,
      });
    }
  }

  async applyCreateThoughtAndMode(thoughtLevel?: string, mode?: string): Promise<void> {
    if (thoughtLevel) await this.switchThoughtLevel(thoughtLevel);
    if (mode) await this.setZCodeMode(mode);
  }

  /**
   * 思考程度切换（§18/§19）：thought_level configOption 在场 → set_config_option 即时生效；
   * 否则委托登记 agent 的 restart+loadSession 路径。同值 → changed:false（handler 转 noop）。
   */
  async switchThoughtLevel(value: string): Promise<{ changed: boolean }> {
    const connection = this.ports.getConnection();
    const acpSessionId = this.ports.getAcpSessionId();
    if (!connection || !acpSessionId) {
      throw new Error("ACP 会话尚未就绪（外部 agent 未连接）");
    }
    const option = this.configOptionsState.find(
      (item) => item.category === "thought_level" && item.type === "select",
    );
    if (!option) return this.switchReasoningEffort(value);
    if (!option.options?.some((entry) => entry.value === value)) {
      throw new Error(`思考程度「${value}」不在外部 ACP agent 的可选清单中，请重新选择。`);
    }
    if (option.currentValue === value) return { changed: false };
    const response = await connection.setSessionConfigOption({
      sessionId: acpSessionId,
      configId: option.id,
      value,
    });
    // 响应自带权威 configOptions（Kimi 不推 config_option_update，且选项集会随值收缩）。
    this.absorbConfigOptionResponse(response);
    await this.ports.persist();
    this.emitBackendConfigEvent();
    return { changed: true };
  }

  /**
   * Qoder 等不暴露 thought_level 的登记 agent：以新 effort 重 spawn + loadSession 续跑（§19）。
   * 仅 idle 允许；新连接就绪后才 close 旧连接，失败保留旧连接与旧值。
   */
  async switchReasoningEffort(level: string): Promise<{ changed: boolean }> {
    const connection = this.ports.getConnection();
    const acpSessionId = this.ports.getAcpSessionId();
    if (!connection || !acpSessionId) {
      throw new Error("ACP 会话尚未就绪（外部 agent 未连接）");
    }
    const flag = this.effortFlag();
    if (!flag) {
      throw new Error("该 ACP agent 不支持思考程度切换（未暴露 thought_level 也无启动 effort flag）。");
    }
    if (!flag.levels.includes(level)) {
      throw new Error(`思考程度「${level}」不在合法取值中：${flag.levels.join("/")}。`);
    }
    if (this.ports.isBusy()) {
      throw new Error("轮次运行中，不能切换思考程度；请等待本轮结束后重试。");
    }
    if (this.reasoningEffort === level) return { changed: false };
    if (connection.agentCapabilities?.loadSession !== true) {
      throw new Error("该 ACP agent 不支持 loadSession，无法在保留会话的前提下切换思考程度。");
    }
    const next = this.ports.createConnection([...(this.ports.baseArgs ?? []), flag.flag, level]);
    try {
      await next.initialize();
      this.ports.setReplaying(true);
      let loaded;
      try {
        loaded = await next.loadSession({
          sessionId: acpSessionId,
          cwd: this.ports.cwd,
          mcpServers: [...(this.ports.mcpServers ?? [])],
        });
      } finally {
        this.ports.setReplaying(false);
      }
      this.capture(loaded.configOptions, loaded.modes, loaded.models);
      this.reasoningEffort = level;
      await connection.close();
      await this.ports.persist();
      this.emitBackendConfigEvent();
      return { changed: true };
    } catch (error) {
      await next.close().catch(() => undefined);
      throw error;
    }
  }

  /** ZCode 模式词表 → agent modes 映射后 set_mode（§18）；缺失映射可读拒绝。 */
  async setZCodeMode(zcodeMode: string): Promise<{ changed: boolean }> {
    const connection = this.ports.getConnection();
    const acpSessionId = this.ports.getAcpSessionId();
    if (!connection || !acpSessionId) {
      throw new Error("ACP 会话尚未就绪（外部 agent 未连接）");
    }
    const target = resolveAcpAgentMode(zcodeMode, this.modesState);
    if (!target) throw new Error(`该 ACP agent 不支持模式「${zcodeMode}」，请选择其他档位。`);
    if (this.currentModeId === target) return { changed: false };
    if (this.modesState.length > 0) {
      await connection.setSessionMode({ sessionId: acpSessionId, modeId: target });
    } else {
      const modeOption = this.configOptionsState.find(
        (item) => item.category === "mode" && item.type === "select",
      );
      if (!modeOption) throw new Error("该 ACP agent 未暴露模式切换能力。");
      const response = await connection.setSessionConfigOption({
        sessionId: acpSessionId,
        configId: modeOption.id,
        value: target,
      });
      this.absorbConfigOptionResponse(response);
    }
    this.currentModeId = target;
    await this.ports.persist();
    this.emitBackendConfigEvent();
    return { changed: true };
  }

  /** set_config_option 响应是权威 configOptions（部分 agent 不推 update）：整体吸收。 */
  private absorbConfigOptionResponse(
    response: { configOptions?: Parameters<typeof normalizeAcpConfigOptions>[0] } | undefined,
  ): void {
    if (!response?.configOptions) return;
    this.configOptionsState = normalizeAcpConfigOptions(response.configOptions);
    this.syncDerivedFromConfigOptions();
  }

  private effortFlag(): { flag: string; levels: readonly string[] } | undefined {
    return ACP_REASONING_EFFORT_FLAGS[this.ports.getConnection()?.agentInfo?.name ?? ""];
  }

  private syncDerivedFromConfigOptions(modes?: SessionModes | null): void {
    const modeOption = this.configOptionsState.find(
      (option) => option.category === "mode" && option.type === "select",
    );
    this.modesState =
      modes?.availableModes?.map((mode) => ({ id: mode.id, name: mode.name ?? mode.id })) ??
      modeOption?.options?.map((option) => ({ id: option.value, name: option.name })) ??
      [];
    this.currentModeId =
      modes?.currentModeId ??
      (typeof modeOption?.currentValue === "string" ? modeOption.currentValue : undefined);
    if (this.modelSource === "configOption") this.applyModelFallbackFromConfigOptions();
  }

  /** Kimi 等 agent 的模型清单只在 configOptions(model)：回退构造 modelsState（§18.1）。 */
  private applyModelFallbackFromConfigOptions(): void {
    const modelOption = this.configOptionsState.find(
      (option) => option.category === "model" && option.type === "select",
    );
    if (!modelOption?.options?.length) {
      this.models = null;
      this.modelSource = "models";
      return;
    }
    this.models = {
      availableModels: modelOption.options.map((option) => ({ modelId: option.value })),
      currentModelId:
        typeof modelOption.currentValue === "string"
          ? modelOption.currentValue
          : modelOption.options[0]!.value,
    };
    this.modelSource = "configOption";
  }

  private emitBackendConfigEvent(): void {
    if (!this.configEventReady) return;
    const payload: AcpBackendConfigChangedPayload = this.state();
    this.ports.emit(
      createSessionEvent(
        SessionEventType.AcpBackendConfigChanged,
        this.ports.sessionId,
        payload,
        { traceId: this.ports.traceId, sequenceNumber: this.ports.nextSequence() },
      ),
    );
  }
}