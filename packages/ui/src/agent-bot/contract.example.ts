/**
 * agent-bot 标准调用示例：Shell 与侧栏的挂载入口，导航只切换主视图，不持有业务状态。
 */
import type {
  AgentBotManageViewProps,
  AgentBotSidebarSectionProps,
  AgentBotSnapshotSource,
  AgentBotWorkspaceOption,
} from "./contract.js";

const workspaceOptions: AgentBotWorkspaceOption[] = [
  { workspacePath: "/workspace/demo", label: "demo" },
];

export function exampleAgentBotSidebarSectionProps(): AgentBotSidebarSectionProps {
  return {
    onOpenManage() {},
    manageActive: false,
    onOpenDetail() {},
    onOpenGroup() {},
    onOpenSettings() {},
  };
}

export function exampleAgentBotManageViewProps(): AgentBotManageViewProps {
  return {
    workspaceOptions,
    onOpenManage() {},
    onOpenDetail() {},
    onOpenGroup() {},
    onOpenSettings() {},
  };
}

/** 快照只经这一条读取路径；服务访问器整体满足该端口。 */
export async function exampleReadAgentBotSnapshot(source: AgentBotSnapshotSource) {
  const [bots, chats, groups, settings] = await Promise.all([
    source.agentBotRegistryService.list(),
    source.agentBotChatService.listChats(),
    source.agentBotGroupService.listGroups(),
    source.agentBotRegistryService.getSettings(),
  ]);
  return { bots, chats, groups, settings };
}
