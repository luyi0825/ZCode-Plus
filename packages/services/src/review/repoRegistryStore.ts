import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { PullRequestRepoIdentity, RegisteredRepo } from "@zcode/shared";
import { pullRequestRepoKey } from "@zcode/shared";
import { atomicWriteText, withAtomicFileLock } from "../fs/atomicFileUtils.js";
import { getDataBaseDir } from "../paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

/**
 * 远程仓库注册表的本机持久化（docs/git/code-review-menu-design.md §7.1）。
 * 落 `<dataBaseDir>/reviews/repos.json`（全局单文件）；S4 免 clone 列 MR 的仓库来源。
 */

const logger = createServiceLogger("repoRegistryStore");

const repoIdentitySchema = z.object({
  host: z.enum(["github", "gitlab"]),
  hostname: z.string().optional(),
  owner: z.string().min(1),
  repo: z.string().min(1),
});

const repoRegistryFileSchema = z.object({
  version: z.literal(1),
  repos: z.array(
    z.object({
      identity: repoIdentitySchema,
      label: z.string().optional(),
      addedAt: z.number(),
    }),
  ),
});

type RepoRegistryFile = z.infer<typeof repoRegistryFileSchema>;

function getRepoRegistryFile(): string {
  return join(getDataBaseDir(), "reviews", "repos.json");
}

async function readRepoRegistry(): Promise<RepoRegistryFile> {
  let raw: string;
  try {
    raw = await readFile(getRepoRegistryFile(), "utf-8");
  } catch {
    return { version: 1, repos: [] };
  }
  try {
    return repoRegistryFileSchema.parse(JSON.parse(raw));
  } catch (cause) {
    logger.warn(undefined, "invalid repos.json, treating as empty:", cause);
    return { version: 1, repos: [] };
  }
}

export async function listRegisteredRepos(): Promise<RegisteredRepo[]> {
  const file = await readRepoRegistry();
  return file.repos;
}

/** 同一 identity 重复添加只保留一条（按稳定键去重），label 可被更新。 */
export async function addRegisteredRepo(
  repo: PullRequestRepoIdentity,
  label?: string,
): Promise<void> {
  const filePath = getRepoRegistryFile();
  await withAtomicFileLock(filePath, async () => {
    const current = await readRepoRegistry();
    const key = pullRequestRepoKey(repo);
    const rest = current.repos.filter((entry) => pullRequestRepoKey(entry.identity) !== key);
    const existing = current.repos.find((entry) => pullRequestRepoKey(entry.identity) === key);
    const next: RegisteredRepo = {
      identity: repo,
      addedAt: existing?.addedAt ?? Date.now(),
      ...(label !== undefined
        ? { label }
        : existing?.label !== undefined
          ? { label: existing.label }
          : {}),
    };
    await atomicWriteText(
      filePath,
      JSON.stringify({ version: 1, repos: [next, ...rest] } satisfies RepoRegistryFile, null, 2),
      { useFileLock: false },
    );
  });
}

export async function removeRegisteredRepo(repo: PullRequestRepoIdentity): Promise<void> {
  const filePath = getRepoRegistryFile();
  await withAtomicFileLock(filePath, async () => {
    const current = await readRepoRegistry();
    const key = pullRequestRepoKey(repo);
    const repos = current.repos.filter((entry) => pullRequestRepoKey(entry.identity) !== key);
    await atomicWriteText(
      filePath,
      JSON.stringify({ version: 1, repos } satisfies RepoRegistryFile, null, 2),
      { useFileLock: false },
    );
  });
}
