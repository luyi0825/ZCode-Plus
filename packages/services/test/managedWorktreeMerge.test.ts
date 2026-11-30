// 合并回当前分支的回归测试（docs/git/worktree.md §3.13、§8.4）。
// 用真实 git 仓库 + 受管布局验证：防丢引用、fast-forward / merge commit 判定、
// 结构化错误（dirty / target-dirty / target-detached / nothing）与 listMergeStatuses。
import { afterAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitCommandProvider } from "../src/git/providers/gitCommandProvider.js";
import { createGitWorktreeRepo } from "../src/git/managed-worktree/gitWorktreeRepo.js";
import type { GitWorktreeRepo } from "../src/git/managed-worktree/contract.js";

const commandProvider = createGitCommandProvider();
const tempDirs: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await commandProvider.run({ cwd, args, timeoutMs: 60_000 });
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}

interface Fixture {
  /** 主 checkout 路径。 */
  sourcePath: string;
  worktreeRepo: GitWorktreeRepo;
  /** create() 建好的受管 worktree（detached HEAD）。 */
  worktreePath: string;
  bucket: string;
  dataBaseDir: string;
}

async function setup(): Promise<Fixture> {
  const dataBaseDir = await mkdtemp(join(tmpdir(), "zcode-wt-merge-"));
  tempDirs.push(dataBaseDir);
  const sourcePath = join(dataBaseDir, "repo");
  const worktreeRepo = createGitWorktreeRepo({
    commandProvider,
    dataBaseDir: () => dataBaseDir,
  });
  // spawn 的 cwd 必须先存在，否则 Windows 上直接 ENOENT（git init 不会替 spawn 建目录）。
  await mkdir(sourcePath, { recursive: true });
  await git(sourcePath, ["init", "--initial-branch=main"]);
  await git(sourcePath, ["config", "user.email", "test@example.com"]);
  await git(sourcePath, ["config", "user.name", "zcode-test"]);
  await writeFile(join(sourcePath, "base.txt"), "base\n");
  await git(sourcePath, ["add", "."]);
  await git(sourcePath, ["commit", "-m", "base"]);
  const created = await worktreeRepo.create({ sourcePath });
  if (!created.ok) throw new Error(`worktree create failed: ${JSON.stringify(created.error)}`);
  return {
    sourcePath,
    worktreeRepo,
    worktreePath: created.worktree.path,
    bucket: created.worktree.bucket,
    dataBaseDir,
  };
}

async function commitFile(cwd: string, name: string, content: string, message: string) {
  await writeFile(join(cwd, name), content);
  await git(cwd, ["add", "--", name]);
  await git(cwd, ["commit", "-m", message]);
}

function head(cwd: string) {
  // Windows 下 git 输出是 CRLF，SHA 必须去掉行尾符再参与后续比较与 rev-list 区间。
  return git(cwd, ["rev-parse", "HEAD"]).then((sha) => sha.trim());
}

