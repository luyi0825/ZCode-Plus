/**
 * acp-agent-bridge 标准调用示例：一次完整的 ACP 会话 turn。
 * command 必须来自 Host 受控注册表（renderer 只选 id），这里以 claude-code-acp 为例。
 */
import { createAcpClient } from "./client.js";
import type { AcpBridgeEvent, AcpBridgeHandlers } from "./contract.js";
import { createAcpSessionIdMap } from "./id-map.js";

export async function exampleAcpTurn(zcodeSessionId: string, cwd: string): Promise<void> {
  const idMap = createAcpSessionIdMap();
  const events: AcpBridgeEvent[] = [];
  const handlers: AcpBridgeHandlers = {
    onEvent: (event) => events.push(event),
    // 真实接线（#5 facade）把这里换成 ZCode interaction-broker 的权限 UI 往返。
    onRequestPermission: async (request) => ({
      outcome: "selected",
      optionId: request.options[0].optionId,
    }),
  };
  const connection = createAcpClient({ command: "claude-code-acp", cwd }, handlers);
  try {
    await connection.initialize();
    const session = await connection.newSession({ cwd, mcpServers: [] });
    idMap.set(zcodeSessionId, session.sessionId);
    await connection.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: "列出当前目录的文件" }],
    });
    // events 末尾是 { kind: "turn_end", stopReason: "end_turn" }。
  } finally {
    await connection.close();
  }
}