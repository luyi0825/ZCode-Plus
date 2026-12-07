import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type {
  CommentAutoFixClaimRequest,
  CommentAutoFixSwitch,
  CommentAutoFixSwitchSetRequest,
  CommentFixListRequest,
  CommentFixUpsertRequest,
  GitCommentFix,
} from "@zcode/shared";
import { pullRequestRefKey } from "@zcode/shared";
import { atomicWriteText, withAtomicFileLock } from "../fs/atomicFileUtils.js";
import { getDataBaseDir } from "../paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

/**
 * Git 评论本地修复层的本机持久化（docs/git/code-review-menu-design.md §10.5、§8.7）。
 * 落 `<dataBaseDir>/reviews/comment-fixes.json`（全局单文件，按 MR 键 → discussionId 分桶）；
 * 修复态是本地进度标注，不写平台评论；同一 MR 从本地 / 外部作用域进入共享同一份修复状态。
 * v7.3 起同一文件还保存 PR 评论自动修复的开关（顶层 autoFix，键同上）。
 */

const logger = createServiceLogger("commentFixStore");

const gitCommentFixSchema = z.object({
  discussionId: z.string().min(1),
  fixState: z.enum(["open", "fixing", "recheck", "fixed"]),
  fixPlan: z.string().optional(),
  fixDiff: z.string().optional(),
  userNote: z.string().optional(),
  fixSessionId: z.string().optional(),
  // v7.3 增量（§8.7 功能二）：自动批次标记与闭环留痕。
  autoBatch: z.boolean().optional(),
  pushedSha: z.string().optional(),
  replyCommentId: z.string().optional(),
});

const commentAutoFixSwitchSchema = z.object({
  enabled: z.boolean(),
  number: z.number().int().min(1),
  workspacePath: z.string().min(1),
  headBranch: z.string().min(1),
  roundsDate: z.string(),
  roundsCount: z.number().int().min(0),
  updatedAt: z.number(),
});

const commentFixFileSchema = z.object({
  version: z.literal(1),
  /** 外层键 = pullRequestRefKey（host:owner/repo#number）。 */
  fixes: z.record(z.string(), z.record(z.string(), gitCommentFixSchema)),
  /** v7.3：PR 评论自动修复开关，键同 fixes；旧文件没有该字段。 */
  autoFix: z.record(z.string(), commentAutoFixSwitchSchema).optional(),
});

type CommentFixFile = z.infer<typeof commentFixFileSchema>;

function getCommentFixFile(): string {
  return join(getDataBaseDir(), "reviews", "comment-fixes.json");
}

async function readCommentFixFile(): Promise<CommentFixFile> {
  let raw: string;
  try {
    raw = await readFile(getCommentFixFile(), "utf-8");
  } catch {
    return { version: 1, fixes: {} };
  }
  try {
    return commentFixFileSchema.parse(JSON.parse(raw));
  } catch (cause) {
    logger.warn(undefined, "invalid comment-fixes json, treating as empty:", cause);
    return { version: 1, fixes: {} };
  }
}

/**
 * comment-fixes.json 的读-改-写，靠文件锁串行。锁是目录形态，父目录必须先存在，
 * 否则全新数据目录下第一次写入时锁本身创建失败。
 */
async function updateCommentFixFile(
  task: (current: CommentFixFile) => CommentFixFile,
): Promise<void> {
  const filePath = getCommentFixFile();
  await mkdir(dirname(filePath), { recursive: true });
  await withAtomicFileLock(filePath, async () => {
    const next = task(await readCommentFixFile());
    await atomicWriteText(filePath, JSON.stringify(next, null, 2), { useFileLock: false });
  });
}

export async function listCommentFixes(
  params: CommentFixListRequest,
): Promise<Record<string, GitCommentFix>> {
  const file = await readCommentFixFile();
  return file.fixes[pullRequestRefKey(params.ref, params.hostname)] ?? {};
}

export async function upsertCommentFix(params: CommentFixUpsertRequest): Promise<void> {
  const refKey = pullRequestRefKey(params.ref, params.hostname);
  await updateCommentFixFile((current) => ({
    // autoFix 是同一文件顶层的另一个字段，原样带上。
    ...current,
    fixes: {
      ...current.fixes,
      [refKey]: { ...current.fixes[refKey], [params.fix.discussionId]: params.fix },
    },
  }));
}

/** 每个 MR 每天最多自动修复的轮数（§8.7 功能二），防止评审机器人反复挑刺。 */
export const COMMENT_AUTO_FIX_MAX_ROUNDS_PER_DAY = 5;

export async function listCommentAutoFixSwitches(): Promise<CommentAutoFixSwitch[]> {
  const file = await readCommentFixFile();
  return Object.entries(file.autoFix ?? {}).map(([key, state]) => ({ key, ...state }));
}

export async function setCommentAutoFixSwitch(
  params: CommentAutoFixSwitchSetRequest,
): Promise<void> {
  await updateCommentFixFile((current) => {
    const autoFix = { ...current.autoFix };
    if (!params.enabled) {
      // 关闭只把开关置为关，保留当日轮数：同一天内重新打开不能绕过每日上限。
      const previous = autoFix[params.key];
      if (previous) autoFix[params.key] = { ...previous, enabled: false, updatedAt: Date.now() };
    } else {
      // 同一天内关了再开要保留当日轮数，否则可以靠反复开关绕过每日上限。
      const previous = autoFix[params.key];
      autoFix[params.key] = {
        enabled: true,
        number: params.number,
        workspacePath: params.workspacePath,
        headBranch: params.headBranch,
        roundsDate: previous?.roundsDate ?? "",
        roundsCount: previous?.roundsCount ?? 0,
        updatedAt: Date.now(),
      };
    }
    return { ...current, autoFix };
  });
}

/** 每日轮数按用户所在时区的自然日计算。 */
function localDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate(),
  ).padStart(2, "0")}`;
}

export async function claimCommentAutoFixThreads(
  params: CommentAutoFixClaimRequest,
): Promise<string[]> {
  let claimed: string[] = [];
  await updateCommentFixFile((current) => {
    const switchState = current.autoFix?.[params.key];
    // 开关已关闭或当日轮数已用完：不占线程，文件不改。
    if (!switchState?.enabled) return current;
    const today = localDate();
    const roundsToday = switchState.roundsDate === today ? switchState.roundsCount : 0;
    if (roundsToday >= COMMENT_AUTO_FIX_MAX_ROUNDS_PER_DAY) return current;
    const refKey = pullRequestRefKey(params.ref, params.hostname);
    const forRef = { ...current.fixes[refKey] };
    claimed = params.discussionIds.filter((discussionId) => {
      const existing = forRef[discussionId];
      // 只占从未处理过的线程，或上一轮整批退回、认领后没建成会话的自动批次线程。
      if (!existing) return true;
      if (!existing.autoBatch) return false;
      return (
        existing.fixState === "open" ||
        (existing.fixState === "fixing" && !existing.fixSessionId)
      );
    });
    if (claimed.length === 0) return current;
    for (const discussionId of claimed) {
      // 占位没有 fixSessionId：修复会话建成后补上，建不成则退回 open。
      forRef[discussionId] = { discussionId, fixState: "fixing", autoBatch: true };
    }
    return {
      ...current,
      fixes: { ...current.fixes, [refKey]: forRef },
      autoFix: {
        ...current.autoFix,
        [params.key]: {
          ...switchState,
          roundsDate: today,
          roundsCount: roundsToday + 1,
          updatedAt: Date.now(),
        },
      },
    };
  });
  return claimed;
}
