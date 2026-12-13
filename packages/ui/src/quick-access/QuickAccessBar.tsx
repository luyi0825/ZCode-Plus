import { GripVerticalIcon, LayoutGridIcon, Settings2Icon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  TID_QUICK_ACCESS_BAR,
  TID_QUICK_ACCESS_EDIT,
  TID_QUICK_ACCESS_MORE,
} from "@zcode/shared/test-ids";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";
import { selectQuickAccessIds, useQuickAccessStore } from "@/quick-access/quickAccessStore.js";
import { getQuickAccessCatalogItem } from "@/quick-access/quickAccessCatalog.js";
import type { QuickAccessActions } from "@/quick-access/contract.js";
import { QuickAccessEditSheet } from "@/quick-access/QuickAccessEditSheet.js";

/** 布标默认落位：主区右上（顶栏右缘内缩），拖动后按保存位置显示。 */
const DEFAULT_RIGHT_INSET_PX = 16;
const DEFAULT_TOP_PX = 8;
/** 拖动位移超过该像素才算拖拽，否则视为点击展开/收起。 */
const DRAG_THRESHOLD_PX = 4;
const POSITION_STORAGE_KEY = "zcode-quick-access-position:v1";

interface FloatPosition {
  /** 相对主列容器左上角的像素坐标 */
  x: number;
  y: number;
}

function loadPosition(): FloatPosition | null {
  const raw = readSafeLocalStorage(POSITION_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FloatPosition>;
    const { x, y } = parsed;
    if (
      typeof x === "number" &&
      typeof y === "number" &&
      Number.isFinite(x) &&
      Number.isFinite(y)
    ) {
      return { x, y };
    }
    return null;
  } catch {
    return null;
  }
}

/** 把左上角坐标钳制回容器可视范围（模块级纯函数，避免进 effect 依赖数组） */
function clampPosition(
  parent: { clientWidth: number; clientHeight: number },
  x: number,
  y: number,
  width: number,
  height: number,
): FloatPosition {
  return {
    x: Math.min(Math.max(0, x), Math.max(0, parent.clientWidth - width)),
    y: Math.min(Math.max(0, y), Math.max(0, parent.clientHeight - height)),
  };
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  moved: boolean;
}

/**
 * 悬浮快捷菜单：收起态是一枚可拖动的「布标」，点击在原地展开成面板（float 项图标 + 编辑入口）。
 * 挂在 Shell 根容器（DesktopTopOverlay 同级），可在整个窗口范围内拖动；
 * Windows/Linux 顶部是标题栏拖拽区，容器必须 no-drag（与 DesktopTopOverlay 同源约束）。
 * 点击与拖拽靠位移阈值区分；位置持久化，容器缩小（开侧面板/改窗口尺寸）时自动收回可视区。
 */
