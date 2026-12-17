// 群聊视图（docs/agent-bot-design.md §8.5）：按话题显示群消息记录。
// 输入区是一个圆角盒子：上面输入，下面工具条——左侧「回复：目标」选择器，右侧模型选择器（全体回复时隐藏）+ 圆形发送键。
// 回复目标与文本里的 @ 取并集派活，不改写用户文本；模型只改目标成员在当前话题的群会话。
import { ArrowUp, ChevronDown, CircleStop, LoaderCircle } from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  AGENT_BOT_HOME_THREAD_ID,
  ZCODE_AGENT_PROVIDER,
  type AgentBotGroupMessage,
  type AgentBotGroupReplyTarget,
  type ModelSelection,
} from "@zcode/shared";
import { TID_AGENT_BOT_GROUP_VIEW } from "@zcode/shared/test-ids";
import type { AgentBotGroupViewProps } from "@/agent-bot/contract.js";
import { AgentBotAvatar, AgentBotGroupAvatar } from "@/agent-bot/AgentBotAvatar.js";
import { AgentBotGroupThreadTabBar } from "@/agent-bot/AgentBotGroupThreadTabBar.js";
import { useAgentBotSnapshot, useAgentBotStore } from "@/agent-bot/agentBotStore.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/components/lib/utils.js";
import { toast } from "@/components/ui/toast.js";
import { Textarea } from "@/components/ui/textarea.js";
import { ModelConfigSelect } from "@/ModelConfigSelect.js";
import { useServices } from "@/hooks/useServices.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import { buildRegistryModelSelectGroups } from "@/lib/modelSelectionGroups.js";
import { parseModelPickerValue } from "@/lib/zcodeSessionProjection.js";

/** 「@所有人」会唤醒群里的每个成员，与服务端的派发规则一致。 */
const MENTION_EVERYONE = "@everyone";
/** 模型选择器里表示「跟随默认」的值，与设置页的约定一致。 */
const INHERIT_MODEL = "inherit";

/** 光标前最近的「@关键字」；没有则返回 null。 */
function findMention(draft: string, caret: number): { start: number; query: string } | null {
  const match = /@([^\s@]*)$/.exec(draft.slice(0, caret));
  return match ? { start: caret - match[0].length, query: match[1] ?? "" } : null;
}

