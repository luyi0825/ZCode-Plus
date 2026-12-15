/**
 * acp-agent-entry 标准调用示例：CLI 的 `zcode acp` 命令就是这样启动 ACP 服务的。
 */
import { createAcpBridgeClient, loadAcpEntrySessionMap, resolveAcpBridgeDataDir, runAcpAgentServer } from "./index.js";

export async function exampleAcpAgentEntry(): Promise<void> {
  // 数据目录与应用一致：ZCODE_DATA_BASE_DIR 优先，否则用户主目录。
  const dataDir = resolveAcpBridgeDataDir();
  await runAcpAgentServer({
    bridge: createAcpBridgeClient({ dataDir }),
    sessions: await loadAcpEntrySessionMap(dataDir),
    stdin: process.stdin,
    stdout: process.stdout,
  });
}
