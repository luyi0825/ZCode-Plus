// zcodeSessionId ↔ acpSessionId 双向映射（纯内存，docs/acp-agent-backend.md §3）。
// 每个 AcpSessionRuntime 持有一个实例；映射隔离保证同 workspace 原生/ACP 会话不串话。
// 持久化不在这里：resume 键由 CLI session-store 负责（spec §7）。
export interface AcpSessionIdMap {
  /** 绑定（重复绑定同一 zcodeSessionId 时覆盖，并清理旧反向键）。 */
  set(zcodeSessionId: string, acpSessionId: string): void;
  getAcpSessionId(zcodeSessionId: string): string | undefined;
  getZcodeSessionId(acpSessionId: string): string | undefined;
  /** 按 zcodeSessionId 解绑（双向同时移除）。 */
  delete(zcodeSessionId: string): void;
  readonly size: number;
}

export function createAcpSessionIdMap(): AcpSessionIdMap {
  const toAcp = new Map<string, string>();
  const toZcode = new Map<string, string>();
  return {
    set(zcodeSessionId, acpSessionId) {
      const previous = toAcp.get(zcodeSessionId);
      if (previous !== undefined && previous !== acpSessionId) toZcode.delete(previous);
      toAcp.set(zcodeSessionId, acpSessionId);
      toZcode.set(acpSessionId, zcodeSessionId);
    },
    getAcpSessionId(zcodeSessionId) {
      return toAcp.get(zcodeSessionId);
    },
    getZcodeSessionId(acpSessionId) {
      return toZcode.get(acpSessionId);
    },
    delete(zcodeSessionId) {
      const acpSessionId = toAcp.get(zcodeSessionId);
      if (acpSessionId === undefined) return;
      toAcp.delete(zcodeSessionId);
      toZcode.delete(acpSessionId);
    },
    get size() {
      return toAcp.size;
    },
  };
}