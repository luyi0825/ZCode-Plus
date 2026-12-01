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

describe("GitWorktreeRepo mergeIntoBranch", () => {
  afterAll(async () => {
    // Windows 上 worktree 删除需要先 prune；直接递归删临时目录并让 OS 回收。
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it("fast-forward 合并后主分支推进，detached 提交由 zcode/wt-<bucket> 引用", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    const worktreeHead = await head(fixture.worktreePath);

    const result = await fixture.worktreeRepo.mergeIntoBranch({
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

    const result = await fixture.worktreeRepo.mergeIntoBranch({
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
    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });
    expect(result).toEqual({ ok: false, error: { code: "merge-nothing" } });
  });

  it("worktree 有未提交改动时返回 merge-dirty，不推进主分支", async () => {
    const fixture = await setup();
    const before = await head(fixture.sourcePath);
    await writeFile(join(fixture.worktreePath, "dirty.txt"), "dirty\n");

    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    expect(result).toEqual({ ok: false, error: { code: "merge-dirty" } });
    expect(await head(fixture.sourcePath)).toBe(before);
  });

  it("主目录有未提交改动但不重叠时放行，现场原样保留（§3.13 重叠判定）", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    // 主目录的未提交文件与合并带来的 feature.txt 不重叠 → git 允许，现场保留。
    await writeFile(join(fixture.sourcePath, "local-wip.txt"), "local\n");

    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    expect(result).toEqual({ ok: true, mode: "fast-forward", mergedCount: 1 });
    // 合并内容落地，且未提交现场原样保留。
    expect(await git(fixture.sourcePath, ["cat-file", "-t", "HEAD:feature.txt"])).toContain(
      "blob",
    );
    const status = await git(fixture.sourcePath, ["status", "--porcelain"]);
    expect(status.trim()).toBe("?? local-wip.txt");
  });

  it("主目录未提交文件与合并涉及文件重叠时返回 merge-target-dirty 并列出文件", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    // 主目录存在同路径的未跟踪文件：合并要写入它，重叠 → 拒绝并给出精确清单。
    await writeFile(join(fixture.sourcePath, "feature.txt"), "conflicting local\n");
    const before = await head(fixture.sourcePath);

    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    if (result.ok) throw new Error("expected merge-target-dirty error");
    expect(result.error.code).toBe("merge-target-dirty");
    expect(result.error.detail).toContain("feature.txt");
    // 拒绝不产生半状态：分支不动、未提交文件原样保留。
    expect(await head(fixture.sourcePath)).toBe(before);
    const status = await git(fixture.sourcePath, ["status", "--porcelain"]);
    expect(status.trim()).toBe("?? feature.txt");
  });

  it("主 checkout detached 时返回 merge-target-detached", async () => {
    const fixture = await setup();
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    await git(fixture.sourcePath, ["checkout", "--detach", "HEAD"]);

    const result = await fixture.worktreeRepo.mergeIntoBranch({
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

    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
    });

    if (result.ok) throw new Error("expected merge-conflict error");
    expect(result.error.code).toBe("merge-conflict");
    expect(result.error.detail).toContain("base.txt");
    expect(result.error.detail).toContain("git merge");
    // 结构化冲突文件（§3.14 对话框据此展示 AI 合并）。
    expect(result.conflictFiles).toContain("base.txt");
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

describe("GitWorktreeRepo mergeIntoBranch 未检出分支（§3.13 plumbing）", () => {
  afterAll(async () => {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it("fast-forward：直接移动未检出分支引用，主 checkout 不受影响", async () => {
    const fixture = await setup();
    await git(fixture.sourcePath, ["branch", "side"]);
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");
    const worktreeHead = await head(fixture.worktreePath);
    const mainHead = await head(fixture.sourcePath);

    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
      targetBranch: "side",
    });

    expect(result).toEqual({ ok: true, mode: "fast-forward", mergedCount: 1 });
    // git 输出是 CRLF，比较前 trim（见 zcode-git-vitest-fixture-pitfalls）。
    expect((await git(fixture.sourcePath, ["rev-parse", "side"])).trim()).toBe(worktreeHead);
    // 主 checkout 的分支与工作区不动（plumbing 不经过任何工作区）。
    expect(await head(fixture.sourcePath)).toBe(mainHead);
    expect(await git(fixture.sourcePath, ["status", "--porcelain"])).toBe("");
  });

  it("非 fast-forward：commit-tree 造双父合并提交后移动引用", async () => {
    const fixture = await setup();
    await commitFile(fixture.sourcePath, "base.txt", "main change\n", "main side");
    const sideBase = await head(fixture.sourcePath);
    await git(fixture.sourcePath, ["branch", "side", sideBase]);
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");

    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
      targetBranch: "side",
    });

    expect(result).toEqual({ ok: true, mode: "merge", mergedCount: 1 });
    // 双父合并提交：side 的父是 sideBase 与源 worktree HEAD。
    const parents = (await git(fixture.sourcePath, ["rev-parse", "side^@"])).trim();
    expect(parents).toContain(sideBase);
    expect(await git(fixture.sourcePath, ["cat-file", "-t", "HEAD:base.txt"])).toContain("blob");
  });

  it("目标分支被其他 worktree 检出时返回 merge-branch-checked-out", async () => {
    const fixture = await setup();
    await git(fixture.sourcePath, ["branch", "side"]);
    // 把 side 检出到另一个受管 worktree（复用 create 的布局）。
    const occupied = await fixture.worktreeRepo.create({
      sourcePath: fixture.sourcePath,
      startRef: "side",
    });
    if (!occupied.ok) throw new Error("occupied worktree create failed");
    await git(occupied.worktree.path, ["checkout", "-q", "side"]);
    await commitFile(fixture.worktreePath, "feature.txt", "work\n", "worktree work");

    const result = await fixture.worktreeRepo.mergeIntoBranch({
      sourcePath: fixture.sourcePath,
      worktreePath: fixture.worktreePath,
      targetBranch: "side",
    });

    if (result.ok) throw new Error("expected merge-branch-checked-out");
    expect(result.error.code).toBe("merge-branch-checked-out");
  });

  it("listMergeTargetBranches：分支、检出位置与主 checkout 标记", async () => {
    const fixture = await setup();
    await git(fixture.sourcePath, ["branch", "side"]);
    const targets = await fixture.worktreeRepo.listMergeTargetBranches({
      sourcePath: fixture.sourcePath,
    });
    const main = targets?.find((item) => item.branch === "main");
    const side = targets?.find((item) => item.branch === "side");
    expect(main).toMatchObject({ checkedOutPath: fixture.sourcePath, isMainCheckout: true });
    expect(side).toMatchObject({ checkedOutPath: null, isMainCheckout: false });
  });
});

describe("GitWorktreeRepo AI 合并现场（§3.14）", () => {
  afterAll(async () => {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  /** AI 合并现场的完整 fixture：side 分支 + 分叉冲突 + 从 side 检出的合并现场。 */
  async function setupConflictScene() {
    const fixture = await setup();
    await commitFile(fixture.sourcePath, "base.txt", "main change\n", "main side");
    await git(fixture.sourcePath, ["branch", "side", await head(fixture.sourcePath)]);
    await commitFile(fixture.worktreePath, "base.txt", "worktree change\n", "worktree side");
    const scene = await fixture.worktreeRepo.create({
      sourcePath: fixture.sourcePath,
      startRef: "side",
    });
    if (!scene.ok) throw new Error("scene create failed");
    return { fixture, scene };
  }

  it("startConflictedMerge 制造冲突现场并返回冲突文件；readMergeSceneState 反映冲突态", async () => {
    const { fixture, scene } = await setupConflictScene();
    const conflicted = await fixture.worktreeRepo.startConflictedMerge({
      mergeWorktreePath: scene.worktree.path,
      sourceWorktreePath: fixture.worktreePath,
    });
    if (!conflicted.ok) throw new Error("expected conflicted scene");
    expect(conflicted.conflictFiles).toContain("base.txt");
    const state = await fixture.worktreeRepo.readMergeSceneState({
      worktreePath: scene.worktree.path,
    });
    expect(state).toMatchObject({ merging: true });
    // 冲突现场只存在于隔离 worktree：源 worktree 与主 checkout 不动。
    expect(await git(fixture.sourcePath, ["status", "--porcelain"])).toBe("");
  });

  it("解冲突提交后 readMergeSceneState 转为已提交，applyMergeScene 推进目标分支", async () => {
    const { fixture, scene } = await setupConflictScene();
    await fixture.worktreeRepo.startConflictedMerge({
      mergeWorktreePath: scene.worktree.path,
      sourceWorktreePath: fixture.worktreePath,
    });
    // 模拟 AI 的解冲突动作（§3.14 第 3 步之后）：改好文件、add、commit 完成合并。
    await writeFile(join(scene.worktree.path, "base.txt"), "resolved\n");
    await git(scene.worktree.path, ["add", "--", "base.txt"]);
    await git(scene.worktree.path, ["commit", "--no-edit"]);

    const state = await fixture.worktreeRepo.readMergeSceneState({
      worktreePath: scene.worktree.path,
    });
    expect(state).toMatchObject({ merging: false });
    expect((state?.parents ?? []).length).toBe(2);

    const result = await fixture.worktreeRepo.applyMergeScene({
      sourcePath: fixture.sourcePath,
      mergeWorktreePath: scene.worktree.path,
      targetBranch: "side",
    });
    expect(result.ok).toBe(true);
    const sceneHead = await head(scene.worktree.path);
    expect((await git(fixture.sourcePath, ["rev-parse", "side"])).trim()).toBe(sceneHead);
    // 合入后主 checkout 与源 worktree 不动（side 未被主 checkout 检出）。
    expect(await git(fixture.sourcePath, ["status", "--porcelain"])).toBe("");
  });

  it("readMergeSceneState 对已删除目录返回 null", async () => {
    const fixture = await setup();
    const state = await fixture.worktreeRepo.readMergeSceneState({
      worktreePath: join(fixture.dataBaseDir, "no-such-worktree"),
    });
    expect(state).toBeNull();
  });
});
