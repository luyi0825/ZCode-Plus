/**
 * acp-agent-settings 模块清单（architecture-governance managed 模块）。
 * 层：ui。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const acpAgentSettingsModule = {
  id: "acp-agent-settings",
  // services/provider：contract 层收口的 IZCodeAgentService 类型面与原生模型候选补全（§24）。
  // acp-composer-model：默认智能体/提交消息生成复用模型与思考档位探测的公共入口（§15/§18）。
  // rpc：isProxyMethodNotFoundError 旧 Host 版本偏差探测（§24/提交消息配置栏不渲染判定）。
  requires: ["shared", "ui", "acp-composer-model", "services", "provider", "rpc"],
  provides: ["acp-agent-settings"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
