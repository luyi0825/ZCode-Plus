// Agent Bot 侧栏与群聊的浏览器验收夹具：真实组件 + 内存版服务，不启动桌面。
// 覆盖 docs/agent-bot-design.md §8.2（侧栏交互）、§8.3.1（设置页的 Bot 分区）、§8.5（群聊消息画法）、
// §8.6（主区设置页与 MCP）。
import { createRoot } from "react-dom/client";
import { useState } from "react";
import type { IServiceAccessor } from "@zcode/services";
import {
  AGENT_BOT_STATE_CHANNEL,
  type AgentBotGroupMessage,
  type AgentBotListItem,
  type AgentBotSettings,
  type IPlatformService,
} from "@zcode/shared";
import { AgentBotGroupView } from "@/agent-bot/AgentBotGroupView.js";
import { AgentBotChatTabBar } from "@/agent-bot/AgentBotChatTabBar.js";
import { AgentBotDetailView } from "@/agent-bot/AgentBotDetailView.js";
import { AgentBotSettingsView } from "@/agent-bot/AgentBotSettingsView.js";
import { AgentBotSidebarSection } from "@/agent-bot/AgentBotSidebarSection.js";
import { AgentBotSettingsSection } from "@/settings/AgentBotSettingsSection.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import "@/styles.css";

const query = new URLSearchParams(location.search);
const locale = query.get("locale") === "en-US" ? "en-US" : "zh-CN";
const theme = query.get("theme") === "light" ? "light" : "dark";
/** view=settings 时主区显示「设置 › Agent 能力 › Bot」分区，用来验收全局开关。 */
const showSettingsSection = query.get("view") === "settings";
document.documentElement.className = `${theme} theme-zai-${theme}`;

const baseBot = {
  enabled: true,
  avatar: null,
  modelSelection: null,
  acpModelId: null,
  thoughtLevel: null,
  skills: [],
  mcpServers: [],
  autoMemoryEvolution: null,
  evolutionFrequency: null,
  workspacePath: null,
  workspaceIdentity: null,
  createdAt: 1,
  updatedAt: 1,
  waitingAskCount: 0,
  incomingAskCount: 0,
  chatCount: 1,
};

const bots: AgentBotListItem[] = [
  {
    ...baseBot,
    id: "bot-a",
    name: "测试",
    backend: { kind: "zcode-cli" },
    description: "帮我试用各种 Bot 功能。",
  },
  {
    ...baseBot,
    id: "bot-b",
    name: "研发工程师",
    backend: { kind: "acp", agentBackendId: "qoder" },
    avatar: { face: "focused", color: "#3C82F6" },
    description: "负责代码问题的排查与修复。",
  },
  {
    ...baseBot,
    id: "bot-c",
    name: "运维工程师",
    backend: { kind: "zcode-cli" },
    description: "负责线上告警的排查与处置。",
  },
];

const chats = ["bot-a", "bot-b"].map((botId) => ({
  id: "home",
  botId,
  kind: "home" as const,
  groupId: null,
  groupThreadId: null,
  title: "主聊天",
  taskId: `task-${botId}`,
  workspacePath: `/agent-bots/${botId}`,
  archived: false,
  pinned: false,
  unread: botId === "bot-a",
  createdAt: 1,
  updatedAt: Date.now() - 2 * 60_000,
}));

// bot-a 在主聊天话题里已有群会话：模型选择器因此可用（bot-b 是 ACP，不可用）。
chats.push({
  id: "group-chat-a",
  botId: "bot-a",
  kind: "group" as const,
  groupId: "g1",
  groupThreadId: null,
  title: "测试群",
  taskId: "task-group-bot-a",
  workspacePath: "/agent-bots/bot-a",
  archived: false,
  pinned: false,
  unread: false,
  createdAt: 1,
  updatedAt: Date.now() - 26 * 60 * 60_000,
});