export function QuickAccessBar({ actions }: { actions: QuickAccessActions }) {
  const { intl } = useZCodeIntl();
  // 订阅 entries 引用再派生：selector 直接返回新数组会触发 Zustand v5 快照比较死循环
  const entries = useQuickAccessStore((state) => state.entries);
  const [position, setPosition] = useState<FloatPosition | null>(loadPosition);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const dragState = useRef<DragState | null>(null);
  const floatIds = selectQuickAccessIds(entries, "float");
  const moreLabel = intl.formatMessage({ id: "quickAccess.more" });

  // 展开态面板比布标宽：展开或重挂载时用真实尺寸把位置收回容器内（也兜住窗口缩小后的旧坐标）
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const parent = wrapper?.parentElement;
    if (!wrapper || !parent) return;
    setPosition((prev) => {
      const base = prev ?? {
        x: parent.clientWidth - wrapper.offsetWidth - DEFAULT_RIGHT_INSET_PX,
        y: DEFAULT_TOP_PX,
      };
      const next = clampPosition(parent, base.x, base.y, wrapper.offsetWidth, wrapper.offsetHeight);
      if (prev && next.x === prev.x && next.y === prev.y) return prev;
      writeSafeLocalStorage(POSITION_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, [expanded]);

  // 点击外部收起
  useEffect(() => {
    if (!expanded) return;
    const onDocumentPointerDown = (event: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setExpanded(false);
        setEditing(false);
      }
    };
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    return () => document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  }, [expanded]);

  // 容器尺寸变化（开侧面板、改窗口大小）时把布标收回可视区：
  // 布标超出定位容器可视范围会被 overflow 裁掉，表现为「布标不见了」。
  useEffect(() => {
    const parent = wrapperRef.current?.parentElement;
    if (!parent) return;
    const reposition = () => {
      const wrapper = wrapperRef.current;
      if (!wrapper) return;
      setPosition((prev) => {
        if (!prev) return prev;
        const next = clampPosition(
          parent,
          prev.x,
          prev.y,
          wrapper.offsetWidth,
          wrapper.offsetHeight,
        );
        if (next.x === prev.x && next.y === prev.y) return prev;
        writeSafeLocalStorage(POSITION_STORAGE_KEY, JSON.stringify(next));
        return next;
      });
    };
    const observer = new ResizeObserver(reposition);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // 展开态里拖拽交给内容滚动/点击，只有收起布标可拖
    if (expanded) return;
    const wrapper = wrapperRef.current;
    const parent = wrapper?.parentElement;
    if (!wrapper || !parent) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = wrapper.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    dragState.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left - parentRect.left,
      originY: rect.top - parentRect.top,
      moved: false,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragState.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    const wrapper = wrapperRef.current;
    const parent = wrapper?.parentElement;
    if (!wrapper || !parent) return;
    const next = clampPosition(
      parent,
      drag.originX + dx,
      drag.originY + dy,
      wrapper.offsetWidth,
      wrapper.offsetHeight,
    );
    writeSafeLocalStorage(POSITION_STORAGE_KEY, JSON.stringify(next));
    setPosition(next);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragState.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragState.current = null;
    if (!drag.moved) setExpanded((value) => !value);
  };

  return (
    <div
      ref={wrapperRef}
      data-testid={TID_QUICK_ACCESS_BAR}
      className="absolute z-20 [app-region:no-drag]"
      style={
        position
          ? { left: position.x, top: position.y }
          : { top: DEFAULT_TOP_PX, right: DEFAULT_RIGHT_INSET_PX }
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      {expanded ? (
        <div
          className={cn(
            "touch-none rounded-xl border border-popover-border bg-popover p-1 shadow-md",
            editing ? "w-80 max-h-96 overflow-y-auto" : "w-60",
          )}
        >
          {editing ? (
            <QuickAccessEditSheet
              onDone={() => {
                setEditing(false);
                setExpanded(false);
              }}
            />
          ) : (
            <>
              {/* 图标 + 小字标签：纯图标网格没有菜单语义，是「说不上来的差」的主因 */}
              <div className="grid grid-cols-4 gap-0.5">
                {floatIds.map((id) => {
                  const action = actions[id];
                  const catalogItem = getQuickAccessCatalogItem(id);
                  if (!action || !catalogItem) return null;
                  const Icon = catalogItem.icon;
                  const label = intl.formatMessage({ id: catalogItem.labelId });
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-label={label}
                      aria-pressed={action.active ?? false}
                      data-testid={catalogItem.testId}
                      className={cn(
                        "flex h-14 w-full flex-col items-center justify-center gap-1 rounded-lg px-1 hover:bg-menu-hover",
                        action.active && "bg-selected",
                      )}
                      onClick={() => {
                        action.onActivate();
                        setExpanded(false);
                      }}
                    >
                      <Icon
                        aria-hidden="true"
                        className={cn(
                          "size-4",
                          action.active ? "text-foreground" : "text-foreground-subtle",
                        )}
                      />
                      <span className="w-full truncate text-center text-ui-xs text-foreground-subtle">
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
              {floatIds.length > 0 ? <div className="my-1 h-px bg-border" /> : null}
              <button
                type="button"
                data-testid={TID_QUICK_ACCESS_EDIT}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-ui-base text-foreground-subtle hover:bg-menu-hover hover:text-foreground"
                onClick={() => setEditing(true)}
              >
                <Settings2Icon aria-hidden="true" className="size-3.5" />
                {intl.formatMessage({ id: "quickAccess.edit" })}
              </button>
            </>
          )}
        </div>
      ) : (
        <button
          type="button"
          data-testid={TID_QUICK_ACCESS_MORE}
          aria-label={moreLabel}
          aria-expanded={expanded}
          className="group relative flex h-7 w-7 touch-none items-center justify-center rounded-lg border border-border bg-popover shadow-sm transition-colors hover:border-border-hover hover:bg-menu-hover"
        >
          {/* 平时显示菜单语义的图标，悬停才露出拖拽把手：布标要一眼能认出是入口 */}
          <LayoutGridIcon
            aria-hidden="true"
            className="size-4 text-foreground-subtle transition-opacity group-hover:opacity-0"
          />
          <GripVerticalIcon
            aria-hidden="true"
            className="absolute inset-0 m-auto size-3.5 text-foreground-subtle opacity-0 transition-opacity group-hover:opacity-100"
          />
        </button>
      )}
    </div>
  );
}
