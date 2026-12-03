import { z } from "zod";
import { modelSelectionSchema } from "./model-selection.js";
import {
  acpResolvedBackendSchema,
  acpSubagentBackendSelectionSchema,
} from "./acp-agent-catalog.js";
import { agentProfileSchema, type AgentProfile } from "./subagent-profile.js";
import { createAgentStateId } from "./subagents-types.js";

export const subagentRuntimeStateSchema = z
  .object({
    disabledAgentIds: z.array(z.string()),
    builtInModelSelectionOverrides: z
      .object({
        Explore: modelSelectionSchema.optional(),
        "general-purpose": modelSelectionSchema.optional(),
      })
      .strict(),
    pluginAgentModelSelectionOverrides: z.record(z.string(), modelSelectionSchema),
    builtInAcpOverrides: z
      .object({
        Explore: acpSubagentBackendSelectionSchema.optional(),
        "general-purpose": acpSubagentBackendSelectionSchema.optional(),
      })
      .strict()
      .optional(),
    pluginAgentAcpOverrides: z.record(z.string(), acpSubagentBackendSelectionSchema).optional(),
  })
  .strict();
export type SubagentRuntimeState = z.infer<typeof subagentRuntimeStateSchema>;

/** snapshot 已经解析；读取失败的回退与 RPC 断连错误不能混为一谈。 */
export const subagentRuntimeConfigSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ready"),
      profiles: z.array(agentProfileSchema.refine((profile) => profile.source !== "built-in")),
      builtInModelSelectionOverrides:
        subagentRuntimeStateSchema.shape.builtInModelSelectionOverrides,
      pluginAgentModelSelectionOverrides:
        subagentRuntimeStateSchema.shape.pluginAgentModelSelectionOverrides,
      builtInAcpOverrides: subagentRuntimeStateSchema.shape.builtInAcpOverrides,
      pluginAgentAcpOverrides: subagentRuntimeStateSchema.shape.pluginAgentAcpOverrides,
      acpBackends: z.record(z.string(), acpResolvedBackendSchema).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("built-in-fallback") }).strict(),
]);
export type SubagentRuntimeConfig = z.infer<typeof subagentRuntimeConfigSchema>;

/** 仅从解析缓存组合结果；启停变化不重新读取或解析 Markdown。 */
export function resolveSubagentRuntimeProfiles(
  profiles: readonly AgentProfile[],
  state: SubagentRuntimeState,
) {
  const disabled = new Set(state.disabledAgentIds);
  return {
    profiles: profiles.filter(
      (profile) =>
        profile.source !== "user" ||
        !disabled.has(createAgentStateId({ name: profile.name, scope: "user", source: "user" })),
    ),
    builtInModelSelectionOverrides: state.builtInModelSelectionOverrides,
    pluginAgentModelSelectionOverrides: state.pluginAgentModelSelectionOverrides,
    builtInAcpOverrides: state.builtInAcpOverrides ?? {},
    pluginAgentAcpOverrides: state.pluginAgentAcpOverrides ?? {},
  };
}

export function normalizeBuiltInAcpOverrides(value: unknown) {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const result: NonNullable<SubagentRuntimeState["builtInAcpOverrides"]> = {};
  const generalPurpose = acpSubagentBackendSelectionSchema.safeParse(record["general-purpose"]);
  const explore = acpSubagentBackendSelectionSchema.safeParse(record.Explore);
  if (generalPurpose.success) result["general-purpose"] = generalPurpose.data;
  if (explore.success) result.Explore = explore.data;
  return result;
}

export function normalizePluginAcpOverrides(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, candidate]) => {
      const parsed = acpSubagentBackendSelectionSchema.safeParse(candidate);
      return id.startsWith("plugin:") && parsed.success ? [[id, parsed.data]] : [];
    }),
  );
}
