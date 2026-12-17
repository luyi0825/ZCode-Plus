// 记忆自动进化（docs/agent-bot-design.md §6，机制模仿 Orca）：宿主替只读的 Bot 维护 memory\MEMORY.md。
// 自动记：每轮成功结束后提取值得长期记住的行；整理（Tidy-up）：按频率合并去重，先备份可回退，连坏自动停。
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentBotEvolutionFrequency,
  AgentBotRecord,
  AgentBotSettings,
  ModelSelection,
} from "@zcode/shared";
import { atomicWritePrivateTextFile } from "@zcode/shared/node";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { ensureMemoryLayout, memoryIndexPath } from "./botHome.js";

export interface MemoryTextGenerator {
  /**
   * workspacePath 传 Bot 主目录：宿主按它取模型与配额视图。
   * selection 是全局「进化模型」设置；null 表示跟随应用当前选中的模型。
   * thoughtLevel 是全局「进化思考程度」；null 表示用该模型的最低档。
   */
  generateText(params: {
    workspacePath: string;
    prompt: string;
    querySource: string;
    selection: ModelSelection | null;
    thoughtLevel: string | null;
  }): Promise<{
    text: string;
  }>;
}

export interface MemoryEvolutionOptions {
  homeDir(botId: string): string;
  textGenerator: MemoryTextGenerator;
  logger: ServiceLogger;
  /** 记忆文件变化后调用，通知客户端重新读取。 */
  onChanged(): Promise<void>;
}

export interface ResolvedEvolution {
  enabled: boolean;
  frequency: AgentBotEvolutionFrequency;
}

/** 提取与整理记忆时需要的全局设置：开关、频率、调用哪个模型与哪一档思考程度。 */
type EvolutionSettings = Pick<
  AgentBotSettings,
  | "autoMemoryEvolution"
  | "evolutionFrequency"
  | "evolutionModelSelection"
  | "evolutionThoughtLevel"
>;

const MAX_MEMORY_LINES = 200;
const RECENT_TURNS_KEEP = 20;
const RECENT_TURN_CHARS = 600;
const MAX_DIGEST_LINES = 5;
const MAX_FAILS_BEFORE_PAUSE = 3;
const DIGEST_QUERY_SOURCE = "agent_bot_memory_digest";
const TIDY_QUERY_SOURCE = "agent_bot_memory_tidy";

const FREQUENCY_MS: Record<AgentBotEvolutionFrequency, number> = {
  hourly: 60 * 60 * 1000,
  sixHours: 6 * 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000,
};

/** 单个 Bot 的有效进化配置：单独设置优先，否则跟随全局。 */
export function resolveEvolution(
  bot: Pick<AgentBotRecord, "autoMemoryEvolution" | "evolutionFrequency">,
  settings: { autoMemoryEvolution: boolean; evolutionFrequency: AgentBotEvolutionFrequency },
): ResolvedEvolution {
  return {
    enabled: bot.autoMemoryEvolution ?? settings.autoMemoryEvolution,
    frequency: bot.evolutionFrequency ?? settings.evolutionFrequency,
  };
}

interface TidyState {
  lastTidyAt: number | null;
  lastError: string | null;
  failCount: number;
  paused: boolean;
}

