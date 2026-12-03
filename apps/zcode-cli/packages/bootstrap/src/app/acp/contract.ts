/**
 * acp-session-facade 公开契约（docs/acp-agent-backend.md §12）。
 * 把 acp-agent-bridge 的 AcpBridgeEvent 适配成 ZCode SessionEvent，并以 ZCodeApp
 * 形态接入既有协议装配。不支持的命令显式拒绝（AcpUnsupportedCommandError），不静默 no-op。
 */
import type { SessionEvent } from "@zcode/contracts";

/** Host 受控注册表提供的 ACP 启动配置；renderer 只选 id，command 不由 UI 自由填写。 */
export interface AcpAgentBackendConfig {
  kind: "acp";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  displayName?: string;
  /** 创建期选定的 ACP 模型（docs/acp-agent-backend.md §15）；缺席 = agent 默认模型。 */
  modelId?: string;
  /** Host 注册表 id（§16）：投影到 snapshot 供会话态模型探测定位后端；旧 Host 可缺席。 */
  id?: string;
  /** 创建期思考程度（§18/§19）：thoughtLevel 走 configOption；reasoningEffort 走启动 flag。 */
  thoughtLevel?: string;
  reasoningEffort?: string;
  /** 创建期模式（§18）：ZCode 词表 id，newSession 后映射 set_mode。 */
  mode?: string;
}

/** 随会话持久化的外部会话映射（SESSION_ENTRY_ACP_SESSION），供冷恢复重建。 */
export interface AcpPersistedSessionState {
  acpSessionId: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  displayName?: string;
  /** 生效模型（§15.4）；resume 时与 currentModelId 不同则重设，不可用则 warn + 默认。 */
  modelId?: string;
  /** Host 注册表 id（§16）：resume 后投影仍能定位后端。 */
  id?: string;
  /** 思考程度持久事实（§19）：resume 重建启动 flag / 重设 thought_level。 */
  reasoningEffort?: string;
  thoughtLevel?: string;
}

/** ACP 会话不支持的 ZCode 命令（fork/rewind/compact/goal/queue/模型切换等）。 */
export class AcpUnsupportedCommandError extends Error {
  constructor(command: string) {
    super(
      `ACP 会话后端不支持命令「${command}」：外部 agent 自管模型与执行，该能力仅原生会话可用。`,
    );
    this.name = "AcpUnsupportedCommandError";
  }
}

/** facade 向协议层发射事实的出口；投影/发布由既有 onSessionEvent → v4Gateway 单一路径完成。 */
export interface AcpFacadeEventSink {
  onEvent(event: SessionEvent): void;
  onBusyChanged?(busy: boolean): void;
}

export interface AcpParentSubagentPort {
  list(): Promise<Array<{ name: string; description: string }>>;
  run(input: {
    requestId: string;
    agentType: string;
    prompt: string;
    signal: AbortSignal;
  }): Promise<string>;
  cancelActive(): void;
  close(): Promise<void>;
}
