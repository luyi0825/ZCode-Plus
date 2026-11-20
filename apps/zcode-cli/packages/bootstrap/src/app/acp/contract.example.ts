/**
 * acp-session-facade 标准调用示例：一次完整的 ACP 会话 turn。
 * 真实装配由 createZCodeApp 在 options.agentBackend.kind==="acp" 时选择本 facade；
 * command 必须来自 Host 受控注册表（renderer 只选 id），这里以 claude-code-acp 为例。
 */
import type { ZCodeAppOptions } from "../types.js";
import { createAcpApp } from "./app.js";

export async function exampleAcpSessionTurn(cwd: string): Promise<void> {
  const options = {
    agentBackend: { kind: "acp", command: "claude-code-acp" },
    runtimeConfig: { workingDirectory: cwd },
    // 真实装配由协议宿主注入 sessionStore/permissionBroker；示例省略。
  } as ZCodeAppOptions;
  const app = await createAcpApp(options);
  try {
    const started = await app.sendInput("列出当前目录的文件");
    if (started.kind === "started_turn") {
      // completion 在 turn_end 适配为 TurnComplete/TurnError 后 resolve。
      await started.completion;
    }
  } finally {
    await app.close?.();
  }
}
