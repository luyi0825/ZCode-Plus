// createSession.config 消费的 ACP 边界回归（docs/acp-agent-backend.md §12.1）：
// ACP record 整体跳过原生 config 应用——模型/模式写入被 facade 显式拒绝（§12.3），
// 草稿原生 modelSelection 只是 readiness gate 占位，应用它只会产生误报或拒绝。
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { TraceContext } from "@zcode/contracts";
import type { CommandPayloadMap } from "@zcode/shared/zcode-protocol-v4";
import { createAcpApp } from "../../src/app/acp/app.js";
import type { ZCodeApp, ZCodeAppOptions } from "../../src/app/types.js";
import { applyRequestedSessionConfig } from "../../src/zcode-protocol-v4/commands/handlers/model-config.js";
import type {
  V4CommandCoreHost,
  V4SessionRecordView,
} from "../../src/zcode-protocol-v4/commands/types.js";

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

describe("applyRequestedSessionConfig（ACP 跳过原生 config）", () => {
  it("ACP record 携带原生模型/模式 config：不应用、不抛拒绝", async () => {
    const app = await createAcpApp({
      agentBackend: { kind: "acp", command: process.execPath, args: [fixturePath] },
      runtimeConfig: { workingDirectory: process.cwd() },
    } as ZCodeAppOptions);
    try {
      const config = {
        modelSelection: { providerId: "some-provider", modelId: "some-model" },
        mode: "yolo",
      } as NonNullable<CommandPayloadMap["createSession"]["config"]>;
      // 修复前：setModel/setExecutionState 命中 facade 显式拒绝矩阵，config apply 抛
      // AcpUnsupportedCommandError（或 provider.notInRegistry），createSession 降级 warn。
      await expect(
        applyRequestedSessionConfig({} as V4CommandCoreHost, recordOf(app), config),
      ).resolves.toBeUndefined();
      expect(app.getModel()).toBe("");
      expect(app.getMode()).toBe("build");
    } finally {
      await app.close?.();
    }
  });
});