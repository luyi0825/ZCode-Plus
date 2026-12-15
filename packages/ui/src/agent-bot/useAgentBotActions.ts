// Agent Bot 界面的跳转与删除入口。失败原因来自服务端（总开关关闭、Bot 停用等），界面只负责提示。
import { useCallback, useMemo } from "react";
import type { AgentBotGroupRecord, AgentBotListItem } from "@zcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { requestTaskNavigation } from "@/store/zcodeSessionStoreNavigation.js";
import { useAgentBotStore } from "@/agent-bot/agentBotStore.js";
import { findPaneIdForSession, usePaneLayoutStore } from "@/v4/paneLayoutStore.js";

type AgentBotIntl = ReturnType<typeof useZCodeIntl>["intl"];

function reportAgentBotFailure(intl: AgentBotIntl, action: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn(`[agent-bot] ${action}失败`, { error: message });
  toast(intl.formatMessage({ id: "agentBot.actionFailed" }, { error: message }));
}

/**
 * 打开 Bot 会话：先由 agent-bot 域打开（尚未创建时创建一个空会话，会话已丢失时重新创建），
 * 再把返回的会话交给既有的任务导航；界面不直接写激活任务。
 */
export function useOpenAgentBotChat() {
  const { agentBotChatService } = useServices();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (botId: string, chatId: string) => {
      try {
        const chat = await agentBotChatService.openChat(botId, chatId);
        if (!chat.taskId) throw new Error("agent-bot chat task was not created");
        // 打开即移出收起名单：侧栏不再有「已隐藏」行，详情页「会话」页签是收起后唯一的入口。
        useAgentBotStore.getState().unhideTab(botId, chatId);
        // 会话归属的工作区身份只记在 Bot 上；未绑定或本地工作区时为空，按路径回落。
        const bot = useAgentBotStore.getState().bots.find((item) => item.id === chat.botId);
        // 已在右侧分屏里：只聚焦那一栏，不把主区切到同一会话（否则两栏显示同一个会话）。
        const scope = {
          workspacePath: chat.workspacePath,
          ...(bot?.workspaceIdentity ? { workspaceIdentity: bot.workspaceIdentity } : {}),
        };
        const paneId = findPaneIdForSession(usePaneLayoutStore.getState(), scope, chat.taskId);
        if (paneId) {
          usePaneLayoutStore.getState().focusPane(paneId);
          return;
        }
        requestTaskNavigation({
          taskId: chat.taskId,
          workspacePath: chat.workspacePath,
          ...(bot?.workspaceIdentity ? { workspaceIdentity: bot.workspaceIdentity } : {}),
        });
      } catch (error) {
        reportAgentBotFailure(intl, "打开会话", error);
      }
    },
    [agentBotChatService, intl],
  );
}

/** 新建会话：只登记一条，随后打开；首次打开才由服务端创建 task。 */
export function useCreateAgentBotChat() {
  const { agentBotChatService } = useServices();
  const openChat = useOpenAgentBotChat();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (botId: string) => {
      try {
        const chat = await agentBotChatService.createChat(botId);
        // 新会话立即在侧栏树里展开，用户之后能从树里再次找到它。
        useAgentBotStore.getState().setBotExpanded(botId, true);
        await openChat(botId, chat.id);
      } catch (error) {
        reportAgentBotFailure(intl, "新建会话", error);
      }
    },
    [agentBotChatService, intl, openChat],
  );
}

/** 行内重命名：沿用注册表的 update，重名等校验由服务端判定。 */
export function useRenameAgentBot() {
  const { agentBotRegistryService } = useServices();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (bot: Pick<AgentBotListItem, "id" | "name">, name: string) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === bot.name) return;
      try {
        await agentBotRegistryService.update(bot.id, { name: trimmed });
        toast(intl.formatMessage({ id: "agentBot.renamed" }, { name: trimmed }));
      } catch (error) {
        reportAgentBotFailure(intl, "重命名", error);
      }
    },
    [agentBotRegistryService, intl],
  );
}

/** 停用 / 启用：停用后该 Bot 不再响应唤醒，会话记录保留。 */
export function useSetAgentBotEnabled() {
  const { agentBotRegistryService } = useServices();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (bot: Pick<AgentBotListItem, "id" | "name">, enabled: boolean) => {
      try {
        await agentBotRegistryService.setEnabled(bot.id, enabled);
        toast(
          intl.formatMessage(
            { id: enabled ? "agentBot.enabledToast" : "agentBot.disabledToast" },
            { name: bot.name },
          ),
        );
      } catch (error) {
        reportAgentBotFailure(intl, enabled ? "启用 Bot" : "停用 Bot", error);
      }
    },
    [agentBotRegistryService, intl],
  );
}

