import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast as showToast } from "@/components/ui/toast.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type {
  ComposerPromptOptimization,
  ComposerPromptOptimizationOptions,
  PromptOptimizationStatus,
} from "../contract.js";
import {
  buildPromptOptimizationPrompt,
  resolvePromptOptimizationAvailability,
  resolvePromptOptimizationSelection,
  sanitizeOptimizedPrompt,
} from "../domain/promptOptimize.js";
import { useConfiguredPromptOptimizationModel } from "./useConfiguredPromptOptimizationModel.js";

const OPTIMIZATION_TIMEOUT_MS = 60_000;

interface OptimizationUndoEntry {
  before: string;
  after: string;
}

/**
 * 提示词优化状态机：空闲/请求中、取消、撤销、revision 防覆盖。
 * 正文与草稿仍由 Composer 持有；本 hook 只持有本次请求的临时状态
 * （docs/ui/composer-prompt-optimize.md）。
 */
export function useComposerPromptOptimization(
  options: ComposerPromptOptimizationOptions,
): ComposerPromptOptimization {
  const { intl } = useZCodeIntl();
  const [status, setStatus] = useState<PromptOptimizationStatus>("idle");
  const [canUndo, setCanUndo] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const requestRef = useRef<{ operationId: string; revision: number } | null>(null);
  const undoRef = useRef<OptimizationUndoEntry | null>(null);
  /** 用户主动取消的请求：迟到失败不再弹错误。 */
  const cancelledRef = useRef<Set<string>>(new Set());

  const clearUndo = useCallback(() => {
    undoRef.current = null;
    setCanUndo(false);
  }, []);

  const cancelRequest = useCallback(
    (notify: boolean) => {
      const request = requestRef.current;
      requestRef.current = null;
      if (request) {
        cancelledRef.current.add(request.operationId);
        const current = optionsRef.current;
        void current.agentService
          ?.cancelWorkspaceGenerateText({
            workspacePath: current.workspacePath,
            ...(current.workspaceIdentity
              ? { workspaceIdentity: current.workspaceIdentity }
              : {}),
            operationId: request.operationId,
          })
          .catch((error: unknown) => {
            // 取消是 best-effort 控制面操作；CLI 可能已自行结束请求。
            logger.debug("[prompt-optimize] cancel request failed", error);
          });
      }
      setStatus("idle");
      if (notify && request) {
        showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.cancelled" }));
      }
    },
    [intl],
  );

  const undo = useCallback(() => {
    const entry = undoRef.current;
    if (!entry) return;
    const current = optionsRef.current;
    // 正文已被用户改过：撤销会覆盖新输入，直接放弃并清理记录。
    if (current.draft.getText() !== entry.after) {
      clearUndo();
      return;
    }
    current.draft.replaceText(entry.before);
    clearUndo();
    showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.undone" }));
  }, [clearUndo, intl]);

  // scope 切换或卸载：取消未完成请求并丢弃撤销记录，禁止跨草稿回写。
  useEffect(() => {
    return () => {
      cancelRequest(false);
      clearUndo();
    };
  }, [options.scopeKey, cancelRequest, clearUndo]);

  const configuredModelSelection = useConfiguredPromptOptimizationModel(options.services);

  const selection = useMemo(
    () =>
      resolvePromptOptimizationSelection({
        configured: configuredModelSelection,
        current: options.currentModelSelection,
        isSelectable: options.isModelSelectable,
      }),
    [configuredModelSelection, options.currentModelSelection, options.isModelSelectable],
  );

  const unavailableReason = useMemo(
    () =>
      resolvePromptOptimizationAvailability({
        hasText: options.draft.hasText,
        hasStructuredContext: options.draft.hasStructuredContext,
        disabled: options.disabled,
        hasModelSelection: selection !== null,
      }),
    [options.draft.hasText, options.draft.hasStructuredContext, options.disabled, selection],
  );

  const run = useCallback(() => {
    const current = optionsRef.current;
    if (requestRef.current) return;
    // 空正文点击只提示、不发起请求：按钮对 empty 不使用原生 disabled，
    // 否则浏览器会吞掉点击，用户看不到「请先输入提示词」的反馈。
    if (unavailableReason === "empty") {
      showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.unavailable.empty" }), {
        dedupeKey: "composer.promptOptimize.empty",
      });
      return;
    }
    if (unavailableReason !== null) return;
    if (!current.agentService || !selection) {
      showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.modelUnavailable" }));
      return;
    }

    const before = current.draft.getText();
    const revision = current.draft.getRevision();
    const operationId = createOperationId();
    requestRef.current = { operationId, revision };
    cancelledRef.current.delete(operationId);
    setStatus("loading");
    clearUndo();

    void (async () => {
      try {
        const result = await current.agentService!.generateWorkspaceText({
          workspacePath: current.workspacePath,
          ...(current.workspaceIdentity
            ? { workspaceIdentity: current.workspaceIdentity }
            : {}),
          selection,
          prompt: buildPromptOptimizationPrompt(before),
          querySource: "prompt_optimization",
          operationId,
          requestTimeoutMs: OPTIMIZATION_TIMEOUT_MS,
        });
        // 请求期间被取消或被新请求取代：迟到结果直接丢弃。
        if (requestRef.current?.operationId !== operationId) return;

        const optimized = sanitizeOptimizedPrompt(result.text);
        if (optimized.length === 0) {
          showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.failed" }));
          return;
        }
        // 用户已继续输入或切换草稿：禁止覆盖新内容，只提示放弃。
        if (current.draft.getRevision() !== revision) {
          showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.stale" }));
          return;
        }
        current.draft.replaceText(optimized);
        undoRef.current = { before, after: optimized };
        setCanUndo(true);
        showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.success" }), {
          dedupeKey: "composer.promptOptimize",
          actionLabel: intl.formatMessage({ id: "chat.composer.promptOptimize.undo" }),
          onAction: undo,
        });
      } catch {
        // 主动取消的请求不弹失败；其余错误保留原文并给出重试提示。
        if (!cancelledRef.current.has(operationId)) {
          showToast(intl.formatMessage({ id: "chat.composer.promptOptimize.failed" }));
        }
      } finally {
        cancelledRef.current.delete(operationId);
        if (requestRef.current?.operationId === operationId) {
          requestRef.current = null;
          setStatus("idle");
        }
      }
    })();
  }, [unavailableReason, selection, intl, clearUndo, undo]);

  const cancel = useCallback(() => cancelRequest(true), [cancelRequest]);
  // 返回值供 Composer 的 submitControlNode memo 使用，必须按字段稳定，不能每次渲染新建对象。
  return useMemo(
    () => ({ status, unavailableReason, canUndo, run, cancel, undo }),
    [status, unavailableReason, canUndo, run, cancel, undo],
  );
}

function createOperationId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === "function") return randomUUID.call(globalThis.crypto);
  return `prompt-optimize-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
