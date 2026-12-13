import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { cn } from "@/components/lib/utils.js";
import { TID_QUICK_ACCESS_EDIT } from "@zcode/shared/test-ids";
import { useQuickAccessStore } from "@/quick-access/quickAccessStore.js";
import type { QuickAccessItemId, QuickAccessZone } from "@/quick-access/quickAccessStore.js";
import {
  QUICK_ACCESS_CANDIDATE_GROUPS,
  getQuickAccessCatalogItem,
} from "@/quick-access/quickAccessCatalog.js";

const PLACED_ZONES: QuickAccessZone[] = ["sidebar", "float"];

const ZONE_LABEL_IDS: Record<QuickAccessZone, string> = {
  sidebar: "quickAccess.zone.sidebar",
  float: "quickAccess.zone.float",
  hidden: "quickAccess.zone.hidden",
};

/**
 * 编辑常用菜单 v5：已选/添加两区分工（交互原型 qa-v4 定稿）。
 * 已选区 = 侧栏/悬浮两个列表摊开所有已放置项：行上「侧栏/悬浮」开关直接互换归属、
 * ↑↓ 组内排序、✕ 移除回候选；排序只作用于真实存在的数据行。
 * 添加区 = 按菜单分组（应用功能 + 设置页三组）默认收起；行上只有 +悬浮 / +侧栏，已加项显示「已加 → 位置」。
 * 互斥与落盘由 store 的 setZone 保证（未落盘候选首次归属=追加写入）。
 */
