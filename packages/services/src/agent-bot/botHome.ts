import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWritePrivateTextFile } from "@zcode/shared/node";

/**
 * Never 段的标题与正文之间不空行：readSoulPurpose 按「不是标题的段落」找使命，
 * 空行会把这段正文当成一个可用的段落。
 */
const NEVER_SECTION = "## Never\n未经所有者授权，不修改工作区里的文件，不提交，不推送。\n";
const MEMORY_FILE = [
  "# 记忆",
  "",
  "<!-- 一行一条，带日期（MM-DD），最新在前；同主题改原行，不要重复加。长话题写在同目录的 <话题>.md。 -->",
  "",
].join("\n");

export function soulPath(homeDir: string): string {
  return join(homeDir, "SOUL.md");
}

/** 记忆索引放在 memory\ 子目录里（2026-12-15 起；更早的 Bot 在 home 顶层，见 ensureMemoryLayout）。 */
export function memoryIndexPath(homeDir: string): string {
  return join(homeDir, "memory", "MEMORY.md");
}

export function buildSoul(purpose: string | undefined): string {
  const mission = purpose?.trim();
  return mission ? `${mission}\n\n${NEVER_SECTION}` : NEVER_SECTION;
}

/** 身份快照由域写入，bot 改名时跟着更新。 */
export function writeBotIdentity(homeDir: string, bot: { id: string; name: string }) {
  return atomicWritePrivateTextFile(
    join(homeDir, "bot.json"),
    `${JSON.stringify({ id: bot.id, name: bot.name }, null, 2)}\n`,
  );
}

/** 初始化 bot home：身份快照、人格、harness 说明、记忆索引与空目录。 */
export async function initBotHome(
  homeDir: string,
  bot: { id: string; name: string; workspacePath: string | null; skills: string[] },
  purpose: string | undefined,
): Promise<void> {
  const soul = buildSoul(purpose);
  await Promise.all([
    mkdir(join(homeDir, "memory"), { recursive: true }),
    mkdir(join(homeDir, "skills"), { recursive: true }),
    writeBotIdentity(homeDir, bot),
    atomicWritePrivateTextFile(soulPath(homeDir), soul),
    atomicWritePrivateTextFile(join(homeDir, "AGENTS.md"), buildAgents(bot.name, soul, bot)),
    atomicWritePrivateTextFile(memoryIndexPath(homeDir), MEMORY_FILE),
  ]);
}

/**
 * 旧 Bot 的记忆索引在 home 顶层；进化第一次触到它时搬进 memory\MEMORY.md，内容原样保留。
 * 新索引已存在时不覆盖它（宿主可能已经写下新记忆），只把旧文件的行接到后面，交给下次整理去重。
 */
export async function ensureMemoryLayout(homeDir: string): Promise<string> {
  const current = memoryIndexPath(homeDir);
  const legacyPath = join(homeDir, "MEMORY.md");
  const legacy = await readFile(legacyPath, "utf8").catch(() => null);
  if (legacy === null) return current;
  const existing = await readFile(current, "utf8").catch(() => null);
  await mkdir(dirname(current), { recursive: true });
  if (existing === null) {
    await rename(legacyPath, current);
    return current;
  }
  const legacyLines = legacy
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#") && !line.startsWith("<!--"));
  const merged = `${existing.replace(/\s*$/, "\n")}${legacyLines.join("\n")}\n`;
  await atomicWritePrivateTextFile(current, merged);
  await rm(legacyPath);
  return current;
}

/**
 * 把 AGENTS.md 重新生成为当前的人格与规则。会话在 bot home 里运行，harness 会自动读入这个文件，
 * 所以人格、规则都走这里，不作为消息发进会话；SOUL.md、名称或工作区变化后、以及建会话前各同步一次。
 */
export async function syncAgentsFile(
  homeDir: string,
  bot: { name: string; workspacePath: string | null; skills: string[] },
): Promise<void> {
  const soul = await readSoulOrEmpty(homeDir);
  await atomicWritePrivateTextFile(join(homeDir, "AGENTS.md"), buildAgents(bot.name, soul, bot));
}

/** SOUL.md 里第一个不是标题的段落，即使命；没有可用段落时为 null。 */
export function readSoulPurpose(soul: string): string | null {
  const block = soul
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .find((candidate) => candidate.trim() !== "" && !/^\s*#/.test(candidate));
  return block?.trim() ?? null;
}

/** 只替换第一段（使命），保留用户写的其余内容。 */
export function replaceSoulPurpose(soul: string, purpose: string): string {
  const lines = soul.replace(/\r\n/g, "\n").split("\n");
  const end = lines.findIndex((line) => line.trim() === "" || /^\s*#/.test(line));
  const rest = lines
    .slice(end === -1 ? lines.length : end)
    .join("\n")
    .replace(/^\n+/, "");
  const mission = purpose.trim();
  if (!mission) return rest;
  return rest ? `${mission}\n\n${rest}` : `${mission}\n`;
}

export async function readSoul(homeDir: string): Promise<string> {
  return readFile(soulPath(homeDir), "utf8");
}

export async function writeSoul(homeDir: string, content: string): Promise<void> {
  await atomicWritePrivateTextFile(soulPath(homeDir), content);
}

/** 拼提示词、取使命时用：SOUL.md 被用户删掉也不该让唤醒失败。 */
export async function readSoulOrEmpty(homeDir: string): Promise<string> {
  return readSoul(homeDir).catch(() => "");
}

function buildAgents(
  name: string,
  soul: string,
  bot: { workspacePath: string | null; skills: string[] },
): string {
  return [
    `# ${name}`,
    "",
    `你是 ${name}，ZCode 里的常驻 Bot（Agent Bot）。当前目录是你的 home 目录。`,
    "",
    "## 人格与使命",
    "",
    "以下是你的 SOUL.md，它决定你是谁、怎么做事、什么不能做：",
    "",
    soul.trim(),
    "",
    "## 记忆",
    "",
    "- 你的记忆由 ZCode 替你维护，写在 `memory/MEMORY.md`：一行一条，带日期（MM-DD），最新在前。",
    "- 长话题在 `memory/<话题>.md`，索引行尾提一句文件名。需要用记忆时，自己读这些文件。",
    "",
    "## 规则",
    "",
    "- 未经所有者授权，不修改工作区里的文件，不提交，不推送。",
    ...(bot.workspacePath
      ? [`- 你的工作区是 \`${bot.workspacePath}\`，项目文件都在那里。`]
      : []),
    `- 可用技能：${bot.skills.length > 0 ? bot.skills.join("、") : "无"}。`,
    "",
    "<!-- AGENTS.md 由 ZCode 按上面的 SOUL.md 生成，手改会被覆盖；要改人格请改 SOUL.md。 -->",
    "",
  ].join("\n");
}
