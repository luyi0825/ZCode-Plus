import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { ReviewRecord } from "@zcode/shared";
import { atomicWriteText, withAtomicFileLock } from "../fs/atomicFileUtils.js";
import { getDataBaseDir, getWorkspaceHash } from "../paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

/**
 * 评审历史与评论草稿的本机持久化（docs/git/code-review-menu-design.md §6.5、§6.7、§7）。
 * 落 `<dataBaseDir>/reviews/<workspaceHash>/`：评审历史在 history.json（整体文件），
 * 草稿每条一个文件在 drafts/（发布成功后直接删文件，§6.5）。
 * 本机状态，不跨设备同步；会话原文是权威事实，这份文件是可重建的投影。
 */

const logger = createServiceLogger("reviewHistoryStore");

const prioritySchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

const findingStateSchema = z.enum([
  "open",
  "fixing",
  "recheck",
  "fixed",
  "published",
  "ignored",
  "dismissed",
]);

const commentAnchorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), path: z.string().min(1) }),
  z.object({
    kind: z.literal("line"),
    path: z.string().min(1),
    line: z.number().int().min(1),
    side: z.enum(["left", "right"]),
  }),
  z.object({
    kind: z.literal("range"),
    path: z.string().min(1),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    side: z.enum(["left", "right"]),
  }),
]);

const pullRequestRefSchema = z.object({
  host: z.enum(["github", "gitlab"]),
  owner: z.string().min(1),
  repo: z.string().min(1),
  number: z.number().int().min(1),
  headSha: z.string().min(1),
  baseBranch: z.string().min(1),
  headBranch: z.string().min(1),
});

const reviewFindingSchema = z.object({
  // 空串 = 归属不明（ATTR-01），人指定后回填。
  findingId: z.string().min(1),
  repoRoot: z.string(),
  file: z.string().min(1),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
  priority: prioritySchema,
  title: z.string().min(1),
  detail: z.string(),
  suggestion: z.string().optional(),
  state: findingStateSchema,
  // v6 增量（§8.3、§8.4、§10.5）：全部可选，旧记录缺省即为未标注。
  disposition: z.enum(["fix", "pub"]).optional(),
  fixPlan: z.string().optional(),
  fixDiff: z.string().optional(),
  userNote: z.string().optional(),
  commentText: z.string().optional(),
  publishedCommentId: z.string().optional(),
  publishedCommentUrl: z.string().optional(),
  fixSessionId: z.string().optional(),
});

const crConfigSchema = z.object({
  workflow: z.string(),
  skill: z.string().optional(),
  customPrompt: z.string().optional(),
  acp: z.string().optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
});

const reviewRecordRepoSchema = z.object({
  repoRoot: z.string().min(1),
  workspacePath: z.string().min(1),
  workspaceInRepoPath: z.string(),
});

const reviewRecordSchema = z.object({
  reviewId: z.string().min(1),
  sessionId: z.string().min(1),
  createdAt: z.number(),
  // 评审目标形状随评审来源演化，这里只要求是对象；发现项与 findingId 才是稳定键。
  target: z.record(z.string(), z.unknown()),
  repos: z.array(reviewRecordRepoSchema),
  reviewedCommitSha: z.string().min(1).optional(),
  findings: z.array(reviewFindingSchema),
  // v6 增量（§10.3）：展示标题 / 处理方式 / 发布模式 / 本次配置快照。
  title: z.string().optional(),
  subtitle: z.string().optional(),
  handlingMode: z.enum(["fix", "pub"]).optional(),
  publishMode: z.enum(["confirm", "auto"]).optional(),
  // v7.3 增量（§8.7 自动修复）：门槛与编排状态，全部可选。
  autoFixPriority: prioritySchema.optional(),
  autoFix: z
    .object({
      status: z.enum(["pending", "dispatched", "done", "failed"]),
      fixSessionId: z.string().min(1).optional(),
      reason: z.string().optional(),
      updatedAt: z.number(),
    })
    .optional(),
  runConfig: crConfigSchema.optional(),
  // v7 增量（§3.1c 分账）：发起来源与宿主会话；缺省按 review-center（存量兼容）。
  origin: z.enum(["session", "review-center"]).optional(),
  originSessionId: z.string().optional(),
  // v7.2 增量（SESSPROJ-01）：发起时选择的会话项目名（新会话归属；会话 tab 分组键）。
  sessionProject: z.string().optional(),
});

