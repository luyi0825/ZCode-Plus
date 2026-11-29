/**
 * prompt-optimize 模块清单（architecture-governance managed 模块）。
 * 层：contract < domain（指令构建/清洗/可用性纯函数）< ui（状态机 hook 与按钮）。
 * 修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const promptOptimizeModule = {
  id: "prompt-optimize",
  requires: ["services", "shared", "ui"],
  provides: ["prompt-optimize"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
