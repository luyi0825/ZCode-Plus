// acp-agent-bridge 公共契约（纯类型，无 IO）。
//
// 边界（docs/acp-agent-backend.md §5.0）：本模块只把 ACP 协议归一化成 ACP 保真的
// AcpBridgeEvent / AcpPermissionRequest，不构造 ZCode SessionEvent；后者由 #5 的
// bootstrap facade 紧邻 ProductProjection 适配。核心因此不依赖 ZCode core contracts。
import type {
  AgentCapabilities,
  CancelNotification,
  Implementation,
  InitializeResponse,
  LoadSessionRequest,
  LoadSessionResponse,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  SetSessionModeRequest,
  SetSessionModeResponse,
  SetSessionModelRequest,
  SetSessionModelResponse,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  SessionConfigOption,
} from "@agentclientprotocol/sdk";
import type { AcpClientFsPorts, AcpClientTerminalPorts } from "./client-ports.js";

export type { AcpClientFsPorts, AcpClientTerminalPorts } from "./client-ports.js";

/** 外部 ACP agent 启动参数。command 必须由 Host 受控注册表提供（renderer 只选 id）。 */
export interface AcpAgentConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** 会话 cwd（绝对路径）；同时作为外部 agent 进程的 cwd。 */
  cwd: string;
  displayName?: string;
}

export type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed";
export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";
export type AcpStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";
export type AcpPlanEntryStatus = "pending" | "in_progress" | "completed";
export type AcpPlanEntryPriority = "high" | "medium" | "low";
export type AcpPermissionOptionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always";

export interface AcpToolLocation {
  path: string;
  line?: number;
}

export interface AcpPlanEntry {
  content: string;
  status: AcpPlanEntryStatus;
  priority: AcpPlanEntryPriority;
}

export interface AcpAvailableCommand {
  name: string;
  description: string;
  inputHint?: string;
}

/** ACP configOption 归一化形状（§18）：剥 _meta、select 组摊平。 */
export interface AcpConfigOption {
  id: string;
  name: string;
  type: "select" | "boolean";
  category?: string;
  currentValue?: string | boolean;
  options?: { value: string; name: string; description?: string }[];
}

export type { SessionConfigOption };

export interface AcpUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

export interface AcpCost {
  amount: number;
  currency: string;
}

/**
 * 归一化事件（ACP 保真，剥离 _meta，content block 摊平成 text）。
 * 翻译器纯函数产出；facade（#5）据此构造 ZCode SessionEvent。
 */
export type AcpBridgeEvent =
  | { kind: "user_message_chunk"; text: string; messageId?: string }
  | { kind: "agent_message_chunk"; text: string; messageId?: string }
  | { kind: "agent_thought_chunk"; text: string; messageId?: string }
  | {
      kind: "tool_call";
      toolCallId: string;
      title: string;
      status: AcpToolStatus;
      toolKind?: AcpToolKind;
      input?: unknown;
      output?: unknown;
      /** content 集合里可摊平的文本（diff/terminal 等非文本内容不在此）。 */
      text?: string;
      locations?: AcpToolLocation[];
    }
  | {
      kind: "tool_call_update";
      toolCallId: string;
      status?: AcpToolStatus;
      title?: string;
      toolKind?: AcpToolKind;
      input?: unknown;
      output?: unknown;
      /** content 集合里可摊平的文本（diff/terminal 等非文本内容不在此）。 */
      text?: string;
      locations?: AcpToolLocation[];
    }
  | { kind: "plan"; entries: AcpPlanEntry[] }
  | { kind: "available_commands"; commands: AcpAvailableCommand[] }
  | { kind: "mode_update"; modeId: string }
  | { kind: "config_options"; options: AcpConfigOption[] }
  | { kind: "session_info"; title?: string | null; updatedAt?: string | null }
  | { kind: "usage"; size: number; used: number; cost?: AcpCost }
  | { kind: "turn_end"; stopReason: AcpStopReason; usage?: AcpUsage };

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: AcpPermissionOptionKind;
}

/** 归一化权限请求（facade 据此走 ZCode interaction-broker）。 */
export interface AcpPermissionRequest {
  acpSessionId: string;
  toolCallId: string;
  title?: string;
  options: AcpPermissionOption[];
}

/** 用户裁决结果；translator 把它映射回 ACP RequestPermissionResponse。 */
export type AcpPermissionOutcome =
  | { outcome: "cancelled" }
  | { outcome: "selected"; optionId: string };

/**
 * 宿主注入的处理端口。onEvent/onRequestPermission 必填；fs/terminal 为可选透传端口
 * （独立能力面见 client-ports.ts），具体本地 adapter 由 facade（#5）注入——
 * 提供哪些端口就向 agent advertise 哪些能力。
 */
export interface AcpBridgeHandlers extends AcpClientFsPorts, AcpClientTerminalPorts {
  onEvent(event: AcpBridgeEvent): void;
  onRequestPermission(request: AcpPermissionRequest): Promise<AcpPermissionOutcome>;
  /** 连接/进程不可恢复错误（spawn 失败、stdio 断开、agent 崩溃）。 */
  onError?(error: Error): void;
}

/** 驱动外部 agent 的会话级句柄（ClientSideConnection 的 Agent 子集 + 生命周期）。 */
export interface AcpConnection {
  /** initialize 协商后才有值；之前为 undefined。 */
  readonly agentCapabilities: AgentCapabilities | undefined;
  readonly agentInfo: Implementation | undefined;
  initialize(): Promise<InitializeResponse>;
  newSession(params: NewSessionRequest): Promise<NewSessionResponse>;
  loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse>;
  prompt(params: PromptRequest): Promise<PromptResponse>;
  cancel(params: CancelNotification): Promise<void>;
  setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse>;
  /** 创建期模型设置（docs/acp-agent-backend.md §15）：ACP session/set_model（experimental）。 */
  setSessionModel(params: SetSessionModelRequest): Promise<SetSessionModelResponse>;
  /** configOption 切换（§18）：thought_level / model 回退 / mode 回退共用。 */
  setSessionConfigOption(
    params: SetSessionConfigOptionRequest,
  ): Promise<SetSessionConfigOptionResponse>;
  /** 幂等关闭：结束流/连接；spawn 形态同时终止外部 agent 进程。 */
  close(): Promise<void>;
}