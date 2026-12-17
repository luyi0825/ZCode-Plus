// Agent Bot 界面 store：一份只读快照，加界面自持的本地视图状态。
// 快照是服务端事实的投影，只由 refreshAgentBotSnapshot 写入；本地状态不落 Host。
import {
  AGENT_BOT_STATE_CHANNEL,
  type AgentBotChatRecord,
  type AgentBotGroupRecord,
  type AgentBotListItem,
  type AgentBotSettings,
} from "@zcode/shared";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { AgentBotSnapshotSource } from "@/agent-bot/contract.js";
import { useServices } from "@/hooks/useServices.js";
import { getSafeLocalStorage } from "@/lib/browserEnvironment.js";
import { logger } from "@/logger.js";

export interface AgentBotSnapshot {
  bots: AgentBotListItem[];
  chats: AgentBotChatRecord[];
  groups: AgentBotGroupRecord[];
  /** null 表示尚未读到；设置的事实仍在服务端。 */
  settings: (AgentBotSettings & { dataDir: string }) | null;
}

/** 应用内全屏页：把单个 Bot 会话铺满聊天区；退出即回到原视图，不写服务端。 */
export interface AgentBotFullscreenChat {
  botId: string;
  chatId: string;
  taskId: string;
  title: string;
  workspacePath: string;
  workspaceIdentity: string | null;
}

const EMPTY_SNAPSHOT: AgentBotSnapshot = { bots: [], chats: [], groups: [], settings: null };

/** 侧栏整组收起状态存本地存储（与「项目」分区同一口径），跨重启保留。 */
const SECTION_COLLAPSED_KEY = "zcode-agent-bot-sidebar-collapsed";
/** 会话与群话题的收起名单存本地存储：关掉的 tab 跨重启不再自动出现（§8.5）。 */
const HIDDEN_TAB_CHATS_KEY = "zcode-agent-bot-hidden-tab-chats";
const HIDDEN_GROUP_THREADS_KEY = "zcode-agent-bot-hidden-group-threads";

