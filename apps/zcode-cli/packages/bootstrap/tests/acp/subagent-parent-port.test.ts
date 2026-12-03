import { describe, expect, it, vi } from "vitest";
import {
  createSessionId,
  createTraceId,
  createTurnId,
  type AcpChildExecutionRequest,
  type AcpChildExecutor,
  type SessionEvent,
} from "@zcode/contracts";
import type { SubagentRuntimeConfig } from "@zcode/shared";
import { createAcpParentSubagentPort } from "../../src/app/acp/subagent-parent-port.js";
import type { AcpAgentBackendConfig } from "../../src/app/acp/contract.js";

const sessionId = createSessionId("sess_acp_mcp_parent");
const traceContext = { traceId: createTraceId(), sessionId };

function readySnapshot(): SubagentRuntimeConfig {
  return {
    kind: "ready",
    profiles: [
      {
        name: "claude-reviewer",
        description: "Claude reviewer",
        source: "user",
        systemPrompt: "Review carefully.",
        agentBackend: { kind: "acp", backendId: "claude-code", modelId: "haiku" },
      },
      {
        name: "native-reviewer",
        description: "Native reviewer",
        source: "user",
        systemPrompt: "Review natively.",
      },
    ],
    builtInModelSelectionOverrides: {},
    pluginAgentModelSelectionOverrides: {},
    builtInAcpOverrides: {},
    pluginAgentAcpOverrides: {},
    acpBackends: {
      "claude-code": {
        kind: "acp",
        id: "claude-code",
        command: "claude-code-acp",
        displayName: "Claude Code",
      },
    },
  };
}

function createFixture() {
  let turnId = createTurnId();
  const parentEvents: SessionEvent[] = [];
  const runAcpChild = vi.fn(async (request: AcpChildExecutionRequest) => {
    await request.onSessionReady?.();
    return {
      response: `child:${request.prompt}`,
      traceId: request.traceContext.traceId,
      events: [],
    };
  });
  const acpBackends = new Map<string, AcpAgentBackendConfig>();
  const readSnapshot = vi.fn(async () => readySnapshot());
  const port = createAcpParentSubagentPort({
    sessionId,
    traceContext,
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    workspaceIdentity: "remote:test:/workspace",
    readSubagentRuntimeConfig: readSnapshot,
    acpChildExecutor: { run: runAcpChild } satisfies AcpChildExecutor,
    acpBackends,
    getCurrentTurnId: () => turnId,
    appendParentEvent: async (event) => {
      parentEvents.push(event);
    },
  });
  return {
    port,
    runAcpChild,
    readSnapshot,
    parentEvents,
    acpBackends,
    nextTurn() {
      turnId = createTurnId();
    },
  };
}

describe("ACP parent subagent MCP port", () => {
  it("只列出 ACP-backed 子智能体，并按当前 turn 固定 Host snapshot", async () => {
    const fixture = createFixture();
    try {
      expect(await fixture.port.list()).toEqual([
        { name: "claude-reviewer", description: "Claude reviewer" },
      ]);
      expect([...fixture.acpBackends.keys()]).toEqual(["claude-code"]);
      const report = await fixture.port.run({
        requestId: "request-1",
        agentType: "claude-reviewer",
        prompt: "Review this diff",
        signal: new AbortController().signal,
      });
      expect(report).toBe("child:Review this diff");
      expect(fixture.runAcpChild).toHaveBeenCalledWith(
        expect.objectContaining({
          backendId: "claude-code",
          modelId: "haiku",
          parentSessionId: sessionId,
          workspaceIdentity: "remote:test:/workspace",
        }),
      );
      expect(fixture.parentEvents.map((event) => event.type)).toContain("subagent_spawned");
    } finally {
      await fixture.port.close();
    }
  });

  it("拒绝原生 child，并对同一 request id 幂等", async () => {
    const fixture = createFixture();
    try {
      await expect(
        fixture.port.run({
          requestId: "native-request",
          agentType: "native-reviewer",
          prompt: "Review",
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow("未配置 ACP 后端");
      expect(fixture.runAcpChild).not.toHaveBeenCalled();

      const input = {
        requestId: "same-request",
        agentType: "claude-reviewer",
        prompt: "Review once",
        signal: new AbortController().signal,
      };
      const [first, second] = await Promise.all([fixture.port.run(input), fixture.port.run(input)]);
      expect(first).toBe(second);
      expect(fixture.runAcpChild).toHaveBeenCalledTimes(1);
      await expect(
        Promise.resolve().then(() => fixture.port.run({ ...input, prompt: "Different payload" })),
      ).rejects.toThrow("request id 已被不同请求使用");
      fixture.nextTurn();
      await fixture.port.run(input);
      expect(fixture.runAcpChild).toHaveBeenCalledTimes(2);
    } finally {
      await fixture.port.close();
    }
  });

  it("child 失败时把内层原始错误交给父模型，而不是只返回 wrapper", async () => {
    const fixture = createFixture();
    const cause = new Error("Claude ACP spawn ENOENT");
    const wrapper = new Error("Explore subagent failed", { cause });
    fixture.runAcpChild.mockRejectedValueOnce(wrapper);
    try {
      await expect(
        fixture.port.run({
          requestId: "failed-run",
          agentType: "claude-reviewer",
          prompt: "Review",
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({
        message: "Explore subagent failed: Claude ACP spawn ENOENT",
        cause: wrapper,
      });
    } finally {
      await fixture.port.close();
    }
  });

  it("新父 turn 重新读取 snapshot", async () => {
    const fixture = createFixture();
    try {
      await fixture.port.list();
      fixture.nextTurn();
      await fixture.port.list();
      expect(fixture.readSnapshot).toHaveBeenCalledTimes(2);
      expect(fixture.runAcpChild).not.toHaveBeenCalled();
    } finally {
      await fixture.port.close();
    }
  });
});
