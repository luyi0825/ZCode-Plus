// agent-bot 界面公开契约（docs/agent-bot-design.md §8）。
// 业务事实只在 Host 侧 agent-bot 域；界面持有的是本地视图状态（tab 隐藏、分组展开）和一份只读快照。
import type {
  AgentBotChatRecord,
  AgentBotGroupRecord,
  AgentBotListItem,
  AgentBotSettings,
  ZCodeTaskLastMessage,
} from "@zcode/shared";

/** 右侧主区的四个 Agent Bot 视图；当前视图的唯一所有者是 Shell 的 workspaceMainView。 */
export type AgentBotMainView =
  | "agent-bot-manage"
  | "agent-bot-detail"
  | "agent-bot-group"
  | "agent-bot-settings";

const AGENT_BOT_MAIN_VIEWS: readonly AgentBotMainView[] = [
  "agent-bot-manage",
  "agent-bot-detail",
  "agent-bot-group",
  "agent-bot-settings",
];

export function isAgentBotMainView(view: string): view is AgentBotMainView {
  return (AGENT_BOT_MAIN_VIEWS as readonly string[]).includes(view);
}

/** 可绑定的工作区（新建 / 设置 Bot）与可关联的项目（新建群聊）；由宿主的项目目录提供。 */
export interface AgentBotWorkspaceOption {
  workspacePath: string;
  label: string;
  workspaceIdentity?: string;
}

/** 主区四个视图的导航出口。 */
export interface AgentBotViewNavigation {
  onOpenManage(): void;
  onOpenDetail(botId: string): void;
  /** 打开群聊；threadId 缺省为主聊天。 */
  onOpenGroup(groupId: string, threadId?: string): void;
  /** 打开 Bot 设置页（主区）；null 表示新建 Bot。 */
  onOpenSettings(botId: string | null): void;
}

/** 侧栏「Bot 会话」区：点条目打开主聊天 / 最近话题，行尾 chevron 展开子条目，群聊与 Bot 平级。 */
export interface AgentBotSidebarSectionProps {
  /** 每个会话 task 的最后一条消息（Host 权威树提供）；Bot 行显示其中最近的一条。 */
  taskLastMessages?: ReadonlyMap<string, ZCodeTaskLastMessage>;
  /** 主区当前打开的群聊 id；非空时群条目高亮（群聊不属于任何 Bot）。 */
  activeGroupId?: string | null;
  /**
   * 主区当前显示的工作区键；主区不是会话视图时为 null，此时 Bot 行与会话子条目都不亮。
   * 只看 Bot 工作区自己的 activeTaskId 不够：切到别的会话后它还留着，会让那一行一直亮着。
   */
  activeWorkspaceKey?: string | null;
  onOpenManage(): void;
  manageActive: boolean;
  onOpenDetail(botId: string): void;
  /** 打开群聊的某个话题；缺省主聊天。 */
  onOpenGroup(groupId: string, threadId?: string): void;
  /** 右键「Bot 设置…」在主区打开设置页。 */
  onOpenSettings(botId: string | null): void;
}

/** Bot 设置页（主区，新建与编辑共用）；botId 为 null 表示新建。 */
export interface AgentBotSettingsViewProps extends AgentBotViewNavigation {
  botId: string | null;
  workspaceOptions: AgentBotWorkspaceOption[];
  catalogWorkspace: AgentBotWorkspaceOption;
}

export interface AgentBotManageViewProps extends AgentBotViewNavigation {
  workspaceOptions: AgentBotWorkspaceOption[];
}

export interface AgentBotDetailViewProps extends AgentBotViewNavigation {
  botId: string;
}

export interface AgentBotGroupViewProps extends AgentBotViewNavigation {
  groupId: string;
  /** 当前话题；缺省为主聊天。 */
  threadId?: string;
  /** 侧栏收起时整个视图左侧让出左上角浮层的留白类（与 WorkspaceHeader 同一条规则；false 表示不用让）。 */
  leadingInsetClassName?: string | false;
}

/** 会话视图上方的 tab 条；taskId 为空或不是 Bot 会话时不渲染。 */
export interface AgentBotChatTabBarProps {
  taskId: string | null;
  /** 关闭当前会话的 tab 且没有剩余 tab 时回到详情页。 */
  onOpenDetail(botId: string): void;
  /** tab 条出现或消失时通知宿主，由宿主为它让出会话区的高度。 */
  onVisibleChange(visible: boolean): void;
}

/** 读取界面快照所需的最小服务端口，由服务访问器的同名字段满足。 */
export interface AgentBotSnapshotSource {
  agentBotRegistryService: {
    list(): Promise<AgentBotListItem[]>;
    getSettings(): Promise<AgentBotSettings & { dataDir: string }>;
  };
  agentBotChatService: {
    listChats(): Promise<AgentBotChatRecord[]>;
  };
  agentBotGroupService: {
    listGroups(): Promise<AgentBotGroupRecord[]>;
  };
}