export function QuickAccessEditSheet({ onDone }: { onDone?: () => void }) {
  const { intl } = useZCodeIntl();
  const entries = useQuickAccessStore((state) => state.entries);
  const setZone = useQuickAccessStore((state) => state.setZone);
  const moveWithinZone = useQuickAccessStore((state) => state.moveWithinZone);
  const sidebarZoneCollapsed = useQuickAccessStore((state) => state.sidebarZoneCollapsed);
  const toggleSidebarZoneCollapsed = useQuickAccessStore(
    (state) => state.toggleSidebarZoneCollapsed,
  );
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(() => new Set());
  const toggleGroup = (groupId: string) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };
  const entryById = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
  const zoneIdsOf = (zone: QuickAccessZone) =>
    entries.filter((entry) => entry.zone === zone).map((entry) => entry.id);

  const renderPlacedRow = (id: QuickAccessItemId, zone: QuickAccessZone) => {
    const catalogItem = getQuickAccessCatalogItem(id);
    if (!catalogItem) return null;
    const Icon = catalogItem.icon;
    const ids = zoneIdsOf(zone);
    const pos = ids.indexOf(id);
    return (
      <div key={id} className="flex h-8 items-center gap-2 rounded-md px-2 hover:bg-menu-hover">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-foreground-subtle" />
        <span className="min-w-0 flex-1 truncate text-ui-base">
          {intl.formatMessage({ id: catalogItem.labelId })}
        </span>
        {/* 归属互换开关：点另一侧直接移动，免去「先移除再找回添加」 */}
        <div className="flex shrink-0 overflow-hidden rounded-md border border-border">
          {PLACED_ZONES.map((targetZone) => (
            <button
              key={targetZone}
              type="button"
              disabled={targetZone === zone}
              aria-pressed={targetZone === zone}
              className={cn(
                "h-5 px-1.5 text-ui-xs",
                targetZone !== "sidebar" && "border-l border-border",
                targetZone === zone
                  ? "bg-selected text-foreground"
                  : "text-foreground-subtle hover:bg-menu-hover",
              )}
              onClick={() => setZone(id, targetZone)}
            >
              {intl.formatMessage({ id: ZONE_LABEL_IDS[targetZone] })}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={intl.formatMessage({ id: "quickAccess.moveUp" })}
            disabled={pos <= 0}
            onClick={() => moveWithinZone(id, "up")}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={intl.formatMessage({ id: "quickAccess.moveDown" })}
            disabled={pos >= ids.length - 1}
            onClick={() => moveWithinZone(id, "down")}
          >
            <ArrowDownIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={intl.formatMessage({ id: "quickAccess.remove" })}
            onClick={() => setZone(id, "hidden")}
          >
            <XIcon />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col" data-testid={TID_QUICK_ACCESS_EDIT}>
      {PLACED_ZONES.map((zone) => {
        const ids = zoneIdsOf(zone);
        return (
          <div key={zone}>
            <div className="flex items-center justify-between px-2 pt-2 pb-1">
              <span className="text-ui-xs text-foreground-subtlest first:pt-1">
                {zone === "sidebar"
                  ? intl.formatMessage({ id: "quickAccess.sidebarZone" })
                  : intl.formatMessage({ id: ZONE_LABEL_IDS[zone] })}
              </span>
              {/* 侧栏动态区的显示开关：关=侧栏零占位（整组不渲染） */}
              {zone === "sidebar" ? (
                <Switch
                  checked={!sidebarZoneCollapsed}
                  aria-label={intl.formatMessage({ id: "quickAccess.sidebarZone" })}
                  onCheckedChange={toggleSidebarZoneCollapsed}
                />
              ) : null}
            </div>
            {ids.map((id) => renderPlacedRow(id, zone))}
          </div>
        );
      })}
      <div className="my-1 h-px bg-border" />
      {QUICK_ACCESS_CANDIDATE_GROUPS.map((group) => {
        const expanded = expandedGroupIds.has(group.id);
        const placedCount = group.itemIds.filter((id) => entryById.has(id)).length;
        return (
          <div key={group.id}>
            <button
              type="button"
              aria-expanded={expanded}
              className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 hover:bg-menu-hover"
              onClick={() => toggleGroup(group.id)}
            >
              <ChevronRightIcon
                className={cn(
                  "size-3 shrink-0 text-foreground-subtle transition-transform",
                  expanded && "rotate-90",
                )}
              />
              <span className="truncate text-ui-xs font-medium text-foreground-subtle">
                {intl.formatMessage({ id: group.labelId })}
              </span>
              <span className="ml-auto shrink-0 text-ui-xs text-foreground-subtlest">
                {intl.formatMessage({ id: "quickAccess.addedCount" }, { count: placedCount })}
              </span>
            </button>
            {expanded
              ? group.itemIds.map((id) => {
                  const entry = entryById.get(id);
                  const catalogItem = getQuickAccessCatalogItem(id);
                  if (!catalogItem) return null;
                  const Icon = catalogItem.icon;
                  const label = intl.formatMessage({ id: catalogItem.labelId });
                  return (
                    <div
                      key={id}
                      className="flex h-8 items-center gap-2 rounded-md pl-4 pr-2 hover:bg-menu-hover"
                    >
                      <Icon aria-hidden="true" className="size-4 shrink-0 text-foreground-subtle" />
                      <span className="min-w-0 flex-1 truncate text-ui-base">{label}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        {entry ? (
                          <span className="text-ui-xs text-foreground-subtlest">
                            {intl.formatMessage(
                              { id: "quickAccess.addedTo" },
                              { zone: intl.formatMessage({ id: ZONE_LABEL_IDS[entry.zone] }) },
                            )}
                          </span>
                        ) : (
                          <>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => setZone(id, "float")}
                            >
                              + {intl.formatMessage({ id: "quickAccess.zone.float" })}
                            </Button>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => setZone(id, "sidebar")}
                            >
                              + {intl.formatMessage({ id: "quickAccess.zone.sidebar" })}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              : null}
          </div>
        );
      })}
      <div className="mt-1 flex items-center border-t border-border px-2 pt-2 pb-1">
        <span className="text-ui-xs text-foreground-subtlest">
          {intl.formatMessage({ id: "quickAccess.editHint" })}
        </span>
        <Button variant="default" size="sm" className="ml-auto" onClick={onDone}>
          {intl.formatMessage({ id: "quickAccess.done" })}
        </Button>
      </div>
    </div>
  );
}
