import { randomUUID } from "node:crypto";
import {
  parseModelPickerValue,
  type AgentBotChatRecord,
  type AgentBotRecord,
  type ModelSelection,
  type ZCodeStreamEvent,
  type ZCodeTaskMeta,
} from "@zcode/shared";
import type { IZCodeTaskService } from "#src/index.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { deriveSessionTitle } from "#src/session/sessionTitle.js";
import { lastParagraph } from "./brief.js";
import { syncAgentsFile } from "./botHome.js";

/** 与任务服务的终态事件同形；session 模块没有把它作为公开入口导出。 */
interface TaskTerminalOutcome {
  inputId?: string;
  outcome: "succeeded" | "failed" | "stopped";
}

export interface AgentBotTurnTarget {
  bot: AgentBotRecord;
  chat: AgentBotChatRecord;
}

export interface AgentBotTurnResult {
  outcome: "succeeded" | "failed";
  /** 这一轮助手正文的最后一段；没有则为空串。 */
  text: string;
}

/** 一轮的句柄：traceId 用来取消对这一轮的跟踪，result 在终态时落定。 */
export interface AgentBotTurn {
  traceId: string;
  result: Promise<AgentBotTurnResult>;
}

/** 解析会话所属 Host 的任务服务：本地 workspace 用本 Host 的，远端 workspace 用它所属 Host 的。 */
export type AgentBotTaskServiceResolver = (context: {
  workspacePath: string;
  workspaceIdentity?: string;
}) => Promise<IZCodeTaskService>;

export interface AgentBotWakeOptions {
  taskService: IZCodeTaskService;
  resolveTaskService?: AgentBotTaskServiceResolver;
  /** bot home 目录；会话一律在这里运行。 */
  homeDir(botId: string): string;
  /** 按模型注册表补齐模型选择的思考档位（取最高档）；模型没有档位时返回 undefined。 */
  completeModelSelection(selection: ModelSelection): Promise<ModelSelection | undefined>;
  /**
   * 每一轮结束（含用户自己在会话里发起的轮次）都回调一次，记忆进化靠它提取记忆；
   * 缺席时轮次照常结算，只是不回调。
   */
  onTurnFinished?: (target: AgentBotTurnTarget, result: AgentBotTurnResult) => void;
  /**
   * 会话里每一轮开始、结束时各回调一次（含用户自己发起的轮次），用来刷新会话的活动时间；
   * 缺席时不回调。
   */
  onTurnActivity?: (target: AgentBotTurnTarget) => void;
  logger: ServiceLogger;
}

interface InFlightTurn {
  traceId: string;
  /**
   * 发送时会话里已有一轮在跑。任务服务报出的终态 inputId 是「最近一次发送」的 inputId，
   * 不一定是刚结束的那一轮，所以这时不能靠 inputId 认领。
   */
  queuedBehindOtherTurn: boolean;
  text: string;
  settle: (result: AgentBotTurnResult) => void;
}

interface TaskWatch {
  taskId: string;
  taskService: IZCodeTaskService;
  target: AgentBotTurnTarget;
  turns: InFlightTurn[];
  /** 流事件显示正在运行、且由本服务发出的那一轮；null 表示当前没有这样的轮次。 */
  running: InFlightTurn | null;
  /**
   * 用户自己在会话里发起的那一轮（没有对应的派发轮，不需要结算）；
   * 只为记忆进化积累正文，结束后经 onTurnFinished 交出去。
   */
  observed: { text: string } | null;
  /** 会话被打开过就转成常驻订阅：派发轮结束不再释放，用户轮次才能一直被观测到。 */
  persistent: boolean;
  subscriptions: { dispose(): void }[];
}

/** 会话都运行在 bot home 里，所以任务服务相关的调用一律以 home 目录为准。 */
function taskContext(target: AgentBotTurnTarget): { workspacePath: string } {
  return { workspacePath: target.chat.workspacePath };
}

/** 会话记着模型却没有思考档位时返回它的模型身份；档位齐全或模型不是「provider/model」形式时返回 undefined。 */
function selectionWithoutReasoningLevel(meta: ZCodeTaskMeta | null): ModelSelection | undefined {
  if (!meta?.model?.includes("/") || meta.thoughtLevel) return undefined;
  const identity = parseModelPickerValue(meta.model);
  return identity.options?.reasoningLevel ? undefined : identity;
}

/**
 * 在 bot 会话上追加一轮并感知它结束。每个 task 只建一份订阅，多个轮次共用：
 * 任务服务会把每个订阅者收到的流事件都转投一遍，多建一份订阅，同一条事件就会重复到达。
 */
