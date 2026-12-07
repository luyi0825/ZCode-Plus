import { z } from "zod";
import { modelSelectionSchema } from "../model-selection.js";

/** ACP agent configOption 的投影形状（§18）：剥 _meta 后的 select/boolean 选择器。 */
export const acpBackendConfigOptionSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().max(200),
  type: z.enum(["select", "boolean"]),
  category: z.string().max(64).optional(),
  currentValue: z.union([z.string(), z.boolean()]).optional(),
  options: z
    .array(
      z.object({
        value: z.string().max(256),
        name: z.string().max(200),
        description: z.string().max(500).optional(),
      }),
    )
    .max(128)
    .optional(),
});
export type AcpBackendConfigOption = z.infer<typeof acpBackendConfigOptionSchema>;

// ── config──
export const sessionConfigStateSchema = z.object({
  /** Session 接受并持久化的稀疏选择意图；provider/model/thought 仅为 UI effective 投影。 */
  modelSelection: modelSelectionSchema.optional(),
  provider: z.string(),
  model: z.string(),
  thought: z.string(),
  // 思考档位是当前模型的能力，不是 workspace/UI 偏好。
  // default 仅用于兼容旧快照；新 agent 必须从 runtime 投影实际集合。
  thoughtLevels: z.array(z.string()).default([]),
  followupMode: z.enum(["queue", "guide"]),
  // additive（冻结面演进，同 meta 的裁决口径）：agent 协作模式（core CollaborationMode）。
  // 必须带 default 才不破坏旧快照/旧发送端的解析；投影经 SessionModeChanged 事件更新。
  mode: z.string().default("build"),
  planEnabled: z.boolean().optional(),
  /** 明确审批结果；草稿按 interactionId 消费一次，普通 mode 更新不重置它。 */
  permissionGrant: z.object({ interactionId: z.string().min(1) }).optional(),
  /** 最近工具转换的关联，供草稿定向同步；不新增可见历史事件。 */
  planTransition: z
    .object({
      toolCallId: z.string(),
      planEnabled: z.boolean(),
    })
    .optional(),
  // ACP 会话后端标识与生效模型（docs/acp-agent-backend.md §16）：仅 ACP 会话携带。
  // additive 可选字段，旧快照/旧发送端解析不受影响；会话态 composer 据此渲染
  // 只读后端标识与 ACP 模型选择器，不再回落原生模型簇。
  agentBackend: z
    .object({
      // 旧 Host 不注入注册表 id：缺席时会话态仅展示名称，不提供模型切换（fail-closed）。
      id: z.string().min(1).max(64).optional(),
      name: z.string().max(120).optional(),
      modelId: z.string().min(1).max(256).optional(),
      // ACP configOptions 链路（§18）：思考/模式选择器与 Kimi 模型回退的投影事实。
      configOptions: z.array(acpBackendConfigOptionSchema).max(32).optional(),
      availableModes: z
        .array(z.object({ id: z.string().max(64), name: z.string().max(120) }))
        .max(32)
        .optional(),
      modeId: z.string().max(64).optional(),
      reasoningEffort: z.string().max(32).optional(),
      thoughtLevel: z.string().max(32).optional(),
      effortLevels: z.array(z.string().max(32)).max(16).optional(),
    })
    .optional(),
});
export type SessionConfigState = z.infer<typeof sessionConfigStateSchema>;

export const sessionModelTransitionSchema = z.object({
  eventId: z.string().min(1),
  origin: z.literal("registryFallback"),
  from: z.object({
    provider: z.string(),
    model: z.string(),
  }),
  to: z.object({
    provider: z.string(),
    model: z.string(),
  }),
});
export type SessionModelTransition = z.infer<typeof sessionModelTransitionSchema>;
