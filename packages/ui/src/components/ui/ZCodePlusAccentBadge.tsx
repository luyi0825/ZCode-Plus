import { cn } from "@/components/lib/utils.js";

/**
 * Plus 系身份的加号角标：叠在 Z logo 右上角，与安装包图标（build/plus）同一套视觉。
 * 尺寸与偏移由调用方按容器比例给出，保证标题栏小图标与启动页大图标都对齐。
 */
export function ZCodePlusAccentBadge({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 10 10" aria-hidden="true" className={cn("pointer-events-none absolute", className)}>
      <rect x="0.4" y="3.3" width="9.2" height="3.4" rx="1.2" fill="#29C8F0" />
      <rect x="3.3" y="0.4" width="3.4" height="9.2" rx="1.2" fill="#29C8F0" />
    </svg>
  );
}
