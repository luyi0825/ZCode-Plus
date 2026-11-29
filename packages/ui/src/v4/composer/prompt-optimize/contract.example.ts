/**
 * prompt-optimize 标准用法：Composer 在自己的组件内调用 useComposerPromptOptimization，
 * 把返回值交给 PromptOptimizeButton。示例只描述数据形状，不在普通函数里调用 hook。
 */
import type {
  ComposerPromptOptimization,
  ComposerPromptOptimizationOptions,
} from "./contract.js";

export interface PromptOptimizationExample {
  /** Composer 提供的正文、模型与 Host 信息。 */
  options: ComposerPromptOptimizationOptions;
  /** hook 返回的稳定切片，直接传给 PromptOptimizeButton。 */
  optimization: ComposerPromptOptimization;
}