describe("GitWorktreeRepo mergeIntoCurrentBranch", () => {
  afterAll(async () => {
    // Windows 上 worktree 删除需要先 prune；直接递归删临时目录并让 OS 回收。
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it("fast-forward 合并后主分支推进，detached 提交由 zcode/wt-<bucket> 引用", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    const worktreeHead = await head(fixture.worktreePath);

    const result = await fixture.worktreeRepo.mergeIntoCurrentBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    expect(result).toEqual({ ok: true, mode: "fast-forward", mergedCount: 1 });
    // 主 checkout 分支推进到 worktree 提交（merge 在主 checkout 上执行，§8.4）。
    expect(await head(fixture.sourcePath)).toBe(worktreeHead);
    // 防丢引用：worktree 删除后提交仍可寻回（§3.13 第 1 步）。
    const guardRef = await git(
      fixture.sourcePath,
      ["for-each-ref", `refs/heads/zcode/wt-${fixture.bucket}`, "--format=%(objectname)"],
    );
    expect(guardRef.trim()).toBe(worktreeHead);
  });

  it("两侧分叉时生成 merge commit，HEAD 是新提交", async () => {
    const fixture = await setup();
    await commitFile(fixture.sourcePath, "main-side.txt", "main\n", "main side");
    await commitFile(fixture.worktreePath, "wt-side.txt", "wt\n", "worktree side");
    const worktreeHead = await head(fixture.worktreePath);

    const result = await fixture.worktreeRepo.mergeIntoCurrentBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    expect(result).toEqual({ ok: true, mode: "merge", mergedCount: 1 });
    const newHead = await head(fixture.sourcePath);
    expect(newHead).not.toBe(worktreeHead);
    // 新提交包含两侧改动。
    expect(await git(fixture.sourcePath, ["cat-file", "-t", "HEAD:wt-side.txt"])).toContain(
      "blob",
    );
  });

  it("worktree 无新提交时返回 merge-nothing（幂等）", async () => {
    const fixture = await setup();
    const result = await fixture.worktreeRepo.mergeIntoCurrentBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });
    expect(result).toEqual({ ok: false, error: { code: "merge-nothing" } });
  });

  it("worktree 有未提交改动时返回 merge-dirty，不推进主分支", async () => {
    const fixture = await setup();
    const before = await head(fixture.sourcePath);
    await writeFile(join(fixture.worktreePath, "dirty.txt"), "dirty\n");

    const result = await fixture.worktreeRepo.mergeIntoCurrentBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    expect(result).toEqual({ ok: false, error: { code: "merge-dirty" } });
    expect(await head(fixture.sourcePath)).toBe(before);
  });

  it("主 checkout 有未提交改动时返回 merge-target-dirty", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    await writeFile(join(fixture.sourcePath, "local.txt"), "local\n");

    const result = await fixture.worktreeRepo.mergeIntoCurrentBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    expect(result).toEqual({ ok: false, error: { code: "merge-target-dirty" } });
  });

  it("主 checkout detached 时返回 merge-target-detached", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    await git(fixture.sourcePath, ["checkout", "--detach", "HEAD"]);

    const result = await fixture.worktreeRepo.mergeIntoCurrentBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    expect(result).toEqual({ ok: false, error: { code: "merge-target-detached" } });
  });

  it("两侧改同一文件时返回 merge-conflict，detail 附冲突文件与手动命令", async () => {
    const fixture = await setup();
    await commitFile(fixture.sourcePath, "base.txt", "main change\n", "main side");
    await commitFile(fixture.worktreePath, "base.txt", "worktree change\n", "worktree side");
    const before = await head(fixture.sourcePath);

    const result = await fixture.worktreeRepo.mergeIntoCurrentBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    if (!result.ok) throw new Error("expected merge-conflict error");
    expect(result.error.code).toBe("merge-conflict");
    expect(result.error.detail).toContain("base.txt");
    expect(result.error.detail).toContain("git merge");
    // 预检失败不产生半状态：主分支不动、无残留合并现场。
    expect(await head(fixture.sourcePath)).toBe(before);
    expect(await git(fixture.sourcePath, ["status", "--porcelain"])).toBe("");
  });
});

describe("GitWorktreeRepo listMergeStatuses", () => {
  afterAll(async () => {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it("ahead 与目标分支实时计算；head 未知时状态仍带目标信息", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    const worktreeHead = await head(fixture.worktreePath);
    const targetHead = await head(fixture.sourcePath);

    const statuses = await fixture.worktreeRepo.listMergeStatuses({
      sourcePath: fixture.sourcePath,
      worktrees: [
        { path: fixture.worktreePath, head: worktreeHead },
        { path: join(fixture.dataBaseDir, "missing"), head: null },
      ],
    });

    expect(statuses).toEqual([
      {
        path: fixture.worktreePath,
        status: { targetBranch: "main", targetHead, ahead: 1 },
      },
      { path: join(fixture.dataBaseDir, "missing"), status: null },
    ]);
  });
});
