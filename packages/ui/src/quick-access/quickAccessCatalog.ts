import {
  BotIcon,
  CalendarClockIcon,
  CommandIcon,
  FileSearchIcon,
  ListChecksIcon,
  MessageCirclePlusIcon,
  PanelRightIcon,
  SquareTerminalIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { TID_AUTOMATIONS_OPEN } from "@zcode/shared/test-ids";
import {
  SETTINGS_SECTION_GROUPS,
  SETTINGS_SECTIONS,
  type SettingsSectionGroupId,
  type SettingsSectionId,
} from "@/settings/settingsPageConfig.js";
import type { QuickAccessItemId } from "@/quick-access/quickAccessStore.js";

/** 常用菜单候选目录（见 docs/ui/quick-access-menu.md）；图标与文案只在这里定义一份。 */
export interface QuickAccessCatalogItem {
  id: QuickAccessItemId;
  icon: LucideIcon;
  /** 菜单名 i18n key；尽量复用各功能既有的导航文案 */
  labelId: string;
  /** 旧侧栏入口沿用同一 test-id，E2E 定位器不随渲染位置变化 */
  testId?: string;
}

export const QUICK_ACCESS_CATALOG: QuickAccessCatalogItem[] = [
  {
    id: "review",
    icon: FileSearchIcon,
    labelId: "reviewCenter.nav",
    testId: "review-center-sidebar-open",
  },
  {
    id: "automations",
    icon: CalendarClockIcon,
    labelId: "workspace.openScheduledSettings",
    testId: TID_AUTOMATIONS_OPEN,
  },
  {
    id: "taskStatus",
    icon: ListChecksIcon,
    labelId: "taskLifecycle.nav",
    testId: "task-status-sidebar-open",
  },
  { id: "agentBot", icon: BotIcon, labelId: "agentBot.manage.title" },
  { id: "newTask", icon: MessageCirclePlusIcon, labelId: "sidebar.newTask" },
  { id: "commandCenter", icon: CommandIcon, labelId: "commandCenter.open" },
  { id: "terminal", icon: SquareTerminalIcon, labelId: "quickAccess.item.terminal" },
  { id: "sidePane", icon: PanelRightIcon, labelId: "quickAccess.item.sidePane" },
];

/**
 * 设置分区候选：跟随设置页菜单（settingsPageConfig）生成，`settings:<分区id>`，
 * 深链 = 写入 pending 分区 + 打开设置 tab（设置页挂载时消费 pending，与「使用统计」等入口同一机制）。
 */
export interface QuickAccessSettingsSectionItem {
  id: `settings:${SettingsSectionId}`;
  icon: LucideIcon;
  labelId: string;
  /** 设置页菜单分组 id，编辑清单按它分组展示 */
  groupId: SettingsSectionGroupId;
  /** 分区候选暂无 test-id 契约；与功能候选的联合类型对齐 */
  testId?: string;
}

export const QUICK_ACCESS_SETTINGS_SECTION_ITEMS: QuickAccessSettingsSectionItem[] =
  SETTINGS_SECTIONS.map((section) => ({
    id: `settings:${section.id}`,
    icon: section.icon as LucideIcon,
    labelId: section.titleId,
    groupId: section.groupId,
  }));

/** 编辑清单的候选分组：应用功能 + 设置页菜单自身的三组（标题复用设置页文案） */
export const QUICK_ACCESS_CANDIDATE_GROUPS: {
  id: string;
  labelId: string;
  itemIds: QuickAccessItemId[];
}[] = [
  {
    id: "app",
    labelId: "quickAccess.group.app",
    itemIds: QUICK_ACCESS_CATALOG.map((item) => item.id),
  },
  ...SETTINGS_SECTION_GROUPS.map((group) => ({
    id: group.id,
    labelId: group.titleId,
    itemIds: QUICK_ACCESS_SETTINGS_SECTION_ITEMS.filter((item) => item.groupId === group.id).map(
      (item) => item.id,
    ),
  })),
];

const CATALOG_BY_ID = new Map<
  QuickAccessItemId,
  QuickAccessCatalogItem | QuickAccessSettingsSectionItem
>([...QUICK_ACCESS_CATALOG, ...QUICK_ACCESS_SETTINGS_SECTION_ITEMS].map((item) => [item.id, item]));

export function getQuickAccessCatalogItem(
  id: QuickAccessItemId,
): QuickAccessCatalogItem | QuickAccessSettingsSectionItem | undefined {
  return CATALOG_BY_ID.get(id);
}

/** 一项菜单的激活动作与当前激活态，由 Shell 组装注入 */
export interface QuickAccessAction {
  /** 点击该项时执行；路由/开关语义由 Shell 持有 */
  onActivate: () => void;
  /** 该功能当前是否处于打开状态（仅影响选中标记） */
  active?: boolean;
}

export type QuickAccessActions = Partial<Record<QuickAccessItemId, QuickAccessAction>>;
