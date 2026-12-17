// ui-agent-bot 公开入口：Shell 与 project-sidebar 只从这里挂载界面，不深入模块内部文件。
export { AgentBotAvatar } from "@/agent-bot/AgentBotAvatar.js";
export { AgentBotChatTabBar } from "@/agent-bot/AgentBotChatTabBar.js";
export { AgentBotDetailView } from "@/agent-bot/AgentBotDetailView.js";
export { AgentBotGroupView } from "@/agent-bot/AgentBotGroupView.js";
export { AgentBotManageView } from "@/agent-bot/AgentBotManageView.js";
export { AgentBotSettingsView } from "@/agent-bot/AgentBotSettingsView.js";
export { AgentBotSidebarSection } from "@/agent-bot/AgentBotSidebarSection.js";
export { isAgentBotMainView } from "@/agent-bot/contract.js";
export { agentBotBackendKey } from "@/agent-bot/agentBotPresentation.js";
// 分屏右栏标题栏的 Bot 头像（docs/agent-bot-design.md §8.5）。
export { useAgentBotPaneHeaderLeading } from "@/agent-bot/useAgentBotPaneHeaderLeading.js";
// project-sidebar 的项目树群聊行与「Bot 会话」区共读同一份快照（docs/agent-bot-design.md §8.1）。
export { useAgentBotSnapshot, useAgentBotTaskIds } from "@/agent-bot/agentBotStore.js";
export type {
  AgentBotChatTabBarProps,
  AgentBotDetailViewProps,
  AgentBotGroupViewProps,
  AgentBotMainView,
  AgentBotManageViewProps,
  AgentBotSettingsViewProps,
  AgentBotSidebarSectionProps,
  AgentBotViewNavigation,
  AgentBotWorkspaceOption,
} from "@/agent-bot/contract.js";
