import { Sparkles } from "lucide-react";
import { TID_PROMPT_OPTIMIZE } from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import type {
  ComposerPromptOptimization,
  PromptOptimizationUnavailableReason,
} from "../contract.js";

const REASON_MESSAGE_ID: Record<PromptOptimizationUnavailableReason, string> = {
  empty: "chat.composer.promptOptimize.unavailable.empty",
  "structured-context": "chat.composer.promptOptimize.unavailable.structuredContext",
  disabled: "chat.composer.promptOptimize.unavailable.disabled",
  "model-unavailable": "chat.composer.promptOptimize.unavailable.modelUnavailable",
};

/**
 * Composer 底部工具栏的「优化提示词」按钮：纯展示件，状态机在
 * useComposerPromptOptimization；请求中再次点击表示取消。
 */
export function PromptOptimizeButton({
  optimization,
  className,
}: {
  optimization: ComposerPromptOptimization;
  className?: string;
}) {
  const { intl } = useZCodeIntl();
  const busy = optimization.status === "loading";
  const reason = optimization.unavailableReason;
  const actionLabel = intl.formatMessage({ id: "chat.composer.promptOptimize.action" });
  const cancelLabel = intl.formatMessage({ id: "chat.composer.promptOptimize.cancel" });
  const disabledLabel = reason
    ? intl.formatMessage({ id: REASON_MESSAGE_ID[reason] })
    : actionLabel;
  const label = busy ? cancelLabel : disabledLabel;
  // 空正文仍可点击：点击由状态机 toast 提示「请先输入提示词」。
  // 其余不可用原因保留原生 disabled，避免误发起请求。
  const disabled = !busy && reason !== null && reason !== "empty";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn("rounded-full text-foreground-subtle", className)}
      disabled={disabled}
      aria-label={label}
      title={label}
      data-testid={TID_PROMPT_OPTIMIZE}
      data-prompt-optimize-state={busy ? "loading" : "idle"}
      onClick={busy ? optimization.cancel : optimization.run}
    >
      {busy ? <Spinner className="size-4" /> : <Sparkles className="size-4" />}
    </Button>
  );
}
