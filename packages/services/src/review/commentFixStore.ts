import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CommentFixListRequest, CommentFixUpsertRequest, GitCommentFix } from "@zcode/shared";
import { pullRequestRefKey } from "@zcode/shared";
import { atomicWriteText, withAtomicFileLock } from "../fs/atomicFileUtils.js";
import { getDataBaseDir } from "../paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

/**
 * Git 评论本地修复层的本机持久化（docs/git/code-review-menu-design.md §10.5）。
 * 落 `<dataBaseDir>/reviews/comment-fixes.json`（全局单文件，按 MR 键 → discussionId 分桶）；
 * 修复态是本地进度标注，不写平台评论；同一 MR 从本地 / 外部作用域进入共享同一份修复状态。
 */

const logger = createServiceLogger("commentFixStore");

const gitCommentFixSchema = z.object({
  discussionId: z.string().min(1),
  fixState: z.enum(["open", "fixing", "recheck", "fixed"]),
  fixPlan: z.string().optional(),
  fixDiff: z.string().optional(),
  userNote: z.string().optional(),
  fixSessionId: z.string().optional(),
});

const commentFixFileSchema = z.object({
  version: z.literal(1),
  /** 外层键 = pullRequestRefKey（host:owner/repo#number）。 */
  fixes: z.record(z.string(), z.record(z.string(), gitCommentFixSchema)),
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

export async function listCommentFixes(
  params: CommentFixListRequest,
): Promise<Record<string, GitCommentFix>> {
  const file = await readCommentFixFile();
  return file.fixes[pullRequestRefKey(params.ref, params.hostname)] ?? {};
}

export async function upsertCommentFix(params: CommentFixUpsertRequest): Promise<void> {
  const filePath = getCommentFixFile();
  await withAtomicFileLock(filePath, async () => {
    const current = await readCommentFixFile();
    const refKey = pullRequestRefKey(params.ref, params.hostname);
    const forRef = { ...(current.fixes[refKey] ?? {}) };
    forRef[params.fix.discussionId] = params.fix;
    await atomicWriteText(
      filePath,
      JSON.stringify(
        { version: 1, fixes: { ...current.fixes, [refKey]: forRef } } satisfies CommentFixFile,
        null,
        2,
      ),
      { useFileLock: false },
    );
  });
}
