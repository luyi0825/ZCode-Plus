import type { AgentRuntime, TurnResult } from "@zcode/core";
import {
  createChildTraceContext,
  createTurnId,
  SessionEventType,
  type AcpChildExecutor,
  type ModelUsageSummary,
  type PermissionBrokerPort,
  type SessionEvent,
  type SessionId,
  type SessionProjection,
  type TraceContext,
} from "@zcode/contracts";
import type { PersonaSpec } from "@zcode/dynamic-workflow";

export interface AcpWorkflowActorRuntimeOptions {
  executor: AcpChildExecutor;
  sessionId: SessionId;
  parentSessionId: SessionId;
  persona: PersonaSpec;
  workingDirectory: string;
  workspaceRoot: string;
  workspaceIdentity?: string;
  traceContext: TraceContext;
  permissionBroker?: PermissionBrokerPort;
}

/**
 * 把 ACP child executor 收窄成 workflow driver 使用的最小 runtime 形状。
 * ACP session 由 executor 每次 turn 恢复，因此这里不持有第二份会话状态。
 */
export function createAcpWorkflowActorRuntime(
  options: AcpWorkflowActorRuntimeOptions,
): AgentRuntime {
  const listeners = new Set<(event: SessionEvent) => void>();
  const controllers = new Set<AbortController>();
  let closed = false;
  let executionSeq = 0;

  const runtime = {
    async executeTurn(
      input: string,
      _attachments?: unknown,
      turnOptions?: { abortSignal?: AbortSignal; epilogueStart?: number },
    ): Promise<TurnResult> {
      if (closed) throw new Error("ACP workflow actor is closed");
      const acp = options.persona.acp;
      if (acp === undefined) throw new Error("ACP workflow actor has no backend");
      const controller = new AbortController();
      controllers.add(controller);
      const signal = turnOptions?.abortSignal
        ? AbortSignal.any([turnOptions.abortSignal, controller.signal])
        : controller.signal;
      const executionId = `dwf-acp-${++executionSeq}`;
      const events: SessionEvent[] = [];
      try {
        const result = await options.executor.run({
          agentId: options.sessionId,
          executionId,
          agentType: options.persona.name ?? "workflow",
          backendId: acp.backendId,
          ...(acp.modelId === undefined ? {} : { modelId: acp.modelId }),
          ...(acp.thoughtLevel === undefined ? {} : { thoughtLevel: acp.thoughtLevel }),
          ...(acp.reasoningEffort === undefined ? {} : { reasoningEffort: acp.reasoningEffort }),
          sessionId: options.sessionId,
          parentSessionId: options.parentSessionId,
          ...(options.persona.system === undefined ? {} : { systemPrompt: options.persona.system }),
          prompt: input,
          workingDirectory: options.workingDirectory,
          workspaceRoot: options.workspaceRoot,
          ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
          traceContext: createChildTraceContext(options.traceContext, {
            sessionId: options.parentSessionId,
            attributes: { workflowActorExecution: executionId },
          }),
          signal,
          ...(options.permissionBroker ? { permissionBroker: options.permissionBroker } : {}),
          resumeFromStore: true,
          onEvent: (event) => {
            events.push(event);
            for (const listener of listeners) listener(event);
          },
        });
        const terminal = events.findLast(
          (event) =>
            event.type === SessionEventType.TurnComplete ||
            event.type === SessionEventType.TurnError,
        );
        const totalTokens = result.totalTokens ?? 0;
        const usage: ModelUsageSummary | undefined =
          result.totalTokens === undefined
            ? undefined
            : {
                source: "provider",
                modelRequestCount: 1,
                inputTokens: 0,
                outputTokens: 0,
                totalTokens,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                reasoningTokens: 0,
                webSearchRequests: 0,
                webFetchRequests: 0,
              };
        return {
          response: result.response,
          turnId: terminal?.turnId ?? createTurnId(executionId),
          traceId: result.traceId,
          ...(usage === undefined ? {} : { usage }),
          events: result.events,
          projection: {} as SessionProjection,
        };
      } finally {
        controllers.delete(controller);
      }
    },
    subscribeEvents(input: { onSessionEvent: (event: SessionEvent) => void }) {
      listeners.add(input.onSessionEvent);
      return () => listeners.delete(input.onSessionEvent);
    },
    beginShutdown() {
      for (const controller of controllers) controller.abort(new Error("workflow actor shutdown"));
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const controller of controllers) controller.abort(new Error("workflow actor closed"));
      listeners.clear();
    },
  };
  return runtime as unknown as AgentRuntime;
}
