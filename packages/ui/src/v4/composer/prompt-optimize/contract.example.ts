/**
 * prompt-optimize 标准用法：Composer 在底部工具栏渲染按钮，正文读写仍走自己的编辑器 handle；
 * hook 返回的 run/cancel/undo 直接交给 PromptOptimizeButton。
 */
import { useComposerPromptOptimization } from "./ui/useComposerPromptOptimization.js";
import type { ComposerPromptOptimization } from "./contract.js";

export function exampleComposerPromptOptimization(
  options: Parameters<typeof useComposerPromptOptimization>[0],
): ComposerPromptOptimization {
  return useComposerPromptOptimization(options);
}
