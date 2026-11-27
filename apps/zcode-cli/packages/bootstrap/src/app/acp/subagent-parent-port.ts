import {
  CoreErrorType,
  createChildTraceContext,
  createCoreError,
  type AcpChildExecutor,
  type AgentOutput,
  type LoggerFactory,
  type PermissionBrokerPort,
  type SessionEvent,
  type SessionEventStorePort,
  type SessionId,
  type SessionStorePort,
  type TraceContext,
  type TurnId,
} from "@zcode/contracts";
import { ACP_SUBAGENT_MCP_MAX_REPORT_CHARS } from "@zcode/contracts/acp-subagent-mcp";
import {
  InMemoryRuntimeTaskRegistry,
  createExploreSubagentPort,
  deriveChildClientPorts,
  normalizeAgentProfiles,
} from "@zcode/core";
import type { SubagentRuntimeConfig } from "@zcode/shared";
import type { AcpAgentBackendConfig, AcpParentSubagentPort } from "./contract.js";

export interface AcpParentSubagentPortOptions {
  sessionId: SessionId;
  traceContext: TraceContext;
  workingDirectory: string;
  workspaceRoot: string;
  workspaceIdentity?: string;
  outputRootDir?: string;
  readSubagentRuntimeConfig(input: {
    signal: AbortSignal;
    traceContext: TraceContext;
  }): Promise<SubagentRuntimeConfig>;
  acpChildExecutor: AcpChildExecutor;
  acpBackends: Map<string, AcpAgentBackendConfig>;
  eventStore?: SessionEventStorePort;
  sessionStore?: SessionStorePort;
  permissionBroker?: PermissionBrokerPort;
  loggerFactory?: LoggerFactory;
  getCurrentTurnId(): TurnId | undefined;
  appendParentEvent(event: SessionEvent, traceContext: TraceContext): Promise<void>;
  onChildEvent?(event: SessionEvent): void;
}

