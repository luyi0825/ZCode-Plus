import { useEffect, useState } from "react";
import type { ModelSelection } from "@zcode/shared";
import type { IServiceAccessor } from "@zcode/services";
import { usePlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";

/**
 * 读取当前 Host 设置里的提示词优化模型（docs/ui/composer-prompt-optimize.md）。
 * Composer 可能在没有 ServiceProvider 的宿主中渲染，因此不能用会抛错的 useServices；
 * services 为空时视为未配置，按输入框当前模型回退。
 */
export function useConfiguredPromptOptimizationModel(
  services: Pick<IServiceAccessor, "settingService"> | null,
): ModelSelection | undefined {
  const platform = usePlatform();
  const [configured, setConfigured] = useState<ModelSelection | undefined>(undefined);

  useEffect(() => {
    if (!services) {
      setConfigured(undefined);
      return;
    }
    let disposed = false;
    const read = () => {
      void services.settingService.get().then(
        (settings) => {
          if (!disposed) setConfigured(settings.promptOptimizationModelSelection);
        },
        (error: unknown) => {
          // 设置读取失败不阻断输入框：按未配置处理，优化回退到当前模型。
          logger.warn("[prompt-optimize] read settings failed", error);
        },
      );
    };
    read();
    const unsubscribe = platform.onSettingsChanged?.(read);
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [services, platform]);

  return configured;
}