/** 手动标记未读 / 已读；未读是服务端事实，界面只发起修改。 */
export function useAgentBotReadState() {
  const { agentBotChatService } = useServices();
  const { intl } = useZCodeIntl();
  return useMemo(
    () => ({
      async markUnread(botId: string) {
        try {
          await agentBotChatService.markUnread(botId);
        } catch (error) {
          reportAgentBotFailure(intl, "标记为未读", error);
        }
      },
      async markAllRead(botId: string) {
        try {
          await agentBotChatService.markAllRead(botId);
        } catch (error) {
          reportAgentBotFailure(intl, "标记为已读", error);
        }
      },
    }),
    [agentBotChatService, intl],
  );
}

/** 复制 bot home 目录：目录由服务端给出，界面不自行拼路径。 */
export function useCopyAgentBotHomeDir() {
  const { agentBotRegistryService } = useServices();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (bot: Pick<AgentBotListItem, "id" | "name">) => {
      try {
        const homeDir = await agentBotRegistryService.getHomeDir(bot.id);
        await navigator.clipboard.writeText(homeDir);
        toast(intl.formatMessage({ id: "agentBot.copiedPath" }, { path: homeDir }));
      } catch (error) {
        reportAgentBotFailure(intl, "复制路径", error);
      }
    },
    [agentBotRegistryService, intl],
  );
}

/** 群聊行内重命名：沿用群服务的 update，长度与成员校验由服务端判定。 */
export function useRenameAgentBotGroup() {
  const { agentBotGroupService } = useServices();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (group: Pick<AgentBotGroupRecord, "id" | "name">, name: string) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === group.name) return;
      try {
        await agentBotGroupService.updateGroup(group.id, { name: trimmed });
        toast(intl.formatMessage({ id: "agentBot.renamed" }, { name: trimmed }));
      } catch (error) {
        reportAgentBotFailure(intl, "重命名群聊", error);
      }
    },
    [agentBotGroupService, intl],
  );
}

/** 群级未读是服务端事实；界面只发起清除。 */
export function useMarkAgentBotGroupRead() {
  const { agentBotGroupService } = useServices();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (groupId: string) => {
      try {
        await agentBotGroupService.markRead(groupId);
      } catch (error) {
        reportAgentBotFailure(intl, "标记为已读", error);
      }
    },
    [agentBotGroupService, intl],
  );
}

/** 删除群聊需二次确认；群消息与成员在群里的会话由服务端一并清理。 */
export function useDeleteAgentBotGroup() {
  const { agentBotGroupService } = useServices();
  const requestConfirmation = useConfirmDialog();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (group: Pick<AgentBotGroupRecord, "id" | "name">) => {
      const confirmed = await requestConfirmation({
        title: intl.formatMessage({ id: "agentBot.group.delete.title" }, { name: group.name }),
        description: intl.formatMessage({ id: "agentBot.group.delete.description" }),
        confirmLabel: intl.formatMessage({ id: "common.delete" }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      try {
        await agentBotGroupService.deleteGroup(group.id);
        toast(intl.formatMessage({ id: "agentBot.group.deleted" }, { name: group.name }));
      } catch (error) {
        reportAgentBotFailure(intl, "删除群聊", error);
      }
    },
    [agentBotGroupService, intl, requestConfirmation],
  );
}

/** 删除 Bot 需二次确认；是否连同 bot home（人格与记忆）一起删除由用户在确认框里勾选。 */
export function useDeleteAgentBot() {
  const { agentBotRegistryService } = useServices();
  const requestConfirmation = useConfirmDialog();
  const { intl } = useZCodeIntl();
  return useCallback(
    async (bot: Pick<AgentBotListItem, "id" | "name">) => {
      let deleteHome = false;
      const confirmed = await requestConfirmation({
        title: intl.formatMessage({ id: "agentBot.delete.title" }, { name: bot.name }),
        description: intl.formatMessage({ id: "agentBot.delete.description" }),
        confirmLabel: intl.formatMessage({ id: "common.delete" }),
        confirmVariant: "destructive",
        checkbox: {
          label: intl.formatMessage({ id: "agentBot.delete.homeOption" }),
          onCheckedChange: (checked) => {
            deleteHome = checked;
          },
        },
      });
      if (!confirmed) return;
      try {
        await agentBotRegistryService.delete(bot.id, { deleteHome });
        toast(intl.formatMessage({ id: "agentBot.deleted" }, { name: bot.name }));
      } catch (error) {
        reportAgentBotFailure(intl, "删除 Bot", error);
      }
    },
    [agentBotRegistryService, intl, requestConfirmation],
  );
}
