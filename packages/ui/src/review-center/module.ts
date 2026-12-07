/**
 * review-center 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const reviewCenterModule = {
  id: "review-center",
  requires: ["services", "shared", "ui", "git-action-menu", "acp-composer-model"],
  provides: ["review-center"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