// 1 直接回复（不显示「回复」小字）；3 是插进来的用户消息；4 仍回答根 1（要显示）；5 与 4 同成员连发；
// 7 是派发失败的占位结算（显示「处理失败」）。
const groupMessages: AgentBotGroupMessage[] = [
  { sequence: 1, rootSequence: 1, threadId: "home", handoffs: 0, author: { kind: "user" }, mentionBotIds: ["bot-b"], text: "@研发工程师 你好", askId: null, status: "done", createdAt: 1 },
  { sequence: 2, rootSequence: 1, threadId: "home", handoffs: 0, author: { kind: "bot", botId: "bot-b" }, mentionBotIds: [], text: "有什么需要我协助的吗？", askId: null, status: "done", createdAt: 2 },
  { sequence: 3, rootSequence: 3, threadId: "home", handoffs: 0, author: { kind: "user" }, mentionBotIds: [], text: "@研发工程师 第二个问题", askId: null, status: "done", createdAt: 3 },
  { sequence: 4, rootSequence: 1, threadId: "home", handoffs: 0, author: { kind: "bot", botId: "bot-b" }, mentionBotIds: [], text: "先回答第一个", askId: null, status: "done", createdAt: 4 },
  { sequence: 5, rootSequence: 1, threadId: "home", handoffs: 0, author: { kind: "bot", botId: "bot-b" }, mentionBotIds: [], text: "继续补充", askId: null, status: "done", createdAt: 5 },
  { sequence: 6, rootSequence: 6, threadId: "home", handoffs: 0, author: { kind: "system" }, mentionBotIds: [], text: "已暂停，回复以继续", askId: null, status: "done", createdAt: 6 },
  { sequence: 7, rootSequence: 7, threadId: "home", handoffs: 0, author: { kind: "bot", botId: "bot-b" }, mentionBotIds: [], text: "", askId: "ask-failed", status: "failed", createdAt: 7 },
];

// 命名等更新要换 group 引用：React memo 按引用比较，直接 mutate 不会让侧栏重绘。
let group = {
  id: "g1",
  name: "测试群",
  memberBotIds: ["bot-a", "bot-b"],
  workspacePath: null,
  workspaceIdentity: null,
  unread: true,
  threads: [] as { id: string; title: string; createdAt: number; pinned: boolean }[],
  homeThreadPinned: false,
  replyTarget: null as { kind: "bot"; botId: string } | { kind: "all" } | { kind: "mentions" } | null,
  createdAt: 1,
  updatedAt: 1,
};
let groupDeleted = false;

/** 界面动作的服务端记录，供用例断言。 */
const calls: string[] = [];
const listeners = new Set<(message: { channel: string }) => void>();
/** 模拟 Shell 的主区导航：openChat 时把 taskId 交给夹具主区。 */
const navigationBus: { openChatTask: ((taskId: string) => void) | null } = { openChatTask: null };
function emitState() {
  for (const listener of listeners) listener({ channel: AGENT_BOT_STATE_CHANNEL });
}

/** 全局设置（设置 › Agent 能力 › Bot）的事实；updateSettings 就地更新并广播。 */
let settings: AgentBotSettings = {
  enabled: true,
  autoMemoryEvolution: false,
  evolutionFrequency: "daily",
  evolutionModelSelection: null,
  evolutionThoughtLevel: null,
  defaultBackend: { kind: "zcode-cli" },
};

/** 记忆卡的「打开记忆文件夹」走平台服务；夹具里固定成功，只验证按钮接线。 */
const fakePlatform = {
  openInFileManager: async () => ({ success: true }),
} as unknown as IPlatformService;

