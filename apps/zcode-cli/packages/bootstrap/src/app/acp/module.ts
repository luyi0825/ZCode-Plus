/**
 * acp-session-facade 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const acpSessionFacadeModule = {
  id: "acp-session-facade",
  requires: ["acp-agent-bridge", "zcode-cli", "shared"],
  provides: ["acp-session-facade"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
