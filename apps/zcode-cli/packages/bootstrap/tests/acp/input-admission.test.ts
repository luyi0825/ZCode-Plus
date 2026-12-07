// M3 兼容 admission 的 ACP 边界回归（docs/acp-agent-backend.md §12.2）：
// ACP 会话无 ZCode 模型身份，旧发送端模型固定路径必须跳过；原生空模型仍 fail-closed。
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { TraceContext } from "@zcode/contracts";
import { createAcpApp } from "../../src/app/acp/app.js";
import type { ZCodeApp, ZCodeAppOptions } from "../../src/app/types.js";
import {
  V4InputAdmissionRejectedError,
  resolveOrdinaryQueueModelSelection,
  resolveSubmittedExecutionState,
} from "../../src/zcode-protocol-v4/commands/input-admission.js";
import { resolveModelUnavailableMessage } from "../../src/zcode-protocol-v4/commands/prompt-turn.js";
import type { V4SessionRecordView } from "../../src/zcode-protocol-v4/commands/types.js";

const fixturePath = fileURLToPath(new URL("./fixtures/acp-test-agent.mjs", import.meta.url));

function recordOf(app: ZCodeApp): V4SessionRecordView {
  return {
    app,
    traceContext: {
      traceId: app.traceId as TraceContext["traceId"],
      sessionId: app.sessionId,
    },
    workspace: { workspacePath: process.cwd() },
    persistence: "deferred",
  } as V4SessionRecordView;
}

describe("resolveSubmittedExecutionState（ACP 无 ZCode 模型身份）", () => {
  it("ACP draft 未携带 selection：不抛 provider-qualified，intent 无 modelSelection", async () => {
    const app = await createAcpApp({
      agentBackend: { kind: "acp", command: process.execPath, args: [fixturePath] },
      runtimeConfig: { workingDirectory: process.cwd() },
    } as ZCodeAppOptions);
    try {
      expect(app.agentBackendKind).toBe("acp");
      const state = resolveSubmittedExecutionState(recordOf(app), {});
      expect(state.modelSelection).toBeUndefined();
      expect(state.mode).toBe("build");
      expect(state.planEnabled).toBe(false);
    } finally {
      await app.close?.();
    }
  });

  it("ACP 新发送端显式携带原生 selection：admission 统一丢弃，preflight 放行", async () => {
    const app = await createAcpApp({
      agentBackend: { kind: "acp", command: process.execPath, args: [fixturePath] },
      runtimeConfig: { workingDirectory: process.cwd() },
    } as ZCodeAppOptions);
    try {
      // V4 composer 把草稿冻结的原生选择随 sendText 显式提交（§15.5 readiness gate 占位）；
      // 旧旁路只覆盖 selection 缺席，显式选择曾被空目录 listModels()=[] 拒为 modelUnavailable。
      const selection = {
        providerId: "some-provider",
        modelId: "some-model",
        options: { reasoningLevel: "high" },
      };
      const record = recordOf(app);
      const state = resolveSubmittedExecutionState(record, {
        modelSelection: selection,
        modelSelectionBasis: selection,
      });
      expect(state.modelSelection).toBeUndefined();
      expect(resolveModelUnavailableMessage(record, state.modelSelection)).toBeUndefined();
    } finally {
      await app.close?.();
    }
  });

  it("ACP 队列路径：无确定 Selection → fail-closed 可读拒绝", async () => {
    const app = await createAcpApp({
      agentBackend: { kind: "acp", command: process.execPath, args: [fixturePath] },
      runtimeConfig: { workingDirectory: process.cwd() },
    } as ZCodeAppOptions);
    try {
      expect(() => resolveOrdinaryQueueModelSelection(recordOf(app))).toThrow(
        V4InputAdmissionRejectedError,
      );
    } finally {
      await app.close?.();
    }
  });

  it("原生会话空模型仍拒绝（不放宽 fail-closed 边界）", () => {
    const nativeLike = {
      getModel: () => "",
      getMode: () => "build",
      runtime: { getSessionModelSelection: () => undefined, getPlanEnabled: () => false },
    } as unknown as ZCodeApp;
    expect(() => resolveSubmittedExecutionState(recordOf(nativeLike), {})).toThrow(
      "Session model must be provider-qualified",
    );
  });

  it("原生会话 provider-qualified 模型仍正常固定", () => {
    const nativeLike = {
      getModel: () => "test-provider/test-model",
      getMode: () => "build",
      runtime: { getSessionModelSelection: () => undefined, getPlanEnabled: () => false },
    } as unknown as ZCodeApp;
    const state = resolveSubmittedExecutionState(recordOf(nativeLike), {});
    expect(state.modelSelection).toMatchObject({
      providerId: "test-provider",
      modelId: "test-model",
    });
  });
});