const services = {
  agentBotRegistryService: {
    list: async () => bots,
    getSettings: async () => ({ ...settings, dataDir: "/agent-bots" }),
    updateSettings: async (patch: Partial<AgentBotSettings>) => {
      settings = { ...settings, ...patch };
      calls.push(`updateSettings:${settings.autoMemoryEvolution}`);
      if (patch.evolutionModelSelection !== undefined) {
        calls.push(`updateSettings:model:${JSON.stringify(patch.evolutionModelSelection)}`);
      }
      if (patch.evolutionThoughtLevel !== undefined) {
        calls.push(`updateSettings:thought:${patch.evolutionThoughtLevel}`);
      }
      emitState();
      return settings;
    },
    listBackendOptions: async () => [
      { backend: { kind: "zcode-cli" }, label: "ZCode CLI", modelIds: [], thoughtLevels: [] },
      {
        backend: { kind: "acp", agentBackendId: "qoder" },
        label: "Qoder",
        modelIds: ["qoder-model"],
        thoughtLevels: ["low", "high"],
      },
    ],
    getHomeDir: async (id: string) => `/agent-bots/${id}`,
    update: async (
      id: string,
      input: {
        name?: string;
        avatar?: AgentBotListItem["avatar"];
        mcpServers?: AgentBotListItem["mcpServers"];
        skills?: string[];
        autoMemoryEvolution?: AgentBotListItem["autoMemoryEvolution"];
      },
    ) => {
      const bot = bots.find((item) => item.id === id)!;
      if (input.name !== undefined) bot.name = input.name;
      if (input.avatar !== undefined) bot.avatar = input.avatar;
      if (input.mcpServers !== undefined) bot.mcpServers = input.mcpServers;
      if (input.skills !== undefined) {
        bot.skills = input.skills;
        calls.push(`updateSkills:${id}:${input.skills.join(",")}`);
      }
      if (input.autoMemoryEvolution !== undefined) {
        bot.autoMemoryEvolution = input.autoMemoryEvolution;
      }
      calls.push(
        `update:${id}:${bot.avatar?.face ?? "default"}:${bot.avatar?.color ?? "auto"}:mcp${bot.mcpServers.length}:mem${bot.autoMemoryEvolution ?? "inherit"}`,
      );
      emitState();
      return bot;
    },
    setEnabled: async (id: string, enabled: boolean) => {
      const bot = bots.find((item) => item.id === id)!;
      bot.enabled = enabled;
      calls.push(`setEnabled:${id}:${enabled}`);
      emitState();
    },
  },
  agentBotChatService: {
    listChats: async () => chats,
    findByTaskId: async (taskId: string) => chats.find((chat) => chat.taskId === taskId) ?? null,
    // 记忆卡的事实：给每个 Bot 一份固定的演示记忆，「立即进化」只记账不真整理。
    memoryState: async (botId: string) => ({
      memoryDir: `/agent-bots/${botId}/memory`,
      count: 4,
      updatedAt: Date.now() - 60_000,
      lines: [
        "- 12-15 工单回复要带上工单号和当前状态",
        "- 12-14 HROD 的发布窗口是每周二、四 22:00–23:00",
        "- 12-13 汇报偏好：先给结论，再给过程",
        "- 12-12 数据库巡检脚本在 /ops/patrol.sh",
      ],
      paused: false,
      lastError: null,
      lastTidyAt: null,
    }),
    evolveMemoryNow: async (botId: string) => {
      calls.push(`evolve:${botId}`);
      emitState();
    },
    openChat: async (botId: string, chatId: string) => {
      calls.push(`openChat:${botId}:${chatId}`);
      // 与真实服务一致：打开会话即清除未读并广播。
      chats.forEach((chat) => {
        if (chat.botId === botId && chat.id === chatId) chat.unread = false;
      });
      emitState();
      const target = chats.find((chat) => chat.botId === botId && chat.id === chatId)!;
      // 模拟 Shell 打开会话的主区导航。
      if (target.taskId) navigationBus.openChatTask?.(target.taskId);
      return target;
    },
    createChat: async (botId: string) => {
      const chat = {
        id: `chat-${chats.length + 1}`,
        botId,
        kind: "normal" as const,
        groupId: null,
        groupThreadId: null,
        title: "新会话",
        taskId: `task-new-${chats.length + 1}`,
        workspacePath: `/agent-bots/${botId}`,
        archived: false,
        pinned: false,
        unread: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      chats.push(chat);
      calls.push(`createChat:${botId}`);
      emitState();
      return chat;
    },
    markUnread: async (botId: string) => {
      calls.push(`markUnread:${botId}`);
      const target = chats.find((chat) => chat.botId === botId);
      if (target) target.unread = true;
      emitState();
    },
    markAllRead: async (botId: string) => {
      calls.push(`markAllRead:${botId}`);
      chats.forEach((chat) => {
        if (chat.botId === botId) chat.unread = false;
      });
      emitState();
    },
  },
  agentBotGroupService: {
    listGroups: async () => (groupDeleted ? [] : [group]),
    listMessages: async (_groupId: string, threadId = "home") =>
      groupMessages.filter((message) => message.threadId === threadId),
    markRead: async (groupId: string) => {
      calls.push(`markRead:${groupId}`);
      group = { ...group, unread: false };
      emitState();
    },
    updateGroup: async (groupId: string, input: { name?: string; memberBotIds?: string[] }) => {
      if (input.name !== undefined) {
        group = { ...group, name: input.name };
        calls.push(`updateGroup:${groupId}:${group.name}`);
      }
      if (input.memberBotIds !== undefined) {
        group = {
          ...group,
          memberBotIds: input.memberBotIds,
          replyTarget:
            group.replyTarget?.kind === "bot" && !input.memberBotIds.includes(group.replyTarget.botId)
              ? { kind: "mentions" }
              : group.replyTarget,
          updatedAt: Date.now(),
        };
        calls.push(`updateGroup:${groupId}:members:${input.memberBotIds.join(",")}`);
      }
      emitState();
      return group;
    },
    deleteGroup: async (groupId: string) => {
      groupDeleted = true;
      calls.push(`deleteGroup:${groupId}`);
      emitState();
    },
    createThread: async (groupId: string) => {
      const thread = {
        id: `thread-${group.threads.length + 1}`,
        title: "新话题",
        createdAt: Date.now(),
        pinned: false,
      };
      group = { ...group, threads: [...group.threads, thread] };
      calls.push(`createThread:${groupId}:${thread.id}`);
      emitState();
      return thread;
    },
    setThreadPinned: async (groupId: string, threadId: string, pinned: boolean) => {
      group =
        threadId === "home"
          ? { ...group, homeThreadPinned: pinned }
          : {
              ...group,
              threads: group.threads.map((thread) =>
                thread.id === threadId ? { ...thread, pinned } : thread,
              ),
            };
      calls.push(`setThreadPinned:${groupId}:${threadId}:${pinned}`);
      emitState();
    },
    setReplyTarget: async (_groupId: string, target: typeof group.replyTarget) => {
      group = { ...group, replyTarget: target };
      calls.push(`setReplyTarget:${target?.kind ?? "default"}`);
      emitState();
    },
    postMessage: async (groupId: string, text: string, options?: { threadId?: string }) => {
      const threadId = options?.threadId ?? "home";
      calls.push(`postMessage:${groupId}:${threadId}:${text}`);
      const sequence = groupMessages.length + 1;
      groupMessages.push({
        sequence,
        rootSequence: sequence,
        threadId,
        handoffs: 0,
        author: { kind: "user" },
        mentionBotIds: [],
        text,
        askId: null,
        status: "done",
        createdAt: Date.now(),
      });
      // 与真实服务一致：新话题的首条用户消息把话题名改成消息开头（换引用让 memo 重绘）。
      group = {
        ...group,
        threads: group.threads.map((item) =>
          item.id === threadId && item.title === "新话题"
            ? { ...item, title: text.slice(0, 20) }
            : item,
        ),
      };
      // 与真实服务一致：派活即出现工作中的占位，这一轮结束后原地结算为回答。
      const workingSequence = sequence + 1;
      groupMessages.push({
        sequence: workingSequence,
        rootSequence: sequence,
        threadId,
        handoffs: 1,
        author: { kind: "bot", botId: "bot-b" },
        mentionBotIds: [],
        text: "",
        askId: `ask-${sequence}`,
        status: "working",
        createdAt: Date.now(),
      });
      emitState();
      setTimeout(() => {
        const target = groupMessages.find((message) => message.sequence === workingSequence);
        if (target) {
          target.text = "收到，马上处理。";
          target.status = "done";
        }
        emitState();
      }, 800);
    },
  },
  // 详情页读取 ask 记录；夹具里没有邮件往来。
  agentBotMailService: {
    listAsks: async () => [],
    cancelAsk: async () => {},
  },
  // 内置智能体的模型目录与 setModel：只提供群聊模型选择器与进化模型用到的最小形状。
  modelSelectionService: {
    getView: async () => ({
      revision: 1,
      preferredSelection: {
        providerId: "glm-test",
        modelId: "deepseek-v4-flash",
        options: { reasoningLevel: "high" },
      },
      providers: [
        {
          providerId: "glm-test",
          providerName: "测试供应商",
          config: { api: { type: "openai" } },
          models: [
            {
              modelId: "deepseek-v4-flash",
              config: {
                displayName: "DeepSeek V4 Flash",
                optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
              },
            },
            {
              modelId: "kimi-k2-thinking",
              config: {
                displayName: "Kimi K2 Thinking",
                optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
              },
            },
          ],
        },
      ],
    }),
    onDidChange: () => ({ dispose() {} }),
  },
  zcodeAgentService: {
    getSkillReferenceCatalog: async () => ({
      authority: "workspace",
      skills: [
        {
          id: "code-review",
          name: "code-review",
          description: "代码审查",
          path: "/skills/code-review",
          scope: "workspace",
          enabled: true,
        },
        {
          id: "planning",
          name: "planning",
          description: "需求分析",
          path: "/skills/planning",
          scope: "workspace",
          enabled: true,
        },
      ],
    }),
    setModel: async (params: { sessionId: string; model: { modelId: string } }) => {
      calls.push(`setModel:${params.sessionId}:${params.model.modelId}`);
      return { settings: { model: { current: params.model } } };
    },
  },
  broadcastService: {
    onMessage(listener: (message: { channel: string }) => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  },
};

// 用例里读取服务调用记录；__agentBotSetGroupUnread 用来制造「群有未读」的前置状态
// （群聊视图一打开就会把群级未读清掉）。
Object.assign(window, {
  __agentBotCalls: calls,
  __agentBotSetGroupUnread: (unread: boolean) => {
    group = { ...group, unread };
    emitState();
  },
});

// Bot 行名称行的时间与第二行的「最后一次会话内容」：bot-a 有摘要（带 Markdown 标记，侧栏不露出），
// bot-b 没有（回退为使命）。
const taskLastMessages = new Map([
  ["task-bot-a", { text: "**已处理完** 昨晚的告警工单", at: Date.now() - 2 * 60_000 }],
]);

function Fixture() {
  // 模拟 Shell 的主区导航：设置页 / Bot 会话（tab 条）/ Bot 详情 / 群聊四个视图互斥。
  const [settingsTarget, setSettingsTarget] = useState<string | null | undefined>(undefined);
  const [groupThread, setGroupThread] = useState<string | undefined>(undefined);
  const [chatTaskId, setChatTaskId] = useState<string | null>(null);
  const [detailBotId, setDetailBotId] = useState<string | null>(null);
  const navigation = {
    onOpenManage() {
      setSettingsTarget(undefined);
      setChatTaskId(null);
      setDetailBotId(null);
    },
    onOpenDetail(botId: string) {
      setSettingsTarget(undefined);
      setChatTaskId(null);
      setDetailBotId(botId);
    },
    onOpenGroup(_groupId: string, threadId?: string) {
      setSettingsTarget(undefined);
      setChatTaskId(null);
      setDetailBotId(null);
      setGroupThread(threadId);
    },
    onOpenSettings(botId: string | null) {
      setSettingsTarget(botId);
    },
  };
  navigationBus.openChatTask = (taskId) => {
    setSettingsTarget(undefined);
    setDetailBotId(null);
    setChatTaskId(taskId);
  };
  return (
    <ZCodeIntlProvider initialLocale={locale}>
      <TooltipProvider>
        <PlatformProvider platform={fakePlatform}>
        <ServiceProvider services={services as unknown as IServiceAccessor}>
          <TabStoreProvider>
            <div className="flex h-screen bg-background text-foreground">
              <aside className="w-72 shrink-0 border-r border-border bg-sidebar py-2">
                <AgentBotSidebarSection
                  taskLastMessages={taskLastMessages}
                  manageActive={false}
                  {...navigation}
                />
              </aside>
              <main className="flex min-w-0 flex-1 flex-col">
                {settingsTarget !== undefined ? (
                  <AgentBotSettingsView
                    // 与真实外壳一致：换 Bot 时重建页面，不沿用上一个 Bot 的表单草稿与页签。
                    key={settingsTarget ?? "new"}
                    botId={settingsTarget}
                    workspaceOptions={[]}
                    catalogWorkspace={{ workspacePath: "/repo", label: "repo" }}
                    {...navigation}
                  />
                ) : showSettingsSection ? (
                  // 侧栏仍可打开某个 Bot 的设置页，用来验收全局开关与单个 Bot 设置的联动。
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <div className="mx-auto w-full max-w-3xl p-6">
                      <AgentBotSettingsSection />
                    </div>
                  </div>
                ) : chatTaskId ? (
                  <>
                    <AgentBotChatTabBar
                      taskId={chatTaskId}
                      onOpenDetail={navigation.onOpenDetail}
                      onVisibleChange={() => {}}
                    />
                    <p className="p-4 text-ui-sm text-foreground-subtle">Bot 会话：{chatTaskId}</p>
                  </>
                ) : detailBotId ? (
                  <AgentBotDetailView botId={detailBotId} {...navigation} />
                ) : (
                  <AgentBotGroupView groupId="g1" threadId={groupThread} {...navigation} />
                )}
              </main>
            </div>
          </TabStoreProvider>
        </ServiceProvider>
        </PlatformProvider>
      </TooltipProvider>
    </ZCodeIntlProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
