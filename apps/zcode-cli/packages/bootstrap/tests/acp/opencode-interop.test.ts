// 真实 ACP agent 互操作冒烟（docs/acp-agent-backend.md §9.2 的协议层前置）：
// 验证受控注册表的 opencode 启动语法（`opencode acp`）能完成 initialize + session/new
// 握手并干净关闭。会话/entry 落盘是首条输入时的懒持久化（ensureSessionPersisted），
// 由 fixture 全链路测试覆盖；真实模型调用依赖用户自己的 opencode 鉴权，不属于工程回归。
// opencode 缺席的机器自动跳过。
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAcpApp } from "../../src/app/acp/app.js";
import type { ZCodeAppOptions } from "../../src/app/types.js";

function opencodeAvailable(): boolean {
  const probe = spawnSync("opencode", ["--version"], { timeout: 15_000 });
  return probe.error === undefined && probe.status === 0;
}

describe("opencode 真实 ACP 互操作", () => {
  const available = opencodeAvailable();
  (available ? it : it.skip)(
    "initialize + session/new 握手成功并干净关闭",
    async () => {
      const workspace = await mkdtemp(join(tmpdir(), "zcode-acp-opencode-"));
      const options = {
        agentBackend: {
          kind: "acp",
          command: "opencode",
          args: ["acp"],
          displayName: "OpenCode",
        },
        runtimeConfig: { workingDirectory: workspace },
      } as ZCodeAppOptions;
      // createAcpApp 内部完成 initialize + newSession；任一失败都会 reject。
      const app = await createAcpApp(options);
      try {
        expect(app.sessionId).toMatch(/^sess_/);
      } finally {
        await app.close?.();
        await rm(workspace, { recursive: true, force: true }).catch(() => {});
      }
    },
    60_000,
  );
});
