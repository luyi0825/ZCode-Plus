/**
 * ui-agent-bot 模块清单（architecture-governance managed 模块）。
 * Agent Bot 界面（docs/agent-bot-design.md §8）：侧栏「Bot 会话」区、主区视图、会话 tab 条与弹窗。
 * 层：ui。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const uiAgentBotModule = {
  id: "ui-agent-bot",
  requires: ["ui", "shared"],
  provides: ["ui-agent-bot"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