const reviewHistoryFileSchema = z.object({
  version: z.literal(1),
  reviews: z.array(reviewRecordSchema),
});

export type ReviewHistoryFile = z.infer<typeof reviewHistoryFileSchema>;

export const reviewDraftFileSchema = z.object({
  draftId: z.string().min(1),
  anchor: commentAnchorSchema.optional(),
  body: z.string().min(1),
  ref: pullRequestRefSchema,
  createdAt: z.number(),
});

export type StoredReviewDraft = z.infer<typeof reviewDraftFileSchema>;

/** workspaceKey 的文件名安全化复用 session 持久化的 hash 规则（§6.5）。 */
function getReviewDirectory(workspacePath: string, workspaceIdentity?: string): string {
  return join(getDataBaseDir(), "reviews", getWorkspaceHash(workspacePath, workspaceIdentity));
}

function getHistoryFile(workspacePath: string, workspaceIdentity?: string): string {
  return join(getReviewDirectory(workspacePath, workspaceIdentity), "history.json");
}

export function getDraftDirectory(workspacePath: string, workspaceIdentity?: string): string {
  return join(getReviewDirectory(workspacePath, workspaceIdentity), "drafts");
}

/** 读历史文件：不存在返回 null；内容损坏（手改/写坏）等价于"从未记录"，warn 后重建。 */
async function readHistoryFile(filePath: string): Promise<ReviewHistoryFile | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") {
      return null;
    }
    logger.warn(undefined, "read review history failed:", error);
    return null;
  }
  try {
    return reviewHistoryFileSchema.parse(JSON.parse(raw));
  } catch (cause) {
    logger.warn(undefined, "invalid review history json, treating as missing. error:", cause);
    return null;
  }
}

/**
 * 历史文件的读-改-写必须串行：登记评审、登记发现项与状态机更新可能并发到达
 * （评审会话完成回调与用户操作并存），用文件锁保证单 workspace 内不丢写。
 */
export async function withReviewHistory(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  task: (file: ReviewHistoryFile) => ReviewHistoryFile | Promise<ReviewHistoryFile>,
): Promise<ReviewHistoryFile> {
  const filePath = getHistoryFile(workspacePath, workspaceIdentity);
  // 文件锁是目录形态，其父目录必须先存在，否则锁本身创建失败。
  await mkdir(dirname(filePath), { recursive: true });
  // 外层 withAtomicFileLock 已持有同一把锁；内部原子写必须关闭再取锁，否则自等死锁。
  return await withAtomicFileLock(filePath, async () => {
    const current =
      (await readHistoryFile(filePath)) ??
      ({ version: 1, reviews: [] } satisfies ReviewHistoryFile);
    const next = await task(current);
    await atomicWriteText(filePath, JSON.stringify(next, null, 2), { useFileLock: false });
    return next;
  });
}

/** 读当前记录列表（不加锁的只读快照，供列表展示）。 */
export async function readReviewRecords(
  workspacePath: string,
  workspaceIdentity?: string,
): Promise<ReviewRecord[]> {
  const file = await readHistoryFile(getHistoryFile(workspacePath, workspaceIdentity));
  return (file?.reviews ?? []).map((record) => ({
    reviewId: record.reviewId,
    sessionId: record.sessionId,
    createdAt: record.createdAt,
    // target 在落盘时是 opaque 对象（发现项与 findingId 才是稳定键）；读回时恢复 union 形状。
    target: record.target as ReviewRecord["target"],
    repos: record.repos,
    reviewedCommitSha: record.reviewedCommitSha,
    findings: record.findings,
    ...(record.title !== undefined ? { title: record.title } : {}),
    ...(record.subtitle !== undefined ? { subtitle: record.subtitle } : {}),
    ...(record.handlingMode !== undefined ? { handlingMode: record.handlingMode } : {}),
    ...(record.publishMode !== undefined ? { publishMode: record.publishMode } : {}),
    ...(record.runConfig !== undefined ? { runConfig: record.runConfig } : {}),
    ...(record.origin !== undefined ? { origin: record.origin } : {}),
    ...(record.originSessionId !== undefined ? { originSessionId: record.originSessionId } : {}),
    ...(record.sessionProject !== undefined ? { sessionProject: record.sessionProject } : {}),
    ...(record.autoFixPriority !== undefined ? { autoFixPriority: record.autoFixPriority } : {}),
    ...(record.autoFix !== undefined ? { autoFix: record.autoFix } : {}),
  }));
}