function readSectionCollapsed(): boolean {
  try {
    return getSafeLocalStorage()?.getItem(SECTION_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSectionCollapsed(collapsed: boolean): void {
  try {
    getSafeLocalStorage()?.setItem(SECTION_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    /* 浏览器禁用存储时仍保持当前窗口的收起状态，不影响 Host 命令。 */
  }
}

/** 收起名单的本地存储格式：id → 子项 id 数组；解析失败按空名单处理。 */
function readHiddenMap(key: string): Record<string, string[]> {
  try {
    const raw = getSafeLocalStorage()?.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string[]> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
        result[id] = value as string[];
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writeHiddenMap(key: string, value: Record<string, string[]>): void {
  try {
    getSafeLocalStorage()?.setItem(key, JSON.stringify(value));
  } catch {
    /* 浏览器禁用存储时仍保持当前窗口的收起状态，不影响 Host 命令。 */
  }
}

interface AgentBotUiState extends AgentBotSnapshot {
  /** 是否完成过至少一次成功读取；为 false 时不显示空状态文案。 */
  loaded: boolean;
  /** 最近一次读取失败；由界面提供重试入口。 */
  loadFailed: boolean;
  /** 每次写入快照后递增；按 taskId 反查会话等派生读取据此重试。 */
  revision: number;
  /** 缺省（未登记）表示收起。 */
  expandedBots: Record<string, boolean>;
  /** 每个群的话题列表是否展开；缺省收起。 */
  expandedGroupThreads: Record<string, boolean>;
  /** 每个群最近打开的话题；缺省主聊天。 */
  lastGroupThreads: Record<string, string>;
  /** 每个 Bot 最近打开的会话；缺省主聊天。 */
  lastBotChats: Record<string, string>;
  /** 应用内全屏页当前展示的会话；null 表示未全屏。 */
  fullscreenChat: AgentBotFullscreenChat | null;
  /** 侧栏「Bot 会话」整组是否收起；存本地存储，跨重启保留。 */
  sectionCollapsed: boolean;
  /** 被「×」收起的会话：botId → chatId。tab 条与侧栏展开列表共用这一份，会话本身不删。 */
  hiddenTabChatIds: Record<string, string[]>;
  /** 被「×」收起的话题：groupId → threadId。只影响 tab 条，侧栏仍列出（群聊没有详情页可找回）。 */
  hiddenGroupThreadIds: Record<string, string[]>;
  applySnapshot(snapshot: AgentBotSnapshot): void;
  markLoadFailed(): void;
  setBotExpanded(botId: string, expanded: boolean): void;
  setSectionCollapsed(collapsed: boolean): void;
  setGroupThreadsExpanded(groupId: string, expanded: boolean): void;
  setLastGroupThread(groupId: string, threadId: string): void;
  setLastBotChat(botId: string, chatId: string): void;
  setFullscreenChat(chat: AgentBotFullscreenChat | null): void;
  hideTab(botId: string, chatId: string): void;
  /** 打开被收起的会话时移出收起名单，tab 条与侧栏同步恢复。 */
  unhideTab(botId: string, chatId: string): void;
  hideGroupThread(groupId: string, threadId: string): void;
  /** 从侧栏打开被收起的话题时移出收起名单，tab 条同步恢复。 */
  unhideGroupThread(groupId: string, threadId: string): void;
}

export const useAgentBotStore = create<AgentBotUiState>((set) => ({
  ...EMPTY_SNAPSHOT,
  loaded: false,
  loadFailed: false,
  revision: 0,
  expandedBots: {},
  expandedGroupThreads: {},
  lastGroupThreads: {},
  lastBotChats: {},
  fullscreenChat: null,
  sectionCollapsed: readSectionCollapsed(),
  hiddenTabChatIds: readHiddenMap(HIDDEN_TAB_CHATS_KEY),
  hiddenGroupThreadIds: readHiddenMap(HIDDEN_GROUP_THREADS_KEY),
  applySnapshot: (snapshot) =>
    set((state) => ({
      ...snapshot,
      loaded: true,
      loadFailed: false,
      revision: state.revision + 1,
    })),
  markLoadFailed: () => set({ loadFailed: true }),
  setBotExpanded: (botId, expanded) =>
    set((state) => ({ expandedBots: { ...state.expandedBots, [botId]: expanded } })),
  setSectionCollapsed: (collapsed) => {
    writeSectionCollapsed(collapsed);
    set({ sectionCollapsed: collapsed });
  },
  setGroupThreadsExpanded: (groupId, expanded) =>
    set((state) => ({
      expandedGroupThreads: { ...state.expandedGroupThreads, [groupId]: expanded },
    })),
  setLastGroupThread: (groupId, threadId) =>
    set((state) => ({ lastGroupThreads: { ...state.lastGroupThreads, [groupId]: threadId } })),
  setLastBotChat: (botId, chatId) =>
    set((state) => ({ lastBotChats: { ...state.lastBotChats, [botId]: chatId } })),
  setFullscreenChat: (chat) => set({ fullscreenChat: chat }),
  hideTab: (botId, chatId) =>
    set((state) => {
      const next = {
        ...state.hiddenTabChatIds,
        [botId]: [...(state.hiddenTabChatIds[botId] ?? []), chatId],
      };
      writeHiddenMap(HIDDEN_TAB_CHATS_KEY, next);
      return { hiddenTabChatIds: next };
    }),
  unhideTab: (botId, chatId) =>
    set((state) => {
      const next = {
        ...state.hiddenTabChatIds,
        [botId]: (state.hiddenTabChatIds[botId] ?? []).filter((id) => id !== chatId),
      };
      writeHiddenMap(HIDDEN_TAB_CHATS_KEY, next);
      return { hiddenTabChatIds: next };
    }),
  hideGroupThread: (groupId, threadId) =>
    set((state) => {
      const next = {
        ...state.hiddenGroupThreadIds,
        [groupId]: [...(state.hiddenGroupThreadIds[groupId] ?? []), threadId],
      };
      writeHiddenMap(HIDDEN_GROUP_THREADS_KEY, next);
      return { hiddenGroupThreadIds: next };
    }),
  unhideGroupThread: (groupId, threadId) =>
    set((state) => {
      const next = {
        ...state.hiddenGroupThreadIds,
        [groupId]: (state.hiddenGroupThreadIds[groupId] ?? []).filter((id) => id !== threadId),
      };
      writeHiddenMap(HIDDEN_GROUP_THREADS_KEY, next);
      return { hiddenGroupThreadIds: next };
    }),
}));

/**
 * 普通任务列表要排除的 Bot 会话 task 集合（docs/agent-bot-design.md §8.1）：
 * Bot 会话只在「Bot 会话」区出现，不混进置顶、最近或任务区。
 */
export function useAgentBotTaskIds(): ReadonlySet<string> {
  const { chats } = useAgentBotSnapshot();
  return useMemo(
    () => new Set(chats.map((chat) => chat.taskId).filter((id): id is string => Boolean(id))),
    [chats],
  );
}

let requestGeneration = 0;
let inflight: { source: AgentBotSnapshotSource; promise: Promise<void> } | null = null;

/**
 * 重新读取快照。同一服务实例上的并发调用合并为一次；换了服务实例（切换工作区标签）时另起一代，
 * 旧一代的迟到结果不再写入。
 */
export function refreshAgentBotSnapshot(source: AgentBotSnapshotSource): Promise<void> {
  if (inflight?.source === source) return inflight.promise;
  const generation = ++requestGeneration;
  const entry: { source: AgentBotSnapshotSource; promise: Promise<void> } = {
    source,
    promise: Promise.resolve(),
  };
  entry.promise = (async () => {
    try {
      const [bots, chats, groups, settings] = await Promise.all([
        source.agentBotRegistryService.list(),
        source.agentBotChatService.listChats(),
        source.agentBotGroupService.listGroups(),
        source.agentBotRegistryService.getSettings(),
      ]);
      if (generation !== requestGeneration) return;
      useAgentBotStore.getState().applySnapshot({ bots, chats, groups, settings });
    } catch (error) {
      if (generation !== requestGeneration) return;
      logger.warn("[agent-bot] 读取 Bot 数据失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      useAgentBotStore.getState().markLoadFailed();
    } finally {
      if (inflight === entry) inflight = null;
    }
  })();
  inflight = entry;
  return entry.promise;
}

/** 挂载即读取一次，并订阅 agent-bot 域的状态广播；所有界面共读同一份快照。 */
export function useAgentBotSnapshot() {
  const services = useServices();
  useEffect(() => {
    void refreshAgentBotSnapshot(services);
    const subscription = services.broadcastService.onMessage((message) => {
      if (message.channel === AGENT_BOT_STATE_CHANNEL) void refreshAgentBotSnapshot(services);
    });
    return () => subscription.dispose();
  }, [services]);
  return useAgentBotStore(
    useShallow((state) => ({
      bots: state.bots,
      chats: state.chats,
      groups: state.groups,
      settings: state.settings,
      loaded: state.loaded,
      loadFailed: state.loadFailed,
      revision: state.revision,
    })),
  );
}