/** 索引里的实际记忆行：去掉标题、注释与空行。 */
async function readMemoryLines(indexPath: string): Promise<string[]> {
  const text = await readFile(indexPath, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#") && !line.startsWith("<!--"));
}

function lineBody(line: string): string {
  return line.replace(/^-\s+(?:\d{2}-\d{2}\s+)?/, "").trim();
}

function todayStamp(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${month}-${day}`;
}

function statePath(homeDir: string): string {
  return join(homeDir, "memory", ".tidyup", "state.json");
}

async function readTidyState(homeDir: string): Promise<TidyState> {
  const raw = await readFile(statePath(homeDir), "utf8").catch(() => null);
  const parsed = raw === null ? null : (JSON.parse(raw) as Partial<TidyState>);
  return {
    lastTidyAt: parsed?.lastTidyAt ?? null,
    lastError: parsed?.lastError ?? null,
    failCount: parsed?.failCount ?? 0,
    paused: parsed?.paused ?? false,
  };
}

async function writeTidyState(homeDir: string, state: TidyState): Promise<void> {
  await mkdir(join(homeDir, "memory", ".tidyup"), { recursive: true });
  await atomicWritePrivateTextFile(statePath(homeDir), `${JSON.stringify(state, null, 2)}\n`);
}

/** 最近几轮的正文缓冲，整理时当「会话记录摘要」用；只留在 Bot 自己的 .tidyup 目录里。 */
async function recentTurnsPath(homeDir: string): Promise<string> {
  await mkdir(join(homeDir, "memory", ".tidyup"), { recursive: true });
  return join(homeDir, "memory", ".tidyup", "recent-turns.md");
}

async function appendRecentTurn(homeDir: string, text: string): Promise<void> {
  const path = await recentTurnsPath(homeDir);
  const entry = `## ${new Date().toISOString()}\n${text.slice(0, RECENT_TURN_CHARS)}\n`;
  const previous = await readFile(path, "utf8").catch(() => "");
  const sections = `${previous}${entry}`.split(/\n(?=## )/).slice(-RECENT_TURNS_KEEP);
  await atomicWritePrivateTextFile(path, sections.join("\n"));
}

async function readRecentTurns(homeDir: string): Promise<string> {
  const path = join(homeDir, "memory", ".tidyup", "recent-turns.md");
  return readFile(path, "utf8").catch(() => "");
}

/** 把新行并进索引：同主题（正文相同）替换原行，新主题插到最前；超长时从尾部裁掉。 */
async function mergeMemoryLines(indexPath: string, incoming: string[]): Promise<void> {
  const lines = await readMemoryLines(indexPath);
  for (const incomingLine of incoming) {
    const body = lineBody(incomingLine);
    const at = lines.findIndex((line) => lineBody(line) === body);
    if (at >= 0) lines[at] = incomingLine;
    else lines.unshift(incomingLine);
  }
  const header = "# 记忆\n\n<!-- 一行一条，带日期（MM-DD），最新在前 -->\n";
  const body = lines.slice(0, MAX_MEMORY_LINES).join("\n");
  await atomicWritePrivateTextFile(indexPath, `${header}${body}\n`);
}

export function createMemoryEvolution(options: MemoryEvolutionOptions) {
  const { logger } = options;

  async function generateLines(
    workspacePath: string,
    prompt: string,
    querySource: string,
    selection: ModelSelection | null,
    thoughtLevel: string | null,
  ): Promise<string[] | null> {
    const { text } = await options.textGenerator.generateText({
      workspacePath,
      prompt,
      querySource,
      selection,
      thoughtLevel,
    });
    const trimmed = text.trim();
    if (trimmed === "" || trimmed === "NOTHING") return null;
    const lines = trimmed
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "));
    return lines.length > 0 ? lines : null;
  }

  return {
    /** 自动记：一轮成功结束后调用；提取值得长期记住的行并并进该 Bot 的记忆索引。 */
    async onTurnFinished(
      bot: Pick<AgentBotRecord, "id" | "autoMemoryEvolution" | "evolutionFrequency">,
      settings: EvolutionSettings,
      turnText: string,
    ): Promise<void> {
      const resolved = resolveEvolution(bot, settings);
      if (!resolved.enabled || turnText.trim() === "") return;
      const homeDir = options.homeDir(bot.id);
      await ensureMemoryLayout(homeDir);
      await appendRecentTurn(homeDir, turnText);
      const indexPath = memoryIndexPath(homeDir);
      const lines = await readMemoryLines(indexPath);
      const prompt = [
        "你在为一位常驻助手维护长期记忆。下面是它的现有记忆和刚刚结束的一轮对话的正文。",
        "请从这轮对话里挑出值得长期记住的内容（使用者的偏好、约定、项目事实、踩过的坑），输出需要新增或修改的记忆行。",
        "",
        "规则：",
        `- 每行以 "- " 开头，形如 "- ${todayStamp()} 内容"。`,
        "- 与现有记忆同主题时，输出修改后的完整行（会替换原行）；不要输出与现有完全相同的行。",
        "- 一次性的排查过程、寒暄不要记。没有值得记的，只输出 NOTHING。",
        `- 最多 ${MAX_DIGEST_LINES} 行。`,
        "",
        "现有记忆：",
        lines.join("\n") || "（还没有记忆）",
        "",
        "这轮对话的正文：",
        turnText.slice(0, 4000),
      ].join("\n");
      try {
        const incoming = await generateLines(
          homeDir,
          prompt,
          DIGEST_QUERY_SOURCE,
          settings.evolutionModelSelection,
          settings.evolutionThoughtLevel,
        );
        if (incoming === null) return;
        await mergeMemoryLines(indexPath, incoming);
        await options.onChanged();
      } catch (error) {
        // 提取失败只影响这次记忆，不影响会话本身；原因留在日志里。
        logger.warn(undefined, "agent-bot 记忆提取失败", {
          botId: bot.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },

    /**
     * 整理（Tidy-up）：合并重复、清过时的行。manual=true 时无视自动暂停（「立即进化」恢复用）。
     * 失败抛错，由调用方决定提示；连续失败 MAX_FAILS_BEFORE_PAUSE 次后自动暂停定时整理。
     */
    async tidyUp(
      bot: Pick<AgentBotRecord, "id">,
      settings: EvolutionSettings,
      manual: boolean,
    ): Promise<void> {
      const homeDir = options.homeDir(bot.id);
      const indexPath = await ensureMemoryLayout(homeDir);
      const state = await readTidyState(homeDir);
      if (!manual && state.paused) throw new Error("整理已因连续失败暂停；点「立即进化」可重试");
      const lines = await readMemoryLines(indexPath);
      // 空索引没有可整理项：不调模型——模型会按「每行以 - 开头」的格式编出「无可整理」之类的
      // 假记忆行（2026-12-16 实测被当真写入），直接记一次成功让定时到点判断正常推进。
      if (lines.length === 0) {
        await writeTidyState(homeDir, {
          lastTidyAt: Date.now(),
          lastError: null,
          failCount: 0,
          paused: false,
        });
        await options.onChanged();
        return;
      }
      const recent = await readRecentTurns(homeDir);
      const prompt = [
        "请整理下面这份长期记忆索引：合并同义或重复的行（保留信息最全的一条，日期用最新的），",
        "删除明显过时或已被后来事实取代的行，保持「最新在前」的顺序。",
        "不要发明新记忆，只重组已有的。只输出整理后的行（每行以 \"- \" 开头），不要输出别的。",
        "",
        "记忆索引：",
        lines.join("\n") || "（空）",
        "",
        "最近的对话片段（用来判断哪些记忆过时）：",
        recent || "（无）",
      ].join("\n");
      try {
        const incoming = await generateLines(
          homeDir,
          prompt,
          TIDY_QUERY_SOURCE,
          settings.evolutionModelSelection,
          settings.evolutionThoughtLevel,
        );
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const backupDir = join(homeDir, "memory", ".tidyup", stamp);
        await mkdir(backupDir, { recursive: true });
        await copyFile(indexPath, join(backupDir, "MEMORY.md")).catch(() => {});
        const header = "# 记忆\n\n<!-- 一行一条，带日期（MM-DD），最新在前 -->\n";
        const body = (incoming ?? lines).slice(0, MAX_MEMORY_LINES).join("\n");
        await atomicWritePrivateTextFile(indexPath, `${header}${body}\n`);
        await writeTidyState(homeDir, {
          lastTidyAt: Date.now(),
          lastError: null,
          failCount: 0,
          paused: false,
        });
        await options.onChanged();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failCount = state.failCount + 1;
        const paused = failCount >= MAX_FAILS_BEFORE_PAUSE;
        await writeTidyState(homeDir, {
          lastTidyAt: Date.now(),
          lastError: message,
          failCount,
          paused,
        });
        logger.warn(undefined, "agent-bot 记忆整理失败", { botId: bot.id, paused, error: message });
        throw error;
      }
    },

    /** 记忆卡要的全部事实：行数、最近更新时间、预览行、整理状态与记忆目录。 */
    async memoryState(
      botId: string,
    ): Promise<{
      memoryDir: string;
      count: number;
      updatedAt: number | null;
      lines: string[];
      paused: boolean;
      lastError: string | null;
      lastTidyAt: number | null;
    }> {
      const homeDir = options.homeDir(botId);
      const indexPath = await ensureMemoryLayout(homeDir);
      const lines = await readMemoryLines(indexPath);
      const updated = await stat(indexPath).catch(() => null);
      const state = await readTidyState(homeDir);
      return {
        memoryDir: join(homeDir, "memory"),
        count: lines.length,
        updatedAt: updated?.mtimeMs ?? null,
        lines,
        paused: state.paused,
        lastError: state.lastError,
        lastTidyAt: state.lastTidyAt,
      };
    },

    /** 定时整理的到点判断：没暂停、且距上次整理已超过频率间隔（从未整理过视为已到点）。 */
    async isTidyDue(botId: string, frequency: AgentBotEvolutionFrequency): Promise<boolean> {
      const state = await readTidyState(options.homeDir(botId));
      if (state.paused) return false;
      return state.lastTidyAt === null || Date.now() - state.lastTidyAt >= FREQUENCY_MS[frequency];
    },
  };
}

export type MemoryEvolution = ReturnType<typeof createMemoryEvolution>;
