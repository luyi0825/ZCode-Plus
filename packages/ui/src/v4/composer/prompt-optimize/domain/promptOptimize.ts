/**
 * 提示词优化的纯函数：指令构建、结果清洗、可用性与模型选择解析。
 * 不读写 IO，不依赖 React；见 docs/ui/composer-prompt-optimize.md。
 */
import type { ModelSelection } from "@zcode/shared";
import type { PromptOptimizationUnavailableReason } from "../contract.js";

const OPTIMIZED_PROMPT_MAX_CHARS = 20_000;

/**
 * 优化指令。要求模型只返回改写后的提示词，并保留原意、原语言与用户已写的具体事实；
 * 草稿用分隔标签包裹，避免用户文本被当成指令执行。
 */
export function buildPromptOptimizationPrompt(text: string): string {
  return [
    "Rewrite the user's prompt below so it is clearer, more specific, and directly actionable for an AI coding agent.",
    "",
    "Rules:",
    "- Preserve the user's intent, constraints, and all concrete facts (paths, names, versions, commands).",
    "- Do not invent requirements, files, or context that are not present.",
    "- Make the structure explicit when it helps: goal, context, constraints, and expected result.",
    "- Write the rewritten prompt in the same language as the original prompt.",
    "- Return only the rewritten prompt text. Do not add explanations, headings like 'Optimized prompt', or code fences.",
    "",
    "<original_prompt>",
    text,
    "</original_prompt>",
  ].join("\n");
}

/**
 * 保守清洗模型输出：去首尾空白，去掉包住整段的外层代码围栏。
 * 不改写正文内部结构，也不猜测模型添加的说明文字。
 */
export function sanitizeOptimizedPrompt(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  const fenceMatch = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(trimmed);
  const unwrapped = fenceMatch ? fenceMatch[1]!.trim() : trimmed;
  return unwrapped.slice(0, OPTIMIZED_PROMPT_MAX_CHARS);
}

export interface PromptOptimizationAvailabilityInput {
  hasText: boolean;
  hasStructuredContext: boolean;
  disabled: boolean;
  hasModelSelection: boolean;
}

/** 可用性门禁的唯一判定；返回原因供按钮 tooltip 与测试复用。 */
export function resolvePromptOptimizationAvailability(
  input: PromptOptimizationAvailabilityInput,
): PromptOptimizationUnavailableReason | null {
  if (input.disabled) return "disabled";
  if (!input.hasText) return "empty";
  if (input.hasStructuredContext) return "structured-context";
  if (!input.hasModelSelection) return "model-unavailable";
  return null;
}

/**
 * 模型解析顺序：配置且当前 Registry 可执行 → 输入框当前模型且可执行 → null。
 * 不可执行的配置不能静默降级到无效模型，但可以回退到当前输入框模型。
 */
export function resolvePromptOptimizationSelection(input: {
  configured?: ModelSelection;
  current?: ModelSelection | null;
  isSelectable: (selection: ModelSelection) => boolean;
}): ModelSelection | null {
  if (input.configured && input.isSelectable(input.configured)) return input.configured;
  if (input.current && input.isSelectable(input.current)) return input.current;
  return null;
}