export const AgentBotGroupView = memo(function AgentBotGroupView({
  groupId,
  threadId,
  leadingInsetClassName,
  onOpenManage,
  onOpenGroup,
}: AgentBotGroupViewProps) {
  const { agentBotGroupService, agentBotMailService, zcodeAgentService, modelSelectionService } =
    useServices();
  const { intl } = useZCodeIntl();
  const { bots, chats, groups, loaded, revision } = useAgentBotSnapshot();
  const [messages, setMessages] = useState<AgentBotGroupMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  // 选中模型后以 setModel 返回的会话快照为准；未选过时显示 bot 的默认模型。
  const [chosenModel, setChosenModel] = useState<{
    taskId: string;
    selection: ModelSelection;
    label: string;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const group = groups.find((item) => item.id === groupId) ?? null;
  const currentThreadId = threadId ?? AGENT_BOT_HOME_THREAD_ID;
  const members = useMemo(
    () =>
      (group?.memberBotIds ?? []).flatMap((botId) => {
        const bot = bots.find((item) => item.id === botId);
        return bot ? [bot] : [];
      }),
    [bots, group?.memberBotIds],
  );
  const memberNames = members.map((member) => member.name);
  const replyTarget: AgentBotGroupReplyTarget = group?.replyTarget ?? {
    kind: "bot",
    botId: members[0]?.id ?? "",
  };
  const replyBot =
    replyTarget.kind === "bot" ? (members.find((bot) => bot.id === replyTarget.botId) ?? null) : null;
  // 模型选择器只服务「单个成员 + 内置后端 + 该成员在当前话题已有会话」。
  const replyBotChat = replyBot
    ? chats.find(
        (chat) =>
          chat.botId === replyBot.id &&
          chat.kind === "group" &&
          chat.groupId === groupId &&
          (chat.groupThreadId ?? AGENT_BOT_HOME_THREAD_ID) === currentThreadId,
      )
    : undefined;
  const modelTaskId = replyBotChat?.taskId ?? null;
  const modelEnabled =
    Boolean(replyBot) && replyBot?.backend.kind === "zcode-cli" && modelTaskId !== null;
  const modelRead = useModelSelectionServiceView(modelEnabled ? modelSelectionService : null);
  const modelView = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const modelGroups = useMemo(
    () =>
      modelView
        ? buildRegistryModelSelectGroups(ZCODE_AGENT_PROVIDER, modelView, {
            startPlanBadgeLabel: intl.formatMessage({
              id: "settings.modelProvider.connectionMode.startPlanBadge",
            }),
            apiKeyLabel: intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
            codingPlanLabel: intl.formatMessage({
              id: "settings.modelProvider.connectionMode.codingPlan",
            }),
          })
        : [],
    [intl, modelView],
  );

  useEffect(() => {
    let cancelled = false;
    agentBotGroupService
      .listMessages(groupId, currentThreadId)
      .then((result) => {
        if (!cancelled) setMessages(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[agent-bot] 读取群消息失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [agentBotGroupService, groupId, currentThreadId, revision]);

  // 打开群聊即视为已读；未读是服务端事实，界面只发起标记。
  useEffect(() => {
    agentBotGroupService.markRead(groupId).catch((error: unknown) => {
      logger.warn("[agent-bot] 标记群聊已读失败", { error: String(error) });
    });
  }, [agentBotGroupService, groupId]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages]);

  // 群聊已被删除时不再停留在一页空记录上。
  const missing = loaded && !group;
  useEffect(() => {
    if (missing) onOpenManage();
  }, [missing, onOpenManage]);
  if (!group) return null;

  // 空关键字时每个名称都匹配，即列出全部成员。
  const mentionCandidates = !mention
    ? []
    : memberNames.filter((name) => name.toLowerCase().startsWith(mention.query.toLowerCase()));
  const messageBySequence = new Map(messages.map((message) => [message.sequence, message]));
  const listSeparator = msg("common.listSeparator");

  const replyLabel =
    replyTarget.kind === "all"
      ? msg("agentBot.group.replyAll")
      : replyTarget.kind === "mentions"
        ? msg("agentBot.group.replyMentions")
        : (replyBot?.name ?? msg("agentBot.group.replyMentions"));

  // 切话题或换回复目标后，上一次选择只留在它自己的会话上。
  const chosen = chosenModel && chosenModel.taskId === modelTaskId ? chosenModel : null;
  const modelLabel = !modelEnabled
    ? msg("agentBot.group.modelUnavailable")
    : (chosen?.label ?? replyBot?.modelSelection?.modelId ?? msg("agentBot.form.followDefault"));
  const modelValue = chosen
    ? encodeCustomModelValue(chosen.selection.providerId, chosen.selection.modelId)
    : replyBot?.modelSelection
      ? encodeCustomModelValue(replyBot.modelSelection.providerId, replyBot.modelSelection.modelId)
      : INHERIT_MODEL;

  const pickReplyTarget = (target: AgentBotGroupReplyTarget) => {
    agentBotGroupService.setReplyTarget(groupId, target).catch((error: unknown) => {
      logger.warn("[agent-bot] 设置回复目标失败", { error: String(error) });
      toast(msg("agentBot.actionFailed", { error: String(error) }));
    });
  };

  const changeModel = async (value: string) => {
    if (!modelEnabled || !replyBotChat?.taskId) return;
    const selection: ModelSelection | null =
      value === INHERIT_MODEL ? null : parseModelPickerValue(value);
    if (!selection) return;
    try {
      const snapshot = await zcodeAgentService.setModel({
        workspacePath: replyBotChat.workspacePath,
        sessionId: replyBotChat.taskId,
        model: selection,
      });
      const current = snapshot.settings.model.current;
      setChosenModel({
        taskId: replyBotChat.taskId,
        selection,
        label: current?.modelId ?? selection.modelId,
      });
    } catch (error) {
      logger.warn("[agent-bot] 群聊修改模型失败", { error: String(error) });
      toast(msg("agentBot.actionFailed", { error: String(error) }));
    }
  };

  // 停止正在工作的成员：取消这一轮投递，占位消息原地转为「已停止」。
  const stop = async (askId: string) => {
    try {
      await agentBotMailService.cancelAsk(askId);
    } catch (error) {
      logger.warn("[agent-bot] 停止群聊成员失败", { error: String(error) });
      toast(msg("agentBot.actionFailed", { error: String(error) }));
    }
  };

  const pickMention = (name: string) => {
    if (!mention) return;
    const next = `${draft.slice(0, mention.start)}@${name} `;
    setDraft(next);
    setMention(null);
    textareaRef.current?.focus();
    // 受控值更新后再把光标放到刚插入的 @ 之后，继续输入不会跳回开头。
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) element.setSelectionRange(next.length, next.length);
    });
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await agentBotGroupService.postMessage(groupId, text, { threadId: currentThreadId });
      setDraft("");
      setMention(null);
    } catch (error) {
      logger.warn("[agent-bot] 发送群消息失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" && mention) {
      event.preventDefault();
      setMention(null);
      return;
    }
    if (mentionCandidates.length > 0 && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      pickMention(mentionCandidates[0] ?? "");
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  // 只高亮确实指向成员或全体的 @；其余 @ 原样显示。
  const mentionTokens = new Set([MENTION_EVERYONE, ...memberNames.map((name) => `@${name}`)]);
  const renderText = (text: string) =>
    text.split(/(@[^\s@]+)/g).map((token, index) =>
      index % 2 === 1 && mentionTokens.has(token) ? (
        <span key={index} className="text-icon-blue">
          {token}
        </span>
      ) : (
        <Fragment key={index}>{token}</Fragment>
      ),
    );

  return (
    <div
      data-testid={TID_AGENT_BOT_GROUP_VIEW}
      // 侧栏收起时左上角浮层（logo / 前进后退 / 新建）盖在主区上方：整个视图一起让出这段宽度。
      // 只让头部会让下面的 tab 条与消息和它左边缘错开。
      className={cn("flex min-h-0 flex-1 flex-col", leadingInsetClassName)}
    >
      {/* 与 Bot 会话顶栏同款：头像 + 名称；h-12 让标题与左上角浮层按钮同一中心线。 */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2">
        <AgentBotGroupAvatar name={group.name} className="size-5 rounded-md" />
        <span className="shrink-0 truncate text-ui-base font-semibold text-foreground">
          {group.name}
        </span>
        <span className="min-w-0 truncate text-ui-sm text-foreground-subtlest">
          {memberNames.join(listSeparator)}
        </span>
      </div>
      <AgentBotGroupThreadTabBar
        group={group}
        threadId={currentThreadId}
        onOpenThread={(id) => {
          // 与侧栏点话题同一口径：记住最近使用的话题，群条目下次打开它。
          useAgentBotStore.getState().setLastGroupThread(groupId, id);
          onOpenGroup(groupId, id);
        }}
      />
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex w-full flex-col">
          {messages.length === 0 ? (
            <p className="py-6 text-center text-ui-sm text-foreground-subtlest">
              {msg("agentBot.group.empty")}
            </p>
          ) : null}
          {messages.map((message, index) => {
            const previous = index > 0 ? messages[index - 1] : undefined;
            if (message.author.kind === "system") {
              return (
                <p
                  key={message.sequence}
                  className="mt-4 text-center text-ui-sm text-foreground-subtle first:mt-0"
                >
                  {message.text}
                </p>
              );
            }
            if (message.author.kind === "user") {
              // 与主会话的用户消息同一个气泡：无边框、柔和底色；连着发的几条贴在一起。
              const stacked = previous?.author.kind === "user";
              return (
                <div
                  key={message.sequence}
                  className={cn("flex justify-end", stacked ? "mt-1" : "mt-4", index === 0 && "mt-0")}
                >
                  <div className="max-w-[78%] rounded-xl rounded-tr-sm bg-user-message-bubble px-3 py-2 text-ui-base leading-6 break-words whitespace-pre-wrap">
                    {renderText(message.text)}
                  </div>
                </div>
              );
            }
            // 联合类型的收窄进不了回调，先落到局部常量。
            const authorBotId = message.author.botId;
            const author = bots.find((bot) => bot.id === authorBotId);
            const authorName = author?.name ?? authorBotId;
            // 成员的回答挂在根消息下；只有当中间隔着别的消息时才标出回复对象。
            const root = messageBySequence.get(message.rootSequence);
            const showQuote = Boolean(
              root &&
                root.sequence !== message.sequence &&
                previous?.rootSequence !== message.rootSequence,
            );
            const previousAuthor = previous?.author;
            const stacked =
              previousAuthor !== undefined &&
              previousAuthor.kind === "bot" &&
              previousAuthor.botId === authorBotId;
            // 与 Bot 自己的会话一个画法：小头像加名字一行，下面直接是正文，不套气泡。
            return (
              <div
                key={message.sequence}
                className={cn(stacked ? "mt-2" : "mt-5", index === 0 && "mt-0")}
              >
                {stacked ? null : (
                  <div className="flex items-center gap-1.5">
                    <AgentBotAvatar
                      name={authorName}
                      avatar={author?.avatar}
                      className="size-4.5"
                    />
                    <span className="text-ui-sm font-medium text-foreground">{authorName}</span>
                  </div>
                )}
                <div className="pl-6 text-ui-base leading-7 break-words whitespace-pre-wrap">
                  {showQuote && root ? (
                    <div
                      className="mb-1 line-clamp-2 text-ui-sm text-foreground-subtle"
                      title={root.text}
                    >
                      {msg("agentBot.group.replyTo", { excerpt: root.text })}
                    </div>
                  ) : null}
                  {message.status === "working" ? (
                    // 派活即出现的占位：成员正在处理这一轮，完成后原地变成回答正文；期间可以停止。
                    <span className="inline-flex items-center gap-1.5 text-ui-sm text-foreground-subtle">
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      {msg("agentBot.group.working")}
                      {message.askId ? (
                        // 圆圈里的方块：单独的描边方块在消息行里像个复选框，看不出是停止。
                        <button
                          type="button"
                          aria-label={msg("agentBot.group.stop")}
                          title={msg("agentBot.group.stop")}
                          className="flex size-5 items-center justify-center rounded-full text-foreground-subtle outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
                          onClick={() => {
                            if (message.askId) void stop(message.askId);
                          }}
                        >
                          <CircleStop className="size-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                  ) : message.status === "cancelled" ? (
                    <span className="text-ui-sm text-foreground-subtle">
                      {msg("agentBot.group.stopped")}
                    </span>
                  ) : message.status === "failed" ? (
                    <span className="text-ui-sm text-foreground-subtle">
                      {msg("agentBot.group.failed")}
                    </span>
                  ) : (
                    renderText(message.text)
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <form
        className="shrink-0 border-t border-border px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {/* 输入盒与消息列同宽、左右对齐；@ 候选弹层也按这一列定位。 */}
        <div className="relative mx-auto w-full">
          {mentionCandidates.length > 0 ? (
            <div className="absolute right-0 bottom-full left-0 mb-1 rounded-lg border border-popover-border bg-menu p-1 shadow-md">
              {mentionCandidates.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="flex min-h-7 w-full items-center gap-2 rounded-md px-2 text-left text-ui-base text-foreground hover:bg-menu-hover"
                  onClick={() => pickMention(name)}
                >
                  <AgentBotAvatar
                    name={name}
                    avatar={bots.find((bot) => bot.name === name)?.avatar}
                    className="size-4 rounded-sm"
                  />
                  {name}
                </button>
              ))}
            </div>
          ) : null}
          <div
            data-testid="agent-bot-composer-box"
            className="rounded-xl border border-border bg-input focus-within:border-border-hover"
          >
            <Textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setMention(
                  findMention(
                    event.target.value,
                    event.target.selectionStart ?? event.target.value.length,
                  ),
                );
              }}
              onKeyDown={handleKeyDown}
              rows={2}
              placeholder={msg("agentBot.group.inputPlaceholder")}
              aria-label={msg("agentBot.group.inputPlaceholder")}
              className="min-h-14 border-0 bg-transparent focus-visible:ring-0"
            />
            <div className="flex items-center gap-1 px-2 pb-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-w-0 gap-1 px-1.5 text-foreground-subtle"
                    aria-label={msg("agentBot.group.replyTarget")}
                    data-testid="agent-bot-reply-target"
                  >
                    <span className="shrink-0">{msg("agentBot.group.replyPrefix")}</span>
                    <span className="min-w-0 truncate">{replyLabel}</span>
                    <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className="min-w-56">
                  <div className="px-2 py-1 text-ui-xs text-foreground-subtle">
                    {msg("agentBot.group.replyTarget")}
                  </div>
                  <DropdownMenuRadioGroup
                    value={
                      replyTarget.kind === "bot" ? `bot:${replyTarget.botId}` : replyTarget.kind
                    }
                    onValueChange={(value) => {
                      if (value === "all" || value === "mentions") pickReplyTarget({ kind: value });
                      else if (value.startsWith("bot:")) {
                        pickReplyTarget({ kind: "bot", botId: value.slice(4) });
                      }
                    }}
                  >
                    {members.map((member) => (
                      <DropdownMenuRadioItem key={member.id} value={`bot:${member.id}`}>
                        <AgentBotAvatar
                          name={member.name}
                          avatar={member.avatar}
                          className="size-4 rounded-sm"
                        />
                        <span className="min-w-0 flex-1 truncate">{member.name}</span>
                      </DropdownMenuRadioItem>
                    ))}
                    <DropdownMenuRadioItem value="all">
                      {msg("agentBot.group.replyAll")}
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="mentions">
                      {msg("agentBot.group.replyMentions")}
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <div className="min-w-0 flex-1" />
              {replyTarget.kind === "all" ? null : (
                <ModelConfigSelect
                  modelGroups={modelGroups}
                  normalizedValue={modelValue}
                  triggerLabel={modelLabel}
                  triggerTestId="agent-bot-group-model"
                  showManageModelsAction={false}
                  lockReasonMessage=""
                  isItemLocked={() => false}
                  onValueChange={(value) => void changeModel(value)}
                  manageModelsLabel={msg("chat.toolbar.model.manageModels")}
                  contentSide="top"
                  contentAlign="end"
                  focusSelectorOnClose={null}
                  labelVisibilityClassName="inline-flex min-w-0"
                  triggerClassName="h-7 max-w-56 min-w-0 justify-between rounded-md px-1.5 text-foreground-subtle hover:bg-hover hover:text-foreground"
                  triggerLabelClassName="inline-flex min-w-0 truncate text-left"
                  disabled={!modelEnabled}
                />
              )}
              <Button
                type="submit"
                size="icon-md"
                className="rounded-full"
                aria-label={msg("agentBot.group.send")}
                disabled={!draft.trim() || sending}
              >
                <ArrowUp className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
});
