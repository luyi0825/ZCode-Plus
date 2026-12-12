import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { RepoGroupsStore } from "@zcode/shared";
import { atomicWriteText, withAtomicFileLock } from "../fs/atomicFileUtils.js";
import { getDataBaseDir } from "../paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

/**
 * 仓库分组与标星的本机持久化（docs/git/code-review-menu-design.md §3.1、§10.6，v7）。
 * 落 `<dataBaseDir>/reviews/repo-groups.json`（全局单文件，同 repos.json 的本机偏好性质）。
 * 键沿用按仓库左列卡的 key（`local:<repoRoot>` / `remote:<host>:<hostname>:<owner>/<repo>`）。
 * 标星 v7 起从页面内存态迁入此存储（刷新不丢）；MR 标星（键 `<owner>/<repo>#<number>`）
 * 2026-12-08 起同文件落盘。
 */

const logger = createServiceLogger("repoGroupsStore");

const repoGroupsFileSchema = z.object({
  version: z.literal(1),
  groups: z.array(z.string().min(1)),
  assignment: z.record(z.string().min(1), z.string().min(1)),
  starred: z.record(z.string().min(1), z.boolean()),
  // 旧文件（v7 起的仓库分组 / 标星）没有该字段：缺省为空，不算无效文件。
  starredMrs: z.record(z.string().min(1), z.boolean()).default({}),
});

type RepoGroupsFile = z.infer<typeof repoGroupsFileSchema>;

function getRepoGroupsFile(): string {
  return join(getDataBaseDir(), "reviews", "repo-groups.json");
}

async function readRepoGroups(): Promise<RepoGroupsFile> {
  let raw: string;
  try {
    raw = await readFile(getRepoGroupsFile(), "utf-8");
  } catch {
    return { version: 1, groups: [], assignment: {}, starred: {}, starredMrs: {} };
  }
  try {
    return repoGroupsFileSchema.parse(JSON.parse(raw));
  } catch (cause) {
    logger.warn(undefined, "invalid repo-groups.json, treating as empty:", cause);
    return { version: 1, groups: [], assignment: {}, starred: {}, starredMrs: {} };
  }
}

export async function listRepoGroups(): Promise<RepoGroupsStore> {
  return await readRepoGroups();
}

async function writeRepoGroups(next: RepoGroupsFile): Promise<void> {
  // 外层 withAtomicFileLock 已持有同一把锁；内部原子写必须关闭再取锁，否则自等死锁
  // （与 reviewHistoryStore.withReviewHistory 同一坑，注释见彼处）。
  await atomicWriteText(getRepoGroupsFile(), JSON.stringify(next, null, 2), {
    useFileLock: false,
  });
}

/** 文件锁是目录形态，父目录（reviews/）必须先存在——首个调用方可能先于任何 workspace 历史落盘。 */
async function ensureReviewsDir(): Promise<void> {
  await mkdir(dirname(getRepoGroupsFile()), { recursive: true });
}

/** 组名不存在时追加；assignment 只允许指向存在的组（不猜组名拼写）。 */
function ensureGroup(current: RepoGroupsFile, group: string): RepoGroupsFile {
  if (current.groups.includes(group)) {
    return current;
  }
  return { ...current, groups: [...current.groups, group] };
}

/** 仓库键归入分组；group=null 移出（组内最后一个成员移出后空组保留，由用户显式管理）。 */
export async function setRepoGroup(repoKey: string, group: string | null): Promise<void> {
  const filePath = getRepoGroupsFile();
  await ensureReviewsDir();
  await withAtomicFileLock(filePath, async () => {
    let next = await readRepoGroups();
    if (group !== null) {
      next = ensureGroup(next, group);
      next = { ...next, assignment: { ...next.assignment, [repoKey]: group } };
    } else {
      const { [repoKey]: _removed, ...assignment } = next.assignment;
      next = { ...next, assignment };
    }
    await writeRepoGroups(next);
  });
}

/** v7.2：新建空分组（列表头「新建分组」入口；组名已存在时幂等返回，不报错）。 */
export async function addRepoGroup(group: string): Promise<void> {
  const filePath = getRepoGroupsFile();
  await ensureReviewsDir();
  await withAtomicFileLock(filePath, async () => {
    const current = await readRepoGroups();
    await writeRepoGroups(ensureGroup(current, group));
  });
}

export async function setRepoStarred(repoKey: string, starred: boolean): Promise<void> {
  const filePath = getRepoGroupsFile();
  await ensureReviewsDir();
  await withAtomicFileLock(filePath, async () => {
    const current = await readRepoGroups();
    const next: RepoGroupsFile = {
      ...current,
      starred: { ...current.starred, [repoKey]: starred },
    };
    await writeRepoGroups(next);
  });
}

/** MR 标星落盘（2026-12-08）：键 `<owner>/<repo>#<number>`，与仓库标星同文件同锁。 */
export async function setMrStarred(mrKey: string, starred: boolean): Promise<void> {
  const filePath = getRepoGroupsFile();
  await ensureReviewsDir();
  await withAtomicFileLock(filePath, async () => {
    const current = await readRepoGroups();
    const next: RepoGroupsFile = {
      ...current,
      starredMrs: { ...current.starredMrs, [mrKey]: starred },
    };
    await writeRepoGroups(next);
  });
}

/** 删除分组：组内成员归回未分组；标星不动（正交，标星不随分组删除丢）。 */
export async function removeRepoGroup(group: string): Promise<void> {
  const filePath = getRepoGroupsFile();
  await ensureReviewsDir();
  await withAtomicFileLock(filePath, async () => {
    const current = await readRepoGroups();
    const assignment: RepoGroupsFile["assignment"] = {};
    for (const [key, value] of Object.entries(current.assignment)) {
      if (value !== group) {
        assignment[key] = value;
      }
    }
    await writeRepoGroups({
      ...current,
      groups: current.groups.filter((name) => name !== group),
      assignment,
    });
  });
}
