// Bot 头像、群头像、彩点与未读点：默认身份色取工作流智能体的固定九色板（按名称散列），不随主题或运行状态变化。
// 用户在「Bot 设置」里选过形象或底色时用选中的值（docs/agent-bot-design.md §3、§8.6）。
import { Users } from "lucide-react";
import type { AgentBotAvatar as AgentBotAvatarChoice } from "@zcode/shared";
import {
  avatarColor,
  WorkflowAgentFace,
} from "@/components/workflow-timeline/WorkflowAgentFace.js";
import { agentBotDefaultFace } from "@/agent-bot/agentBotPresentation.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function AgentBotAvatar({
  name,
  avatar,
  className,
}: {
  name: string;
  /** null / 缺省表示没选过：按名称自动配色，并按名称取一张默认表情脸。 */
  avatar?: AgentBotAvatarChoice | null;
  className?: string;
}) {
  return (
    <WorkflowAgentFace
      avatarIndex={undefined}
      name={name}
      status={undefined}
      idle
      motionPaused
      expression={avatar?.face ?? agentBotDefaultFace(name)}
      color={avatar?.color ?? undefined}
      className={cn("inline-flex size-8 shrink-0", className)}
    />
  );
}

/** 群头像：与 Bot 的表情脸区分开——同色板底色 + 白色「多人」图标，一眼能看出是群。 */
export function AgentBotGroupAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-white",
        className,
      )}
      style={{ backgroundColor: avatarColor(name) }}
    >
      <Users className="size-1/2" />
    </span>
  );
}

/** 未读标记；名称由 aria-label 提供，各处用法一致。 */
export function AgentBotUnreadDot() {
  const { intl } = useZCodeIntl();
  return (
    <span
      role="img"
      aria-label={intl.formatMessage({ id: "agentBot.unread" })}
      className="size-[7px] shrink-0 rounded-full bg-icon-blue"
    />
  );
}