export function createAgentBotWake(options: AgentBotWakeOptions) {
  const watches = new Map<string, TaskWatch>();
  /** 本进程刚建好、还没发过消息的会话：只在内存里，任务索引查不到，但它是存在的。 */
  const freshSessions = new Set<string>();
  const resolveTaskService: AgentBotTaskServiceResolver = (context) =>
    options.resolveTaskService
      ? options.resolveTaskService(context)
      : Promise.resolve(options.taskService);

  function release(watch: TaskWatch): void {
    // 常驻订阅不释放：释放后用户发起的轮次就观测不到了。
    if (watch.persistent) return;
    for (const subscription of watch.subscriptions) subscription.dispose();
    watches.delete(watch.taskId);
  }

  function subscribeTask(
    taskService: IZCodeTaskService,
    target: AgentBotTurnTarget,
    taskId: string,
  ): TaskWatch {
    const existing = watches.get(taskId);
    if (existing) return existing;
    const watch: TaskWatch = {
      taskId,
      taskService,
      target,
      turns: [],
      running: null,
      observed: null,
      persistent: false,
      subscriptions: [],
    };
    watch.subscriptions.push(
      taskService.onDynamicTaskTerminalOutcome(taskId)((result) =>
        onTerminalOutcome(watch, result),
      ),
      taskService.onDynamicTaskEvent({
        ...taskContext(target),
        taskId,
        deliveryKind: "bot-channel-continuous",
      })((event) => onStreamEvent(watch, event)),
    );
    watches.set(taskId, watch);
    return watch;
  }

  /** 把会话的订阅转成常驻：打开会话时调用，之后用户发起的每一轮都会被观测到。 */
  function watchSession(target: AgentBotTurnTarget): void {
    const taskId = target.chat.taskId;
    if (!taskId) return;
    void (async () => {
      try {
        if (!(await hasSession(target))) return;
        const taskService = await resolveTaskService(taskContext(target));
        const watch = subscribeTask(taskService, target, taskId);
        watch.persistent = true;
        // Bot 可能刚改过设置（比如改了名字），观测回调要用最新的记录。
        watch.target = target;
      } catch (error) {
        options.logger.warn(taskId, "agent-bot 建立常驻观测失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  }

  /** 会话此刻是否有正在运行的轮次；整理（Tidy-up）的空闲门槛用它。 */
  function isSessionRunning(target: AgentBotTurnTarget): boolean {
    const taskId = target.chat.taskId;
    if (!taskId) return false;
    const watch = watches.get(taskId);
    return Boolean(watch && (watch.running || watch.observed));
  }

  async function readLastAssistantParagraph(watch: TaskWatch): Promise<string> {
    const snapshot = await watch.taskService
      .getTaskSnapshot({ taskId: watch.taskId, ...taskContext(watch.target) })
      .catch(() => null);
    const messages = snapshot?.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role === "assistant") return lastParagraph(message.content);
    }
    return "";
  }

  /** 读取会话首条用户消息并截成标题候选；会话还没落盘或读不到时返回空串。 */
  async function readSessionFirstUserMessage(target: AgentBotTurnTarget): Promise<string> {
    const taskId = target.chat.taskId;
    if (!taskId) return "";
    const taskService = await resolveTaskService(taskContext(target));
    const snapshot = await taskService
      .getTaskSnapshot({ taskId, ...taskContext(target) })
      .catch(() => null);
    const firstUser = snapshot?.messages.find((message) => message.role === "user");
    if (!firstUser) return "";
    return deriveSessionTitle(firstUser.content, firstUser.attachments ?? []);
  }

  async function finish(
    watch: TaskWatch,
    turn: InFlightTurn,
    outcome: AgentBotTurnResult["outcome"],
  ): Promise<void> {
    // 终态订阅与流事件都可能报出同一轮的结束，只结算第一次。
    if (!watch.turns.includes(turn)) return;
    watch.turns = watch.turns.filter((item) => item !== turn);
    if (watch.running === turn) watch.running = null;
    let text = lastParagraph(turn.text);
    if (!text && outcome === "succeeded") text = await readLastAssistantParagraph(watch);
    if (watch.turns.length === 0) release(watch);
    turn.settle({ outcome, text });
    options.onTurnActivity?.(watch.target);
    // 派发轮（邮件、群聊派活）同样进记忆进化；回调放在结算之后，失败不影响结算。
    options.onTurnFinished?.(watch.target, { outcome, text });
  }

  function onTerminalOutcome(watch: TaskWatch, result: TaskTerminalOutcome): void {
    const head = watch.turns[0];
    if (!head) return;
    const outcome = result.outcome === "succeeded" ? "succeeded" : "failed";
    // 流已经确认这一轮正在运行，而终态比流的结束事件先到：按终态结算。
    if (watch.running) {
      void finish(watch, watch.running, outcome);
      return;
    }
    // 流不可用时的兜底：会话空闲时发来的第一轮，带本轮 inputId 的终态就是它自己的。
    if (!head.queuedBehindOtherTurn && result.inputId === head.traceId) {
      void finish(watch, head, outcome);
    }
  }

  function onStreamEvent(watch: TaskWatch, event: ZCodeStreamEvent): void {
    if (event.type === "task_run_started") {
      // 轮次按流事件的到达顺序划分：开始到结束之间的正文属于同一轮，不看事件上的 inputId。
      watch.running = watch.turns.find((turn) => turn.traceId === event.inputId) ?? null;
      // 没有对应派发轮的是用户自己发起的轮次：也积累正文，结束后交给记忆进化。
      watch.observed = watch.running ? null : { text: "" };
      options.onTurnActivity?.(watch.target);
    } else if (event.type === "agent_message_chunk") {
      const sink = watch.running ?? watch.observed;
      if (sink && !event.parentToolUseId && !event.zcodeTimeline) {
        sink.text += event.content;
      }
    } else if (event.type === "task_complete" || event.type === "task_error") {
      const outcome = event.type === "task_complete" ? "succeeded" : "failed";
      if (watch.running) {
        void finish(watch, watch.running, outcome);
        return;
      }
      if (watch.observed) {
        const text = lastParagraph(watch.observed.text);
        watch.observed = null;
        options.onTurnActivity?.(watch.target);
        options.onTurnFinished?.(watch.target, { outcome, text });
      }
    }
  }

  /**
   * 模型要求的思考档位必须随建会话一起下发：缺了它，CLI 会拒绝应用整份配置，只在会话里记下模型，
   * 之后每一轮都在创建模型时失败，发送门禁也不放行。未指定档位时与工具栏选模一致取最高档。
   */
  async function initialModelSelection(
    identity: ModelSelection,
    thoughtLevel: string | null,
  ): Promise<ModelSelection> {
    if (thoughtLevel) return { ...identity, options: { reasoningLevel: thoughtLevel } };
    return (await options.completeModelSelection(identity)) ?? identity;
  }

  /**
   * 存量会话可能停在「模型要求思考档位、选择里却没有」的状态：早期建会话时档位没有随配置下发。
   * 使用会话前补齐，否则它发不出消息，唤醒的每一轮都会失败。
   */
  async function repairSessionModelSelection(target: AgentBotTurnTarget): Promise<void> {
    const taskId = target.chat.taskId;
    // ACP 会话的模型由外部 agent 管理，不接受原生模型写入。
    if (!taskId || target.bot.backend.kind !== "zcode-cli") return;
    try {
      const context = taskContext(target);
      const taskService = await resolveTaskService(context);
      const indexed = await taskService.getTaskMeta({ taskId, ...context });
      if (!selectionWithoutReasoningLevel(indexed)) return;
      // 以会话当前状态为准：用户可能已经在工具栏里选过档位而索引尚未跟上，不能覆盖。
      const restored = await taskService.resumeTask({ taskId, ...context });
      const current = selectionWithoutReasoningLevel(restored);
      if (!current) return;
      const selection = await options.completeModelSelection(current);
      if (selection) {
        await taskService.setModel({ taskId, traceId: randomUUID(), modelSelection: selection });
      }
    } catch (error) {
      // 补不齐时继续打开会话，失败原因留在日志里。
      options.logger.warn(taskId, "agent-bot 补齐会话模型档位失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 会话一律在 bot home 里运行：harness 会自动读入其中的 AGENTS.md，人格与规则因此进入上下文，
   * 不需要作为消息发送。绑定了 workspace 时把它作为附加目录交给会话，bot 照样可以访问项目文件。
   */
  async function createSession(target: AgentBotTurnTarget): Promise<string> {
    const { bot } = target;
    const workspacePath = options.homeDir(bot.id);
    await syncAgentsFile(workspacePath, bot);
    const taskService = await resolveTaskService({ workspacePath });
    const backend = bot.backend;
    const task = await taskService.createTask({
      projectId: null,
      workspacePath,
      ...(bot.workspacePath ? { additionalDirectories: [bot.workspacePath] } : {}),
      // 只读默认：内置后端以 plan 模式启动，由权限层强制只读；ACP 后端不应用模式配置。
      ...(backend.kind === "zcode-cli"
        ? {
            mode: "plan" as const,
            ...(bot.modelSelection
              ? { modelSelection: await initialModelSelection(bot.modelSelection, bot.thoughtLevel) }
              : {}),
            // 每个 Bot 自己的 MCP：只随新会话注入；ACP 后端的 MCP 不走这条链路（spec §8.6）。
            ...(bot.mcpServers.length > 0
              ? {
                  mcpServers: bot.mcpServers.map((server) =>
                    server.type === "stdio"
                      ? {
                          name: server.name,
                          command: server.command,
                          args: server.args,
                          env: server.env,
                        }
                      : {
                          name: server.name,
                          type: "http" as const,
                          url: server.url,
                          headers: server.headers,
                        },
                  ),
                }
              : {}),
          }
        : {
            agentBackendId: backend.agentBackendId,
            ...(bot.acpModelId ? { agentBackendModelId: bot.acpModelId } : {}),
            ...(bot.thoughtLevel ? { agentBackendThoughtLevel: bot.thoughtLevel } : {}),
          }),
      v4Create: true,
    });
    freshSessions.add(task.taskId);
    return task.taskId;
  }

  /** 把会话标题设为「<bot 名> · <chat 标题>」。 */
  async function renameSession(target: AgentBotTurnTarget): Promise<void> {
    const { bot, chat } = target;
    try {
      const taskService = await resolveTaskService(taskContext(target));
      await taskService.renameTask({
        taskId: chat.taskId ?? "",
        ...taskContext(target),
        title: `${bot.name} · ${chat.title}`,
      });
    } catch (error) {
      // 标题只用于展示，改名失败不影响这一轮的结果。
      options.logger.warn(chat.taskId ?? undefined, "agent-bot 会话改名失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** fresh 为 true 表示会话刚建好，不需要先恢复。 */
  function runTurn(target: AgentBotTurnTarget, prompt: string, fresh = false): AgentBotTurn {
    const traceId = randomUUID();
    return { traceId, result: sendTurn(traceId, target, prompt, fresh) };
  }

  /** 不再跟踪这一轮：会话里的输入撤不回来，但它的终态不会再被结算。 */
  function cancelTurn(taskId: string, traceId: string): void {
    const watch = watches.get(taskId);
    const turn = watch?.turns.find((item) => item.traceId === traceId);
    if (watch && turn) void finish(watch, turn, "failed");
  }

  /** 真正打断会话里正在跑的那一轮：cancelTurn 只停跟踪，会话本身的执行要靠这里停。 */
  async function stopTurn(target: AgentBotTurnTarget): Promise<void> {
    const taskId = target.chat.taskId;
    if (!taskId) return;
    const context = taskContext(target);
    const taskService = await resolveTaskService(context);
    await taskService.stopGeneration({ taskId, ...context });
  }

  async function sendTurn(
    traceId: string,
    target: AgentBotTurnTarget,
    prompt: string,
    fresh: boolean,
  ): Promise<AgentBotTurnResult> {
    const taskId = target.chat.taskId;
    if (!taskId) throw new Error("agent-bot 会话尚未创建");
    // 发出第一条消息后会话才会落盘，之后靠任务索引就能查到。
    freshSessions.delete(taskId);
    const context = taskContext(target);
    const taskService = await resolveTaskService(context);
    // 重启之后会话不在 active 状态，直接发送会报 Session is not active。
    if (!fresh) await taskService.resumeTask({ taskId, ...context });
    const queuedBehindOtherTurn = (await taskService.listActiveTaskIds(context)).includes(taskId);
    const watch = watches.get(taskId) ?? subscribeTask(taskService, target, taskId);
    return new Promise((resolve) => {
      const turn: InFlightTurn = { traceId, queuedBehindOtherTurn, text: "", settle: resolve };
      watch.turns.push(turn);
      // 会话的输入队列自己会排队，这里直接发送，不打断进行中的一轮。
      taskService
        .sendPrompt({ taskId, traceId, content: prompt, clientMode: "desktop-continuous" })
        .catch((error: unknown) => {
          options.logger.warn(traceId, "agent-bot 发送失败", {
            taskId,
            error: error instanceof Error ? error.message : String(error),
          });
          void finish(watch, turn, "failed");
        });
    });
  }

  /**
   * 会话是否还在。首条消息之前的会话只在 CLI 进程的内存里，应用重启后就没了，
   * 这时 chats.json 里记的 taskId 指向一个不存在的会话，调用方需要重新创建。
   */
  async function hasSession(target: AgentBotTurnTarget): Promise<boolean> {
    const taskId = target.chat.taskId;
    if (!taskId) return false;
    // 本进程刚建好、还没发过消息的会话在任务索引里查不到，但它是存在的。
    if (freshSessions.has(taskId)) return true;
    const taskService = await resolveTaskService(taskContext(target));
    const meta = await taskService
      .getTaskMeta({ taskId, ...taskContext(target) })
      .catch(() => null);
    return Boolean(meta);
  }

  function dispose(): void {
    for (const watch of watches.values()) {
      for (const subscription of watch.subscriptions) subscription.dispose();
    }
    watches.clear();
  }

  return {
    createSession,
    hasSession,
    watchSession,
    isSessionRunning,
    readSessionFirstUserMessage,
    repairSessionModelSelection,
    renameSession,
    runTurn,
    cancelTurn,
    stopTurn,
    dispose,
  };
}

export type AgentBotWake = ReturnType<typeof createAgentBotWake>;
