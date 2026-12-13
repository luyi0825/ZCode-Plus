export const agentBotModule = {
  id: "agent-bot",
  requires: ["services", "session", "shared"],
  provides: ["agent-bot"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
