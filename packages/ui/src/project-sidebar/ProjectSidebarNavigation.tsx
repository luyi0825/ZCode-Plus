import { CalendarClock, FileSearch, ListChecks } from "lucide-react";
import { memo } from "react";
import { TID_AUTOMATIONS_OPEN } from "@zcode/shared/test-ids";
import type { ProjectSidebarProps } from "@/project-sidebar/contract.js";
import { Button } from "@/components/ui/button.js";
import { NewTaskButtonGroup } from "@/NewTaskButtonGroup.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { WebRemoteControlDeviceHeader } from "@/web-remote-control/WebRemoteControlDeviceHeader.js";
import { NavPrimarySlot } from "@/extension-slots/index.js";

/** 顶部导航只展示 Shell 的选中状态，路由仍由 Shell 唯一持有。 */
// 展开偏好会更新侧栏父组件；导航按原 props 和稳定命令隔离，避免无关菜单跟随渲染。
export const ProjectSidebarNavigation = memo(function ProjectSidebarNavigation({
  props,
  onCreate,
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
  >;
  onCreate(): void;
}) {
  const { intl } = useZCodeIntl();
  const deviceNavigation = props.webRemoteControlWorkspaceSwitcher?.deviceNavigation;
  return (
    <div
      data-testid="sidebar-primary-navigation"
      className={`flex flex-col gap-1 px-2 py-3 ${props.isWebRemoteControl && !deviceNavigation ? "max-md:pt-11" : ""}`}
    >
      {/* Relay V2 远控：当前电脑是项目与任务的上一级，放在导航首行；手机端占用原顶部留白。 */}
      {deviceNavigation ? <WebRemoteControlDeviceHeader navigation={deviceNavigation} /> : null}
      <NewTaskButtonGroup onCreateTask={onCreate} />
      {/* 审查中心（docs/git/code-review-menu-design.md §4）：左上角独立入口，不藏进 Git 胶囊菜单。 */}
      {!props.isWebRemoteControl && props.onOpenReview ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.reviewActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.reviewActive ?? false}
          data-testid="review-center-sidebar-open"
          onClick={() => props.onOpenReview?.()}
        >
          <FileSearch className="size-4" />
          {intl.formatMessage({ id: "reviewCenter.nav" })}
        </Button>
      ) : null}
      {/* 2026-11-28：侧边栏「插件市场」按钮移除，插件市场统一经设置页「插件」分区的「浏览插件市场」进入（docs/plugin-capabilities-settings.md 验收 2）。 */}
      {/* 远控主视图会把自动化主视图重置为聊天；入口必须一同隐藏，避免点击无效。 */}
      {!props.isWebRemoteControl && props.onOpenAutomations ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.automationsActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.automationsActive ?? false}
          data-testid={TID_AUTOMATIONS_OPEN}
          // 点击事件不能进入业务导航的可选 automationId 参数。
          onClick={() => props.onOpenAutomations?.()}
        >
          <CalendarClock className="size-4" />
          {intl.formatMessage({ id: "workspace.openScheduledSettings" })}
        </Button>
      ) : null}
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
      {/* 任务状态扩展入口（docs/task-lifecycle/spec.md）：保持在 nav.primary 之后，
          不改动扩展插槽的既有位置；手机远控一同隐藏。 */}
      {!props.isWebRemoteControl && props.onOpenTaskStatus ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.taskStatusActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.taskStatusActive ?? false}
          data-testid="task-status-sidebar-open"
          onClick={() => props.onOpenTaskStatus?.()}
        >
          <ListChecks className="size-4" />
          {intl.formatMessage({ id: "taskLifecycle.nav" })}
        </Button>
      ) : null}
    </div>
  );
});
