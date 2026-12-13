import { create } from "zustand";
import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";

/** 常用菜单的三个归属区：侧栏顶部动态区 / 主区顶栏悬浮快捷区 / 不显示（docs/ui/quick-access-menu.md）。 */
export type QuickAccessZone = "sidebar" | "float" | "hidden";

/** 应用功能候选（固定清单）；设置分区候选按 `settings:<SettingsSectionId>` 生成，跟随 settingsPageConfig。 */
export type QuickAccessItemId = BuiltinQuickAccessItemId | `settings:${string}`;

export type BuiltinQuickAccessItemId =
  | "review"
  | "automations"
  | "taskStatus"
  | "agentBot"
  | "newTask"
  | "commandCenter"
  | "terminal"
  | "sidePane";

export interface QuickAccessEntry {
  /** 候选菜单 id，见 spec 候选清单 */
  id: QuickAccessItemId;
  /** 当前归属区 */
  zone: QuickAccessZone;
}

interface QuickAccessState {
  /** 数组顺序即各 zone 内的显示顺序（按 zone 过滤后保持相对顺序） */
  entries: QuickAccessEntry[];
  /** 侧栏动态区是否被用户收起：收起=侧栏零占位（整组不渲染），开关在编辑清单「常用」行 */
  sidebarZoneCollapsed: boolean;
  /** 切换归属：移入目标 zone 末尾；互斥由这一处保证，UI 层不去重 */
  setZone: (id: QuickAccessItemId, zone: QuickAccessZone) => void;
  /** 同一 zone 内上移/下移 */
  moveWithinZone: (id: QuickAccessItemId, dir: "up" | "down") => void;
  /** 侧栏动态区收起/展开切换（持久化） */
  toggleSidebarZoneCollapsed: () => void;
  reset: () => void;
}

const STORAGE_KEY = "zcode-quick-access-preferences:v1";
const SIDE_ZONE_COLLAPSED_KEY = "zcode-quick-access-sidebar-collapsed:v1";

export const DEFAULT_QUICK_ACCESS_ENTRIES: QuickAccessEntry[] = [
  { id: "review", zone: "float" },
  { id: "automations", zone: "float" },
  { id: "taskStatus", zone: "float" },
  { id: "agentBot", zone: "hidden" },
  { id: "newTask", zone: "hidden" },
  { id: "commandCenter", zone: "hidden" },
  { id: "terminal", zone: "hidden" },
  { id: "sidePane", zone: "hidden" },
];

const KNOWN_IDS = new Set(
  DEFAULT_QUICK_ACCESS_ENTRIES.map((entry) => entry.id as BuiltinQuickAccessItemId),
);
const KNOWN_ZONES = new Set<QuickAccessZone>(["sidebar", "float", "hidden"]);

function isQuickAccessEntry(value: unknown): value is QuickAccessEntry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<QuickAccessEntry>;
  const id = candidate.id;
  return (
    typeof id === "string" &&
    // settings:<分区> 候选由目录动态生成，不进 KNOWN_IDS，按前缀校验
    (KNOWN_IDS.has(id as BuiltinQuickAccessItemId) || id.startsWith("settings:")) &&
    typeof candidate.zone === "string" &&
    KNOWN_ZONES.has(candidate.zone as QuickAccessZone)
  );
}

function normalizeEntries(value: unknown): QuickAccessEntry[] | null {
  if (!Array.isArray(value)) return null;
  // 去重保序；持久化数据里缺的新增 id 补默认值，保证升级后菜单不丢
  const seen = new Set<QuickAccessItemId>();
  const entries: QuickAccessEntry[] = [];
  for (const item of value) {
    if (!isQuickAccessEntry(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    entries.push(item);
  }
  if (entries.length === 0) return null;
  for (const fallback of DEFAULT_QUICK_ACCESS_ENTRIES) {
    if (!seen.has(fallback.id)) entries.push(fallback);
  }
  return entries;
}

function loadPersistedEntries(): QuickAccessEntry[] {
  const raw = readSafeLocalStorage(STORAGE_KEY);
  if (!raw) return DEFAULT_QUICK_ACCESS_ENTRIES;
  try {
    return normalizeEntries(JSON.parse(raw)) ?? DEFAULT_QUICK_ACCESS_ENTRIES;
  } catch {
    return DEFAULT_QUICK_ACCESS_ENTRIES;
  }
}

function persistEntries(entries: QuickAccessEntry[]): void {
  writeSafeLocalStorage(STORAGE_KEY, JSON.stringify(entries));
}

export const useQuickAccessStore = create<QuickAccessState>((set, get) => ({
  entries: loadPersistedEntries(),
  sidebarZoneCollapsed: readSafeLocalStorage(SIDE_ZONE_COLLAPSED_KEY) === "1",
  setZone: (id, zone) => {
    const entries = [...get().entries];
    const index = entries.findIndex((entry) => entry.id === id);
    if (index >= 0) {
      const moved = entries[index];
      if (!moved) return;
      // 摘除再追加到末尾：等于移入目标 zone 的最后一位
      entries.splice(index, 1);
      entries.push({ id: moved.id, zone });
    } else {
      // 修复：设置分区等目录候选未落盘时，首次归属=追加到该区末尾；此前静默 return 导致选不上、排不了
      entries.push({ id, zone });
    }
    persistEntries(entries);
    set({ entries });
  },
  moveWithinZone: (id, dir) => {
    const entries = [...get().entries];
    const current = entries.find((entry) => entry.id === id);
    if (!current) return;
    const currentIndex = entries.indexOf(current);
    // 找到同 zone 的相邻项，与它在全局数组里交换位置即完成组内排序
    const zoneIndexes = entries
      .map((entry, index) => (entry.zone === current.zone ? index : -1))
      .filter((index) => index >= 0);
    const pos = zoneIndexes.indexOf(currentIndex);
    const neighborIndex = zoneIndexes[dir === "up" ? pos - 1 : pos + 1];
    if (neighborIndex === undefined) return;
    const neighbor = entries[neighborIndex];
    if (!neighbor) return;
    entries[currentIndex] = neighbor;
    entries[neighborIndex] = current;
    persistEntries(entries);
    set({ entries });
  },
  toggleSidebarZoneCollapsed: () => {
    const next = !get().sidebarZoneCollapsed;
    writeSafeLocalStorage(SIDE_ZONE_COLLAPSED_KEY, next ? "1" : "0");
    set({ sidebarZoneCollapsed: next });
  },
  reset: () => {
    persistEntries(DEFAULT_QUICK_ACCESS_ENTRIES);
    set({ entries: DEFAULT_QUICK_ACCESS_ENTRIES });
  },
}));

/** 按 zone 过滤出有序 id 列表 */
export function selectQuickAccessIds(
  entries: QuickAccessEntry[],
  zone: QuickAccessZone,
): QuickAccessItemId[] {
  return entries.filter((entry) => entry.zone === zone).map((entry) => entry.id);
}
