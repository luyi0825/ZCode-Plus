// AgentRuntime 形态 shim（docs/acp-agent-backend.md §12.3）。
// AgentRuntime 是含私有字段的 concrete class，ACP 会话无法结构化替代；这里只实现
// 协议层实际调用的方法（源码枚举），并在唯一边界做一次类型断言。命令路径不支持的
// 方法显式抛 AcpUnsupportedCommandError；queue lease 返回 busy 走既有可读拒绝。
import type {
  ActiveTurnInfo,
  AgentRuntime,
  StopActiveForegroundExecutionResult,
} from "@zcode/core";
import type {
  ExecutionShellSelection,
  ModelSelection,
  SessionEventSink,
  SessionProjection,
  TraceContext,
} from "@zcode/contracts";
import { AcpUnsupportedCommandError } from "./contract.js";
import type { AcpSessionRuntime } from "./session-runtime.js";

export interface AcpRuntimeShimHooks {
  setCustomSessionTitle(input: { title: string; traceContext?: TraceContext }): Promise<void>;
  isSessionPersisted(): boolean;
}

export function createAcpRuntimeShim(
  runtime: AcpSessionRuntime,
  hooks: AcpRuntimeShimHooks,
): AgentRuntime {
  const reject = (command: string) => (): never => {
    throw new AcpUnsupportedCommandError(command);
  };
  const shim = {
    subscribeEvents(sink: SessionEventSink): () => void {
      return runtime.subscribeEvents(sink);
    },
    async getProjection(): Promise<SessionProjection> {
      return runtime.getProjection();
    },
    getActiveTurnInfo(): ActiveTurnInfo | undefined {
      const turnId = runtime.currentTurnId;
      if (!turnId) return undefined;
      return {
        // ActiveTurnKind 词表是 regular/compact/rewind（core runtime/types.ts）；
        // ACP turn 属常规 foreground 执行，对应 regular。
        kind: "regular",
        ...(runtime.currentInputId ? { inputId: runtime.currentInputId } : {}),
        queueLength: 0,
        steerable: false,
        turnId,
      };
    },
    // ACP agent 自管模型：无会话选择 → admission 自然放行（§12.2），不注册占位 target。
    getSessionModelSelection(): ModelSelection | undefined {
      return undefined;
    },
    getSessionShellSelection(): ExecutionShellSelection | undefined {
      return undefined;
    },
    getPlanEnabled(): boolean {
      return false;
    },
    getActiveForegroundExecutionId(): string | undefined {
      return runtime.currentTurnId;
    },
    hasResidencyBlockingWork(): boolean {
      return runtime.busy;
    },
    onResidencyWorkChanged(listener: () => void): () => void {
      return runtime.onBusyChanged(() => listener());
    },
    beginShutdown(): void {
      runtime.cancel();
    },
    stopActiveForegroundExecution(): StopActiveForegroundExecutionResult {
      const turnId = runtime.currentTurnId;
      if (!turnId) return { kind: "idle" };
      runtime.cancel();
      return { kind: "stopped", foregroundExecutionId: turnId };
    },
    setCustomSessionTitle(input: { title: string; traceContext?: TraceContext }): Promise<void> {
      return hooks.setCustomSessionTitle(input);
    },
    isSessionPersisted(): boolean {
      return hooks.isSessionPersisted();
    },
    // Bug 修复：原 no-op 假设「只有 steer/外部活动路径到这里」不成立——v4 首发 admission
    // （v4-bridge admitInputCommand）对 deferred draft 先经本方法落 session 行，再写
    // session_input 账本（外键 → session(id)）；no-op 导致首发 FOREIGN KEY constraint failed。
    // 委托 runtime 真实首发持久化边界（session 行 + 标题事件 + ACP entry，幂等）。
    async ensureSessionPersistedForExternalActivity(input: string): Promise<void> {
      await runtime.ensureSessionPersisted(input);
    },
    async recordUserInputAutoResolutionUpdate(): Promise<void> {},
    // queue 提升租约：busy 让既有 handler 走 V4QueuePromotionLeaseUnavailableError 可读拒绝。
    acquireForegroundPromotionLease(): { kind: "busy" } {
      return { kind: "busy" };
    },
    releaseForegroundPromotionLease(): void {},
    lastPermissionGrantId: undefined,
    recordPendingWorktreeCreation: reject("worktreeCreation"),
    grantPermissionMode: reject("grantPermissionMode"),
    getContextComposition: reject("getContextComposition"),
    emitModelSelected: reject("setModel"),
    setExecutionState: reject("setMode"),
    applyWorkspaceFileRewind: reject("fileRewind"),
    previewWorkspaceFileRewind: reject("fileRewind"),
    rewindConversationToMessage: reject("editUserQuery"),
    forkStableConversationAtMessage: reject("forkAssistant"),
    forkConversationBeforeMessage: reject("forkAssistant"),
    createSelectionSideConversation: reject("selectionSideChat"),
    stopBackgroundTask: reject("stopBackgroundTask"),
    controlOffPeakExecution(): { accepted: false } {
      return { accepted: false };
    },
  };
  // 唯一断言边界：shim 只覆盖协议层枚举到的调用面；未覆盖方法被调用时会在运行时
  // 暴露为 undefined（而非静默成功），配合 e2e §9.6 拒绝场景兜底。
  return shim as unknown as AgentRuntime;
}