export function createAcpParentSubagentPort(
  options: AcpParentSubagentPortOptions,
): AcpParentSubagentPort {
  const logger = options.loggerFactory?.createLogger("zcode.acp.subagent");
  const registry = new InMemoryRuntimeTaskRegistry();
  const activeControllers = new Set<AbortController>();
  const runs = new Map<
    string,
    { fingerprint: string; promise: Promise<string>; settled: boolean }
  >();
  let snapshot: SubagentRuntimeConfig | undefined;
  let snapshotTurnId: TurnId | undefined;
  const acpBackends = options.acpBackends;

  const ensureSnapshot = async (signal: AbortSignal): Promise<SubagentRuntimeConfig> => {
    const turnId = options.getCurrentTurnId();
    if (!turnId) throw new Error("ACP 子智能体只能在父会话当前轮次中调用");
    if (snapshotTurnId === turnId && snapshot) return snapshot;
    const loaded = await options.readSubagentRuntimeConfig({
      signal,
      traceContext: options.traceContext,
    });
    if (options.getCurrentTurnId() !== turnId) throw new Error("父会话轮次已变化，请重试");
    snapshot = loaded;
    snapshotTurnId = turnId;
    acpBackends.clear();
    if (loaded.kind === "ready") {
      for (const [backendId, backend] of Object.entries(loaded.acpBackends ?? {})) {
        acpBackends.set(backendId, backend);
      }
    }
    return loaded;
  };

  const runner = createExploreSubagentPort({
    logger,
    outputRootDir: options.outputRootDir,
    runtimeTaskRegistry: registry,
    profiles: [],
    getAgentDefinitions: () => ({
      activeAgents: normalizeAgentProfiles(snapshot?.kind === "ready" ? snapshot.profiles : [], {
        builtInAcpOverrides: snapshot?.kind === "ready" ? snapshot.builtInAcpOverrides : {},
      }),
    }),
    emitParentEvent: options.appendParentEvent,
    getAllowedTools: () => [],
    runExploreAgent: async (request, runOptions) => {
      const backend = request.profile.agentBackend;
      if (!backend) {
        throw createCoreError(
          CoreErrorType.ConfigurationError,
          "ACP 父会话的 MCP 委派只支持配置了 ACP 后端的子智能体。",
          { recoverable: false },
        );
      }
      const resolved = acpBackends.get(backend.backendId);
      if (!resolved) {
        throw createCoreError(
          CoreErrorType.ConfigurationError,
          `ACP 子智能体后端「${backend.backendId}」不可用或已停用。`,
          { recoverable: false },
        );
      }
      const childPorts = deriveChildClientPorts(
        options.permissionBroker ? { permissionBroker: options.permissionBroker } : {},
        {
          agentId: request.agentId,
          agentType: request.agentType,
          childSessionId: request.sessionId,
          description: request.description,
          parentSessionId: options.sessionId,
          parentToolCallId:
            typeof request.traceContext.attributes?.parentToolCallId === "string"
              ? request.traceContext.attributes.parentToolCallId
              : undefined,
          ...(request.traceContext.turnId ? { parentTurnId: request.traceContext.turnId } : {}),
        },
      );
      return options.acpChildExecutor.run({
        agentId: request.agentId,
        executionId: request.executionId,
        agentType: request.agentType,
        backendId: backend.backendId,
        modelId: backend.modelId,
        sessionId: request.sessionId,
        parentSessionId: options.sessionId,
        systemPrompt: request.systemPrompt,
        prompt: request.prompt,
        workingDirectory: request.workingDirectory,
        workspaceRoot: request.workspaceRoot,
        workspaceIdentity: options.workspaceIdentity,
        traceContext: request.traceContext,
        signal: runOptions?.signal,
        permissionBroker: childPorts.permissionBroker,
        resumeFromStore: request.resumeFromStore,
        onSessionReady: request.onSessionReady,
        reportActivity: request.reportActivity,
        onEvent: (event) => {
          request.reportActivity?.();
          request.onEvent?.(event);
          options.onChildEvent?.(event);
        },
      });
    },
  });

  return {
    async list() {
      const loaded = await ensureSnapshot(new AbortController().signal);
      if (loaded.kind !== "ready") return [];
      return normalizeAgentProfiles(loaded.profiles, {
        builtInAcpOverrides: loaded.builtInAcpOverrides,
      })
        .filter((profile) => profile.agentBackend !== undefined)
        .map((profile) => ({ name: profile.name, description: profile.description }));
    },
    run(input) {
      const turnId = options.getCurrentTurnId();
      if (!turnId) throw new Error("ACP 子智能体只能在父会话当前轮次中调用");
      const key = `${turnId}:${input.requestId}`;
      const fingerprint = `${input.agentType}\u0000${input.prompt}`;
      const existing = runs.get(key);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new Error("ACP 子智能体 request id 已被不同请求使用");
        }
        return existing.promise;
      }
      const work = (async () => {
        const loaded = await ensureSnapshot(input.signal);
        if (loaded.kind !== "ready") throw new Error("ACP 子智能体配置不可用");
        const profile = normalizeAgentProfiles(loaded.profiles, {
          builtInAcpOverrides: loaded.builtInAcpOverrides,
        }).find((candidate) => candidate.name === input.agentType);
        if (!profile?.agentBackend) {
          throw new Error(`ACP 子智能体「${input.agentType}」不可用或未配置 ACP 后端`);
        }
        if (options.getCurrentTurnId() !== turnId) throw new Error("父会话轮次已变化，请重试");
        const controller = new AbortController();
        activeControllers.add(controller);
        try {
          const output = await runner.run(
            {
              sessionId: options.sessionId,
              turnId,
              parentToolCallId: input.requestId,
              agentType: input.agentType,
              description: input.agentType,
              prompt: input.prompt,
              workingDirectory: options.workingDirectory,
              workspaceRoot: options.workspaceRoot,
              trace: createChildTraceContext(options.traceContext, {
                sessionId: options.sessionId,
                turnId,
                attributes: { parentToolCallId: input.requestId },
              }),
            },
            { signal: AbortSignal.any([input.signal, controller.signal]) },
          );
          return reportFromOutput(output);
        } catch (error) {
          logger?.error("ACP 子智能体执行失败", error instanceof Error ? error : undefined, {
            agentType: input.agentType,
            parentSessionId: options.sessionId,
          });
          throw new Error(readAcpSubagentFailure(error), { cause: error });
        } finally {
          activeControllers.delete(controller);
        }
      })();
      const entry = { fingerprint, promise: work, settled: false };
      runs.set(key, entry);
      void work.then(
        () => {
          entry.settled = true;
        },
        () => {
          entry.settled = true;
        },
      );
      if (runs.size > 100) {
        for (const [candidateKey, candidate] of runs) {
          if (candidate.settled) {
            runs.delete(candidateKey);
            break;
          }
        }
      }
      return work;
    },
    cancelActive() {
      for (const controller of activeControllers) controller.abort();
    },
    async close() {
      for (const controller of activeControllers) controller.abort();
      await runner.close?.();
    },
  };
}

function readAcpSubagentFailure(error: unknown): string {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 12 && current && !seen.has(current); depth += 1) {
    seen.add(current);
    if (current instanceof Error && current.message.trim()) messages.push(current.message);
    if (typeof current !== "object") break;
    current = (current as { cause?: unknown; error?: unknown }).cause ??
      (current as { error?: unknown }).error;
  }
  return messages.length > 1 ? [...new Set(messages)].join(": ") : messages[0] ?? "ACP 子智能体执行失败";
}

function reportFromOutput(output: AgentOutput): string {
  if (output.status !== "completed") {
    throw new Error("ACP 子智能体 MCP 委派只支持同步完成，不支持后台启动");
  }
  const report = output.content
    .map((block) => block.text)
    .join("\n")
    .trim();
  if (report.length <= ACP_SUBAGENT_MCP_MAX_REPORT_CHARS) return report;
  const head = Math.floor(ACP_SUBAGENT_MCP_MAX_REPORT_CHARS * 0.6);
  const tail = ACP_SUBAGENT_MCP_MAX_REPORT_CHARS - head - 80;
  return `${report.slice(0, head)}\n\n...[report truncated]...\n\n${report.slice(-tail)}`;
}
