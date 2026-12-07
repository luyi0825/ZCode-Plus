import { z } from "zod";
import { modelSelectionSchema } from "../model-selection.js";

export const createSessionRequestedConfigSchema = z.object({
  modelSelection: modelSelectionSchema.optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  thought: z.string().optional(),
  followupMode: z.enum(["queue", "guide"]).optional(),
  // Bugfix：createSession.config 表达“请求覆盖字段”，不能复用 snapshot 的
  // sessionConfigStateSchema.partial()；snapshot 为兼容旧快照给 mode 设了 default("build")，
  // 会把“没传 mode”误变成“请求切回 build”，覆盖 workspace 默认 yolo。
  mode: z.string().optional(),
  planEnabled: z.boolean().optional(),
  // 外部 ACP agent 作为完整会话后端（docs/acp-agent-backend.md §4.1）。缺省 = 原生 runtime。
  // 旧 CLI 的 z.object 会静默丢弃该键（fail-closed），Host 必须先确认 runtime capability
  // agentBackendAcp 才允许下发。command 由 Host 受控注册表提供，renderer 只选 id。
  agentBackend: z
    .object({
      kind: z.literal("acp"),
      command: z.string().min(1),
      args: z.array(z.string()).max(64).optional(),
      env: z.record(z.string(), z.string()).optional(),
      displayName: z.string().max(120).optional(),
      // 创建期模型选择（docs/acp-agent-backend.md §15）：Host 从 agentBackendModelId 折叠注入；
      // facade 在 newSession 后一次性 setSessionModel。会话中途切换走 §16 专用通道。
      modelId: z.string().min(1).max(256).optional(),
      // Host 受控注册表 id（§16.2）：随会话持久化并投影到 snapshot，供会话态模型探测定位后端。
      id: z.string().min(1).max(64).optional(),
      // 创建期思考/模式事实（§18/§19）：thoughtLevel 走 configOption；reasoningEffort 走
      // 启动 flag（仅登记 agent）；mode 为 ZCode 词表 id，创建后映射 set_mode。
      thoughtLevel: z.string().min(1).max(32).optional(),
      reasoningEffort: z.string().min(1).max(32).optional(),
      mode: z.string().min(1).max(32).optional(),
    })
    .optional(),
  // renderer 只选注册表 id（docs/acp-agent-backend.md §13.2）；Host 解析成 agentBackend
  // 注入并剥掉本字段。renderer 直传的 agentBackend 会被 Host 无条件剥掉（防命令注入）。
  agentBackendId: z.string().min(1).max(64).optional(),
  // ACP 草稿选定的模型（§15.3）：Host 折叠进 agentBackend.modelId 后剥掉本字段。
  agentBackendModelId: z.string().min(1).max(256).optional(),
  // ACP 草稿思考程度/模式（§18）：Host 折叠进 agentBackend 后剥掉；模式为 ZCode 词表 id。
  agentBackendThoughtLevel: z.string().min(1).max(32).optional(),
  agentBackendMode: z.enum(["build", "plan", "yolo", "guarded", "auto"]).optional(),
});