/**
 * v7 §3.1d worktree 删除联动清理：遍历全部 workspace 的 history.json 按 worktreePath 删除
 * scope.kind=worktree 的记录。worktree CR 可能从任意打开的 workspace 审查中心发起（记录挂
 * 发起 workspace），删除方拿不到发起 workspace 列表，按「所有 workspace GC」口径清理；
 * 单文件读-改-写走既有 withReviewHistory 串行锁。目录形态（<hash>）不解析回 workspace。
 */
export async function deleteReviewsByWorktreeEverywhere(worktreePath: string): Promise<number> {
  const reviewsRoot = join(getDataBaseDir(), "reviews");
  let entries: string[];
  try {
    entries = await readdir(reviewsRoot);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    // 逐 workspace 尝试（目录名 = workspace hash）；非目录 / 无 history.json / 解析失败
    // 都在 catch 里跳过——清理是尽力而为的生命周期联动，不因个别文件中断。
    const historyFile = join(reviewsRoot, entry, "history.json");
    try {
      await withAtomicFileLock(historyFile, async () => {
        const raw = await readFile(historyFile, "utf-8");
        const file = reviewHistoryFileSchema.parse(JSON.parse(raw));
        const kept = file.reviews.filter((record) => {
          // target = { scope, source }：归属键在内层 scope（与 deleteReviewsByWorktree 同构）。
          const scope = (record.target as { scope?: { kind?: string; worktreePath?: string } })
            .scope;
          const hit = scope?.kind === "worktree" && scope.worktreePath === worktreePath;
          if (hit) removed += 1;
          return !hit;
        });
        await atomicWriteText(
          historyFile,
          JSON.stringify({ version: 1, reviews: kept } satisfies ReviewHistoryFile, null, 2),
          { useFileLock: false },
        );
      });
    } catch {
      continue;
    }
  }
  return removed;
}

export function newDraftId(): string {
  return `draft-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function newFindingId(sessionId: string, ordinal: number): string {
  // §6.7：finding-<sessionId>-<序号>，只要求生成后不再变。
  return `finding-${sessionId}-${ordinal}`;
}

export async function readDrafts(
  workspacePath: string,
  workspaceIdentity?: string,
): Promise<StoredReviewDraft[]> {
  const dir = getDraftDirectory(workspacePath, workspaceIdentity);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const drafts: StoredReviewDraft[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".json")) {
      continue;
    }
    try {
      const raw = await readFile(join(dir, entry), "utf-8");
      drafts.push(reviewDraftFileSchema.parse(JSON.parse(raw)));
    } catch (cause) {
      // 单条草稿损坏不拖垮整表：warn 后跳过，用户可在草稿列表里看到其余草稿。
      logger.warn(undefined, "invalid review draft json, skipping:", cause);
    }
  }
  return drafts;
}

export async function writeDraft(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  draft: StoredReviewDraft,
): Promise<void> {
  const dir = getDraftDirectory(workspacePath, workspaceIdentity);
  await mkdir(dir, { recursive: true });
  await atomicWriteText(join(dir, `${draft.draftId}.json`), JSON.stringify(draft, null, 2));
}

/** 发布成功后清除该草稿（§6.5 生命周期）；文件不存在视为已清除。 */
export async function deleteDraft(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  draftId: string,
): Promise<void> {
  const safeId = draftId.replace(/[^a-zA-Z0-9-]/g, "");
  if (safeId !== draftId || safeId.length === 0) {
    // draftId 只在本机生成；拒绝非预期形态，避免拼进路径。
    throw new Error(`Unexpected review draft id: ${draftId}`);
  }
  await rm(join(getDraftDirectory(workspacePath, workspaceIdentity), `${safeId}.json`), {
    force: true,
  });
}
