// ACP 会话 ID（交给客户端的编号）↔ ZCode 会话 ID 的对应表。
// Zed 先新建会话、后发首条消息，而 ZCode 需要一条消息才能建会话，所以两者不同；
// 落盘是为了 `zcode acp` 重启后 session/load 仍能找回原会话（docs/acp-agent-entry.md §2）。
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";

const SESSION_MAP_FILE_NAME = "acp-bridge-sessions.json";

export interface AcpEntrySessionMap {
  /** ZCode 会话 ID 对应的 ACP 会话 ID；没有对应关系时为 undefined。 */
  acpSessionId(zcodeSessionId: string): string | undefined;
  /** ACP 会话 ID 对应的 ZCode 会话 ID；尚未在 ZCode 创建时为 undefined。 */
  zcodeSessionId(acpSessionId: string): string | undefined;
  record(acpSessionId: string, zcodeSessionId: string): Promise<void>;
}

async function readEntries(file: string): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
    // 文件不存在或内容损坏时从空表开始：对应表只用于找回会话，不值得让入口启动失败。
    if (parsed && typeof parsed === "object")
      for (const [acpSessionId, zcodeSessionId] of Object.entries(parsed))
        if (typeof zcodeSessionId === "string") entries.set(acpSessionId, zcodeSessionId);
  } catch {
    // 同上：读不到按空表处理。
  }
  return entries;
}

export async function loadAcpEntrySessionMap(dataDir: string): Promise<AcpEntrySessionMap> {
  const directory = join(dataDir, ".zcode", "v2");
  const file = join(directory, SESSION_MAP_FILE_NAME);
  const byAcp = await readEntries(file);
  const byZcode = new Map(Array.from(byAcp, ([acpSessionId, zcodeSessionId]) => [zcodeSessionId, acpSessionId]));
  return {
    acpSessionId: (zcodeSessionId) => byZcode.get(zcodeSessionId),
    zcodeSessionId: (acpSessionId) => byAcp.get(acpSessionId),
    async record(acpSessionId, zcodeSessionId) {
      byAcp.set(acpSessionId, zcodeSessionId);
      byZcode.set(zcodeSessionId, acpSessionId);
      // 多个 `zcode acp` 进程会写同一个文件：写前重读并合并，再用临时文件改名，避免覆盖别进程的记录。
      const merged = await readEntries(file);
      merged.set(acpSessionId, zcodeSessionId);
      await fs.mkdir(directory, { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(Object.fromEntries(merged)), "utf8");
      await fs.rename(temporary, file);
    },
  };
}
