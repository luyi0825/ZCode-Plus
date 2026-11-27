import { describe, expect, it, vi } from "vitest";
import { createSessionId, createRootTraceContext, type AcpChildExecutor } from "@zcode/contracts";
import { createAcpWorkflowActorRuntime } from "../src/app/workflow-acp-actor-runtime.js";

describe("ACP workflow actor runtime", () => {
  it("routes turns through the selected ACP backend and model", async () => {
    const run = vi.fn(async () => ({
      response: "acp result",
      traceId: "trace_acp",
      events: [],
      totalTokens: 12,
    }));
    const executor: AcpChildExecutor = { run };
    const sessionId = createSessionId("acp-workflow-actor");
    const parentSessionId = createSessionId("acp-workflow-parent");
    const runtime = createAcpWorkflowActorRuntime({
      executor,
      sessionId,
      parentSessionId,
      persona: {
        name: "reviewer",
        system: "Review carefully",
        acp: {
          backendId: "codex",
          modelId: "gpt-5.2-codex",
          thoughtLevel: "high",
        },
      },
      workingDirectory: "/workspace",
      workspaceRoot: "/workspace",
      traceContext: createRootTraceContext({ sessionId: parentSessionId }),
    });

    const result = await runtime.executeTurn("review this");

    expect(result.response).toBe("acp result");
    expect(result.usage?.totalTokens).toBe(12);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId,
        parentSessionId,
        backendId: "codex",
        modelId: "gpt-5.2-codex",
        thoughtLevel: "high",
        systemPrompt: "Review carefully",
        prompt: "review this",
        resumeFromStore: true,
      }),
    );
    await runtime.close();
  });
});
