/**
 * quick-access 对外契约：调用方要想正确调用就必须知道的一切都写在这里；其余对外不可见。
 * 归属互斥、持久化与排序语义见 docs/ui/quick-access-menu.md；写入持久化在动作内同步完成，调用方无需等待。
 */
import type { QuickAccessItemId, QuickAccessZone } from "@/quick-access/quickAccessStore.js";

export type { QuickAccessItemId, QuickAccessZone };

/** 一项菜单的激活动作与当前激活态，由 Shell 组装注入 */
export interface QuickAccessAction {
  /** 点击该项时执行；路由/开关语义由 Shell 持有 */
  onActivate: () => void;
  /** 该功能当前是否处于打开状态（仅影响选中标记） */
  active?: boolean;
}

/** 候选菜单 id → 动作；缺省项不渲染（如按能力门控的入口） */
export type QuickAccessActions = Partial<Record<QuickAccessItemId, QuickAccessAction>>;
