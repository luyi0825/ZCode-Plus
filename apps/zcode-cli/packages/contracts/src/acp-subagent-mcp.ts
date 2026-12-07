import { z } from "zod";
import { toToolJsonSchema } from "./tools/json-schema.js";

export const ACP_SUBAGENT_MCP_COMMAND = "acp-subagent-mcp";
export const ACP_SUBAGENT_MCP_SERVER_NAME = "zcode_subagents";
export const ACP_SUBAGENT_MCP_LIST_TOOL_NAME = "list_subagents";
export const ACP_SUBAGENT_MCP_RUN_TOOL_NAME = "run_subagent";
export const ACP_SUBAGENT_MCP_MAX_PROMPT_CHARS = 120_000;
export const ACP_SUBAGENT_MCP_MAX_REPORT_CHARS = 120_000;
export const ACP_SUBAGENT_MCP_RUN_TIMEOUT_MS = 30 * 60_000;

export const acpSubagentMcpListInputSchema = z.object({}).strict();
export const acpSubagentMcpRunInputSchema = z
  .object({
    agent_type: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(ACP_SUBAGENT_MCP_MAX_PROMPT_CHARS),
  })
  .strict();
export const acpSubagentMcpListInputJsonSchema = toToolJsonSchema(acpSubagentMcpListInputSchema);
export const acpSubagentMcpRunInputJsonSchema = toToolJsonSchema(acpSubagentMcpRunInputSchema);

const acpSubagentBrokerRequestBase = {
  id: z.string().min(1).max(200),
  token: z.string().regex(/^[0-9a-f]{64}$/u),
  sessionId: z.string().min(1).max(200),
};

export const acpSubagentBrokerRequestSchema = z.discriminatedUnion("op", [
  z.object({ ...acpSubagentBrokerRequestBase, op: z.literal("list") }),
  z.object({
    ...acpSubagentBrokerRequestBase,
    op: z.literal("run"),
    agentType: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(ACP_SUBAGENT_MCP_MAX_PROMPT_CHARS),
  }),
]);

export const acpSubagentBrokerResponseSchema = z.union([
  z.object({
    id: z.string().min(1).max(200),
    ok: z.literal(true),
    agents: z.array(
      z.object({
        name: z.string().min(1).max(80),
        description: z.string().max(2000),
      }),
    ),
  }),
  z.object({
    id: z.string().min(1).max(200),
    ok: z.literal(true),
    report: z.string().max(ACP_SUBAGENT_MCP_MAX_REPORT_CHARS),
  }),
  z.object({
    id: z.string().min(1).max(200),
    ok: z.literal(false),
    error: z.string().min(1).max(4000),
  }),
]);

export type AcpSubagentBrokerRequest = z.infer<typeof acpSubagentBrokerRequestSchema>;
export type AcpSubagentBrokerResponse = z.infer<typeof acpSubagentBrokerResponseSchema>;
export type AcpSubagentMcpRunInput = z.infer<typeof acpSubagentMcpRunInputSchema>;
