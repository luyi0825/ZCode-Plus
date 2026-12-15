import { memo } from "react";
import {
  TID_V4_PANE_WORKSPACE_BADGE,
  TID_V4_SESSION_TITLE,
  TID_V4_SPLIT_CLOSE,
} from "@zcode/shared/test-ids";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { runUserAction } from "@/lib/userActionTelemetry.js";

/** 跨 workspace pane 的归属徽标（未来跨 workspace session 的多路径徽标在此扩展）。 */
export interface PaneWorkspaceBadge {
  /** 展示名（workspacePath basename）。 */
  label: string;
  /** 完整路径（tooltip）。 */
  workspacePath: string;
  /** 远程 workspace（SSH/WSL/Docker）标识。 */
  remote: boolean;
}

export interface ConversationHeaderProps {
  /** meta.title；仅作为测试/可观测投影，不渲染占位 header。 */
  title: string;
  /** 关闭本窗格（仅非 primary pane 下发；关 pane ≠ 停 session）。 */
  onClosePane?: () => void;
  /** 跨 workspace pane 的归属徽标（pane workspace ≠ shell 当前 workspace 时下发）。 */
  workspaceBadge?: PaneWorkspaceBadge;
}

/**
 * pane chrome：不占布局高度，只悬浮 workspace 徽标与关闭入口（拆分入口已下线）。
 * 保留 title data 节点，供 E2E 读取投影但不恢复旧横条。
 */
function ConversationHeaderImpl({ title, onClosePane, workspaceBadge }: ConversationHeaderProps) {
  const { intl } = useZCodeIntl();

  // primary pane 的标题由壳层头部负责；分屏 pane 恢复一条常驻标题栏（会话名 + 关闭），
  // 不再只悬浮一个关闭按钮——分屏布局必须能看出每一栏是哪个会话。
  if (!onClosePane) {
    return <span data-testid={TID_V4_SESSION_TITLE} data-title={title} className="sr-only" />;
  }

  return (
    <div
      data-v4-pane-actions="header"
      className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-background px-2.5"
    >
      <span
        data-testid={TID_V4_SESSION_TITLE}
        data-title={title}
        className="min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground"
      >
        {title}
      </span>
      {workspaceBadge ? (
        <span
          data-testid={TID_V4_PANE_WORKSPACE_BADGE}
          data-remote={workspaceBadge.remote ? "true" : "false"}
          title={workspaceBadge.workspacePath}
          className="flex h-5 max-w-[10rem] shrink-0 items-center gap-1 rounded-md border border-border bg-[var(--color-popover)] px-1.5 font-mono text-ui-xs text-foreground-subtle"
        >
          <span className="truncate">{workspaceBadge.label}</span>
          {workspaceBadge.remote ? (
            <span className="shrink-0">{intl.formatMessage({ id: "v4Pane.remote" })}</span>
          ) : null}
        </span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-testid={TID_V4_SPLIT_CLOSE}
        onClick={() =>
          runUserAction({
            input: { featureId: "task.layout", action: "close_pane", trigger: "button" },
            operation: onClosePane,
            completed: { resultSource: "local_commit" },
            failureStage: "pane_close",
          })
        }
        title={intl.formatMessage({ id: "v4Pane.closePaneTitle" })}
        aria-label={intl.formatMessage({ id: "v4Pane.closePane" })}
        className="size-6 shrink-0 text-foreground-subtlest hover:text-foreground"
      >
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}

export const ConversationHeader = memo(ConversationHeaderImpl);
