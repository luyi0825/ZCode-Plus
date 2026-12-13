import { memo } from "react";
import type { ProjectSidebarProps } from "@/project-sidebar/contract.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { WebRemoteControlDeviceHeader } from "@/web-remote-control/WebRemoteControlDeviceHeader.js";
import { NavPrimarySlot } from "@/extension-slots/index.js";
import {
  getQuickAccessCatalogItem,
  selectQuickAccessIds,
  useQuickAccessStore,
} from "@/quick-access/index.js";

/** 顶部导航只展示 Shell 的选中状态，路由仍由 Shell 唯一持有。 */
// 展开偏好会更新侧栏父组件；导航按原 props 和稳定命令隔离，避免无关菜单跟随渲染。
export const ProjectSidebarNavigation = memo(function ProjectSidebarNavigation({
  props,
}: {
  props: Pick<
    ProjectSidebarProps,
    | "isWebRemoteControl"
    | "onOpenAutomations"
    | "automationsActive"
    | "onOpenReview"
    | "reviewActive"
    | "onOpenTaskStatus"
    | "taskStatusActive"
    | "webRemoteControlWorkspaceSwitcher"
    | "navPrimarySlot"
    | "workspacePath"
    | "workspaceIdentity"
    | "workspaceRemoteSessionId"
    | "quickAccessActions"
  >;
}) {
  const { intl } = useZCodeIntl();
  const deviceNavigation = props.webRemoteControlWorkspaceSwitcher?.deviceNavigation;
  // 2026-12-13：静态三行（审查/自动化/任务状态）换成侧栏顶部动态区（docs/ui/quick-access-menu.md），
  // 成员与悬浮快捷区互斥、由 quickAccessStore 唯一所有；旧入口 test-id 跟随菜单项渲染位置。
  // Bug 修复：selector 不能直接用 selectQuickAccessIds——它每次返回新数组，Zustand v5 底层
  // useSyncExternalStore 按引用比较快照，挂载即「Maximum update depth exceeded」死循环。
  // 与 QuickAccessBar 同款：先订阅 entries 引用，派生在渲染期做。
  const entries = useQuickAccessStore((state) => state.entries);
  const sidebarZoneCollapsed = useQuickAccessStore((state) => state.sidebarZoneCollapsed);
  const sidebarIds = selectQuickAccessIds(entries, "sidebar");
  // 2026-12-14：收起=侧栏零占位（组头/行都不渲染），显示开关在悬浮面板的编辑清单「常用」行。
  const showSideZone = !props.isWebRemoteControl && !sidebarZoneCollapsed && sidebarIds.length > 0;
  return (
    <div
      data-testid="sidebar-primary-navigation"
      className={`flex flex-col gap-1 px-2 py-3 ${props.isWebRemoteControl && !deviceNavigation ? "max-md:pt-11" : ""}`}
    >
      {/* Relay V2 远控：当前电脑是项目与任务的上一级，放在导航首行；手机端占用原顶部留白。 */}
      {deviceNavigation ? <WebRemoteControlDeviceHeader navigation={deviceNavigation} /> : null}
      {showSideZone
        ? sidebarIds.map((id) => {
            const action = props.quickAccessActions?.[id];
            const catalogItem = getQuickAccessCatalogItem(id);
            if (!action || !catalogItem) return null;
            const Icon = catalogItem.icon;
            const active = action.active ?? false;
            return (
              <Button
                key={id}
                variant="ghost"
                size="lg"
                className={`w-full justify-start gap-2 ${active ? "bg-selected text-foreground" : ""}`}
                aria-pressed={active}
                data-testid={catalogItem.testId}
                onClick={action.onActivate}
              >
                <Icon className="size-4" />
                {intl.formatMessage({ id: catalogItem.labelId })}
              </Button>
            );
          })
        : null}
      {/* 扩展导航条目（nav.primary）：手机远控下隐藏；逻辑都在 extension-slots。 */}
      {!props.isWebRemoteControl && props.navPrimarySlot ? (
        <NavPrimarySlot
          workspacePath={props.workspacePath}
          {...(props.workspaceIdentity ? { workspaceIdentity: props.workspaceIdentity } : {})}
          {...(props.workspaceRemoteSessionId
            ? { workspaceRemoteSessionId: props.workspaceRemoteSessionId }
            : {})}
          {...props.navPrimarySlot}
        />
      ) : null}
    </div>
  );
});
