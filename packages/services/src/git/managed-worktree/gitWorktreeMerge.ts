// 受管 worktree 的合并 Git 操作（docs/git/worktree.md §3.13、§3.14）。
// 从 gitWorktreeRepo 拆出（文件行数上限）：本模块只做合并状态读取、目标分支合并与
// AI 合并现场；创建/删除/列举的基础设施仍在 gitWorktreeRepo，经 deps 注入。
import { basename, dirname } from "node:path";
import type {
  ManagedWorktreeError,
  ManagedWorktreeMergeStatus,
  ManagedWorktreeMergeTarget,
  MergeManagedWorktreeResult,
} from "@zcode/shared";
import { isSamePath, parseManagedWorktreePath } from "@zcode/shared/managed-worktree";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { GitCommandExecutionResult } from "../providers/gitCommandProvider.js";
import {
  failure,
  stderrDetail,
  type PorcelainWorktree,
  type SourceRepository,
} from "./gitWorktreeShared.js";

const log = createServiceLogger("git-worktree");

/** 合并会更新主 checkout 工作区或移动分支引用，与 remove 同档（docs/git/worktree.md §6.5）。 */
const WORKTREE_MERGE_TIMEOUT_MS = 5 * 60_000;
/** detached worktree 提交的防丢分支引用前缀；bucket 唯一保证引用名不冲突（§3.13）。 */
const MERGE_REF_PREFIX = "zcode/wt-";
/** merge-conflict / merge-target-dirty 详情中列出的文件上限，避免 detail 过长。 */
const MERGE_CONFLICT_FILES_LIMIT = 10;

/** gitWorktreeRepo 的 run（参数数组、超时、输出上限与进度回调）。 */
export type GitWorktreeRun = (
  cwd: string,
  args: string[],
  timeoutMs?: number,
  extra?: { maxOutputBytes?: number; onOutput?: (text: string) => void },
) => Promise<GitCommandExecutionResult>;

export interface GitWorktreeMergeDeps {
  run: GitWorktreeRun;
  resolveSourceRepository(sourcePath: string): Promise<SourceRepository | null>;
  listPorcelain(sourceRoot: string): Promise<PorcelainWorktree[] | null>;
  isDirty(worktreeRoot: string): Promise<boolean | null>;
  pathExists(path: string): Promise<boolean>;
  realpathOr(path: string): Promise<string>;
  managedRoot(): string;
}

export interface GitWorktreeMerge {
  listMergeStatuses(request: {
    sourcePath: string;
    worktrees: ReadonlyArray<{ path: string; head: string | null }>;
  }): Promise<{ path: string; status: ManagedWorktreeMergeStatus | null }[]>;
  mergeIntoBranch(request: {
    sourcePath: string;
    worktreePath: string;
    targetBranch?: string | null;
  }): Promise<MergeManagedWorktreeResult>;
  listMergeTargetBranches(request: {
    sourcePath: string;
  }): Promise<ManagedWorktreeMergeTarget[] | null>;
  startConflictedMerge(request: {
    mergeWorktreePath: string;
    sourceWorktreePath: string;
  }): Promise<
    | { ok: true; sourceHead: string; conflictFiles: string[] }
    | { ok: false; error: ManagedWorktreeError }
  >;
  readMergeSceneState(request: {
    worktreePath: string;
  }): Promise<{ merging: boolean; parents: string[] } | null>;
  applyMergeScene(request: {
    sourcePath: string;
    mergeWorktreePath: string;
    targetBranch: string;
  }): Promise<MergeManagedWorktreeResult>;
}

export function createGitWorktreeMerge(deps: GitWorktreeMergeDeps): GitWorktreeMerge {
  const { run } = deps;

  /**
   * checkout 的未提交与未跟踪文件清单（§3.13 重叠判定用）。--no-renames 把 rename 拆成
   * 删除+新增，porcelain -z 每条退化为「XY 路径\0」，slice(3) 即路径；读取失败返回 null。
   */
  async function listDirtyFiles(cwd: string): Promise<string[] | null> {
    const status = await run(cwd, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=normal",
      "--no-renames",
    ]);
    if (status.exitCode !== 0) return null;
    return status.stdout.split("\0").filter(Boolean).map((entry) => entry.slice(3));
  }

  /** 主 checkout 当前检出的分支与 HEAD；detached 时 branch 为 null（§3.13）。 */
  async function currentBranchAndHead(
    checkoutRoot: string,
  ): Promise<{ branch: string | null; head: string | null }> {
    const [branchResult, headResult] = await Promise.all([
      run(checkoutRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
      run(checkoutRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    ]);
    return {
      branch: branchResult.exitCode === 0 ? branchResult.stdout.trim() || null : null,
      head: headResult.exitCode === 0 ? headResult.stdout.trim() || null : null,
    };
  }

  /** 相对主 checkout 当前分支的合并状态（§3.13）：ahead 用两边 SHA 计算，目标分支只作展示与入口判定。 */
  async function listMergeStatuses(request: {
    sourcePath: string;
    worktrees: ReadonlyArray<{ path: string; head: string | null }>;
  }): Promise<{ path: string; status: ManagedWorktreeMergeStatus | null }[]> {
    const source = await deps.resolveSourceRepository(request.sourcePath);
    if (!source) return request.worktrees.map((worktree) => ({ path: worktree.path, status: null }));
    const target = await currentBranchAndHead(source.checkoutRoot);
    return await Promise.all(
      request.worktrees.map(async (worktree) => {
        // head 或目标 HEAD 未知（目录缺失 / 空仓库）时给不出有效的合并状态。
        if (!worktree.head || !target.head) return { path: worktree.path, status: null };
        const aheadResult = await run(source.checkoutRoot, [
          "rev-list",
          "--count",
          `${target.head}..${worktree.head}`,
        ]);
        const parsed = Number.parseInt(aheadResult.stdout.trim(), 10);
        const status: ManagedWorktreeMergeStatus = {
          targetBranch: target.branch,
          targetHead: target.head,
          // ahead 读取失败按 0 展示：状态徽标宁可显示"已合入"也不让整个列表失败。
          ahead: aheadResult.exitCode === 0 && Number.isFinite(parsed) ? parsed : 0,
        };
        return { path: worktree.path, status };
      }),
    );
  }

  /** worktree 当前检出的分支名；detached 返回 null（与 porcelain 解析同口径）。 */
  async function currentWorktreeBranch(worktreeRoot: string): Promise<string | null> {
    const result = await run(worktreeRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    return result.exitCode === 0 ? result.stdout.trim() || null : null;
  }

  /** 目标分支的检出位置：主 checkout、其他 worktree 或未被检出（porcelain 的 branch 字段）。 */
  async function branchCheckoutPath(
    sourceRoot: string,
    branch: string,
  ): Promise<{ path: string | null }> {
    const records = (await deps.listPorcelain(sourceRoot)) ?? [];
    const found = records.find((record) => record.branchName === branch);
    return { path: found ? await deps.realpathOr(found.path) : null };
  }

  async function mergeIntoBranch(request: {
    sourcePath: string;
    worktreePath: string;
    targetBranch?: string | null;
  }): Promise<MergeManagedWorktreeResult> {
    const source = await deps.resolveSourceRepository(request.sourcePath);
    if (!source) return failure("not-repository");
    const target = await currentBranchAndHead(source.checkoutRoot);
    const explicitBranch = request.targetBranch?.trim() || null;
    if (explicitBranch && explicitBranch !== target.branch) {
      return await mergeIntoUncoveredBranch(source, request, explicitBranch);
    }
    if (!target.branch || !target.head) return failure("merge-target-detached");
    return await mergeIntoMainCheckout(source, request, target.branch, target.head);
  }

  /** 目标分支未被任何 checkout 检出时的 plumbing 合并（§3.13）：不经过任何工作区。 */
  async function mergeIntoUncoveredBranch(
    source: SourceRepository,
    request: { worktreePath: string },
    branch: string,
  ): Promise<MergeManagedWorktreeResult> {
    // 被 checkout 的分支移动后工作区会与 HEAD 脱节，只有主 checkout 走 merge 语义。
    const checkout = await branchCheckoutPath(source.sourceRoot, branch);
    if (checkout.path && !isSamePath(checkout.path, source.checkoutRoot)) {
      return failure("merge-branch-checked-out", checkout.path);
    }
    const targetHeadResult = await run(source.checkoutRoot, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    const targetHead = targetHeadResult.exitCode === 0 ? targetHeadResult.stdout.trim() : "";
    if (!targetHead) return failure("git-failed", `branch not found: ${branch}`);

    const headResult = await run(request.worktreePath, [
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD",
    ]);
    const worktreeHead = headResult.exitCode === 0 ? headResult.stdout.trim() : "";
    if (!worktreeHead) return failure("git-failed", stderrDetail(headResult));
    const worktreeDirty = await deps.isDirty(request.worktreePath);
    if (worktreeDirty === null) return failure("git-failed");
    if (worktreeDirty) return failure("merge-dirty");

    const aheadResult = await run(source.checkoutRoot, [
      "rev-list",
      "--count",
      `${targetHead}..${worktreeHead}`,
    ]);
    if (aheadResult.exitCode !== 0) return failure("git-failed", stderrDetail(aheadResult));
    const mergedCount = Number.parseInt(aheadResult.stdout.trim(), 10);
    if (!Number.isFinite(mergedCount) || mergedCount <= 0) return failure("merge-nothing");

    const mergeRef = await ensureMergeRef(source, request.worktreePath, worktreeHead);

    const probe = await run(source.checkoutRoot, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      branch,
      mergeRef,
    ]);
    if (probe.exitCode === 1) {
      const files = probe.stdout
        .split(/\r?\n/)
        .slice(1)
        .filter(Boolean)
        .slice(0, MERGE_CONFLICT_FILES_LIMIT);
      const ellipsis = files.length >= MERGE_CONFLICT_FILES_LIMIT ? " …" : "";
      return {
        ok: false as const,
        error: {
          code: "merge-conflict" as const,
          detail: `conflicts: ${files.join(", ")}${ellipsis} — resolve manually: git merge ${mergeRef}`,
        },
        // 冲突文件结构化返回：对话框据此展示「让 AI 合并」（§3.14）。
        conflictFiles: files,
      };
    }
    if (probe.exitCode !== 0) return failure("git-failed", stderrDetail(probe));
    const resultTree = probe.stdout.split(/\r?\n/, 1)[0]?.trim() ?? "";

    // fast-forward：目标 HEAD 是源 HEAD 的祖先，直接移动分支引用。
    if (resultTree) {
      const ancestor = await run(source.checkoutRoot, [
        "merge-base",
        "--is-ancestor",
        targetHead,
        worktreeHead,
      ]);
      if (ancestor.exitCode === 0) {
        const update = await run(
          source.sourceRoot,
          ["update-ref", `refs/heads/${branch}`, worktreeHead],
          WORKTREE_MERGE_TIMEOUT_MS,
        );
        if (update.exitCode !== 0) return failure("git-failed", stderrDetail(update));
        log.info(
          undefined,
          `managed worktree merged (ref) source=${source.sourceRoot} path=${request.worktreePath} branch=${branch} commits=${mergedCount}`,
        );
        return { ok: true, mode: "fast-forward", mergedCount };
      }
      // 非快速前进：用结果 tree 造双父合并提交再移动引用；commit-tree 不经任何工作区。
      const commit = await run(
        source.sourceRoot,
        [
          "commit-tree",
          resultTree,
          "-p",
          targetHead,
          "-p",
          worktreeHead,
          "-m",
          `Merge ${mergeRef} into ${branch}`,
        ],
        WORKTREE_MERGE_TIMEOUT_MS,
      );
      if (commit.exitCode !== 0) return failure("git-failed", stderrDetail(commit));
      const mergeCommit = commit.stdout.trim();
      const update = await run(
        source.sourceRoot,
        ["update-ref", `refs/heads/${branch}`, mergeCommit],
        WORKTREE_MERGE_TIMEOUT_MS,
      );
      if (update.exitCode !== 0) return failure("git-failed", stderrDetail(update));
      log.info(
        undefined,
        `managed worktree merged (ref) source=${source.sourceRoot} path=${request.worktreePath} branch=${branch} commits=${mergedCount}`,
      );
      return { ok: true, mode: "merge", mergedCount };
    }
    return failure("git-failed", "merge-tree produced no result tree");
  }

  /**
   * detached 提交没有任何引用，worktree 删除后会被 GC 丢弃；合并前先建
   * zcode/wt-<bucket> 引用（§3.13 第 1 步）。已自建分支的 worktree 直接用该分支名。
   */
  async function ensureMergeRef(
    source: SourceRepository,
    worktreePath: string,
    worktreeHead: string,
  ): Promise<string> {
    const worktreeBranch = await currentWorktreeBranch(worktreePath);
    if (worktreeBranch) return worktreeBranch;
    const realManagedRoot = await deps.realpathOr(deps.managedRoot());
    const parts = parseManagedWorktreePath(realManagedRoot, worktreePath);
    // 该前缀属于 ZCode 命名空间，强制指向当前 HEAD；调用方已做受管判定，此处必命中。
    const mergeRef = `${MERGE_REF_PREFIX}${parts?.bucket ?? basename(dirname(worktreePath))}`;
    const guard = await run(
      source.sourceRoot,
      ["branch", "--force", mergeRef, worktreeHead],
      WORKTREE_MERGE_TIMEOUT_MS,
    );
    if (guard.exitCode !== 0) return worktreeHead;
    return mergeRef;
  }

  async function mergeIntoMainCheckout(
    source: SourceRepository,
    request: { worktreePath: string },
    targetBranch: string,
    targetHead: string,
  ): Promise<MergeManagedWorktreeResult> {
    const headResult = await run(request.worktreePath, [
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD",
    ]);
    const worktreeHead = headResult.exitCode === 0 ? headResult.stdout.trim() : "";
    if (!worktreeHead) return failure("git-failed", stderrDetail(headResult));

    // worktree 侧未提交改动不随合并带走：先收口，避免"合并了但少了文件"的误解。
    const worktreeDirty = await deps.isDirty(request.worktreePath);
    if (worktreeDirty === null) return failure("git-failed");
    if (worktreeDirty) return failure("merge-dirty");

    // 幂等闸门：ahead=0 表示没有未合入提交（重复点击或从未提交）。
    const aheadResult = await run(source.checkoutRoot, [
      "rev-list",
      "--count",
      `${targetHead}..${worktreeHead}`,
    ]);
    if (aheadResult.exitCode !== 0) return failure("git-failed", stderrDetail(aheadResult));
    const mergedCount = Number.parseInt(aheadResult.stdout.trim(), 10);
    if (!Number.isFinite(mergedCount) || mergedCount <= 0) return failure("merge-nothing");

    const mergeRef = await ensureMergeRef(source, request.worktreePath, worktreeHead);

    // merge-tree 只读预检（§6.5）：exit 1 = 冲突，stdout 首行是 tree OID、其后是冲突文件；
    // exit > 1 是真实错误。冲突不给半状态，detail 附冲突文件与手动合并命令。
    const probe = await run(source.checkoutRoot, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      targetBranch,
      mergeRef,
    ]);
    if (probe.exitCode === 1) {
      const files = probe.stdout
        .split(/\r?\n/)
        .slice(1)
        .filter(Boolean)
        .slice(0, MERGE_CONFLICT_FILES_LIMIT);
      const ellipsis = files.length >= MERGE_CONFLICT_FILES_LIMIT ? " …" : "";
      return {
        ok: false as const,
        error: {
          code: "merge-conflict" as const,
          detail: `conflicts: ${files.join(", ")}${ellipsis} — resolve manually: git merge ${mergeRef}`,
        },
        // 冲突文件结构化返回：对话框据此展示「让 AI 合并」（§3.14）。
        conflictFiles: files,
      };
    }
    if (probe.exitCode !== 0) return failure("git-failed", stderrDetail(probe));
    // 通过时 stdout 首行是合并结果 tree OID，供重叠判定使用。
    const resultTree = probe.stdout.split(/\r?\n/, 1)[0]?.trim() ?? "";
    if (!resultTree) return failure("git-failed", "merge-tree produced no result tree");

    // 主目录未提交改动按重叠判定（§3.13，2026-12-01 修正）：git 本身允许无重叠的合并
    // （现场原样保留、只拒绝重叠写入），首版一刀切要求先收口是多余的摩擦。
    // 合并涉及文件 = 结果 tree 相对当前 HEAD 的 diff；与主目录未提交/未跟踪文件求交集。
    const targetDirtyFiles = await listDirtyFiles(source.checkoutRoot);
    if (targetDirtyFiles === null) return failure("git-failed");
    if (targetDirtyFiles.length > 0) {
      const changed = await run(source.checkoutRoot, [
        "diff",
        "--name-only",
        "-z",
        targetHead,
        resultTree,
      ]);
      if (changed.exitCode !== 0) return failure("git-failed", stderrDetail(changed));
      const changedFiles = new Set(changed.stdout.split("\0").filter(Boolean));
      const overlap = targetDirtyFiles.filter((file) => changedFiles.has(file));
      if (overlap.length > 0) {
        return failure(
          "merge-target-dirty",
          `overlapping files: ${overlap.slice(0, MERGE_CONFLICT_FILES_LIMIT).join(", ")}`,
        );
      }
    }

    const merged = await run(
      source.checkoutRoot,
      ["merge", "--no-edit", mergeRef],
      WORKTREE_MERGE_TIMEOUT_MS,
    );
    if (merged.exitCode !== 0 || merged.timedOut) {
      // 预检通过后执行仍失败时，git 可能留下冲突现场；abort 恢复主 checkout，
      // 无 merge 进行时该命令报错，直接忽略。
      await run(source.checkoutRoot, ["merge", "--abort"]).catch(() => undefined);
      return failure("git-failed", stderrDetail(merged));
    }

    // fast-forward 后 HEAD 即 worktreeHead；生成合并提交时 HEAD 是新提交（§3.13 第 2 步）。
    const newHead = await run(source.checkoutRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    const mode: "fast-forward" | "merge" =
      newHead.exitCode === 0 && newHead.stdout.trim() === worktreeHead ? "fast-forward" : "merge";
    log.info(
      undefined,
      `managed worktree merged source=${source.sourceRoot} path=${request.worktreePath} mode=${mode} commits=${mergedCount}`,
    );
    return { ok: true, mode, mergedCount };
  }

  /** 合并对话框的目标分支候选（§3.13）：本地分支 + 各自检出位置。 */
  async function listMergeTargetBranches(request: {
    sourcePath: string;
  }): Promise<ManagedWorktreeMergeTarget[] | null> {
    const source = await deps.resolveSourceRepository(request.sourcePath);
    if (!source) return null;
    const [branchResult, records] = await Promise.all([
      run(source.checkoutRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
      deps.listPorcelain(source.sourceRoot),
    ]);
    const mainBranch = branchResult.exitCode === 0 ? branchResult.stdout.trim() || null : null;
    const checkedOut = new Map<string, string>();
    for (const record of records ?? []) {
      if (record.branchName) checkedOut.set(record.branchName, await deps.realpathOr(record.path));
    }
    const branchesResult = await run(source.checkoutRoot, [
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads",
    ]);
    if (branchesResult.exitCode !== 0) return null;
    const targets: ManagedWorktreeMergeTarget[] = [];
    for (const ref of branchesResult.stdout.split(/\r?\n/).filter(Boolean)) {
      const branch = ref.slice("refs/heads/".length);
      const checkout = checkedOut.get(branch) ?? null;
      targets.push({
        branch,
        checkedOutPath: checkout,
        isMainCheckout: branch === mainBranch,
      });
    }
    return targets;
  }

  /** 在隔离的合并现场制造冲突（§3.14 第 2 步）：merge 失败留现场，非冲突失败先清场。 */
  async function startConflictedMerge(request: {
    mergeWorktreePath: string;
    sourceWorktreePath: string;
  }): Promise<
    | { ok: true; sourceHead: string; conflictFiles: string[] }
    | { ok: false; error: ManagedWorktreeError }
  > {
    const source = await deps.resolveSourceRepository(request.sourceWorktreePath);
    if (!source) return failure("not-repository");
    const headResult = await run(request.sourceWorktreePath, [
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD",
    ]);
    const sourceHead = headResult.exitCode === 0 ? headResult.stdout.trim() : "";
    if (!sourceHead) return failure("git-failed", stderrDetail(headResult));
    // 源是 detached 提交时先打防丢引用（§3.13），merge 的 message 也更可读。
    const mergeRef = await ensureMergeRef(source, request.sourceWorktreePath, sourceHead);
    const merged = await run(
      request.mergeWorktreePath,
      ["merge", "--no-edit", mergeRef],
      WORKTREE_MERGE_TIMEOUT_MS,
    );
    if (merged.exitCode === 0) return { ok: true, sourceHead, conflictFiles: [] };
    // exit 1 + CONFLICT 输出 = 预期的冲突现场；其他失败不留半状态。
    const output = `${merged.stdout}\n${merged.stderr}`;
    if (!/CONFLICT|Automatic merge failed/i.test(output)) {
      await run(request.mergeWorktreePath, ["merge", "--abort"]).catch(() => undefined);
      return failure("git-failed", stderrDetail(merged));
    }
    const files = await run(request.mergeWorktreePath, [
      "diff",
      "--name-only",
      "--diff-filter=U",
    ]);
    return {
      ok: true,
      sourceHead,
      conflictFiles: files.exitCode === 0 ? files.stdout.split(/\r?\n/).filter(Boolean) : [],
    };
  }

  /** 合并现场的事实状态（§3.14）：MERGE_HEAD 存在即冲突未解完；目录不存在返回 null。 */
  async function readMergeSceneState(request: {
    worktreePath: string;
  }): Promise<{ merging: boolean; parents: string[] } | null> {
    if (!(await deps.pathExists(request.worktreePath))) return null;
    const [mergeHead, parents] = await Promise.all([
      run(request.worktreePath, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]),
      run(request.worktreePath, ["rev-parse", "HEAD^@"]),
    ]);
    return {
      merging: mergeHead.exitCode === 0,
      parents: parents.exitCode === 0 ? parents.stdout.split(/\s+/).filter(Boolean) : [],
    };
  }

  /** 「完成合入」（§3.14 第 5 步）：把合并现场 HEAD 推进目标分支并做对应检查。 */
  async function applyMergeScene(request: {
    sourcePath: string;
    mergeWorktreePath: string;
    targetBranch: string;
  }): Promise<MergeManagedWorktreeResult> {
    const source = await deps.resolveSourceRepository(request.sourcePath);
    if (!source) return failure("not-repository");
    const checkout = await branchCheckoutPath(source.sourceRoot, request.targetBranch);
    if (checkout.path && !isSamePath(checkout.path, source.checkoutRoot)) {
      return failure("merge-branch-checked-out", checkout.path);
    }
    const targetHeadResult = await run(source.checkoutRoot, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${request.targetBranch}`,
    ]);
    const targetHead = targetHeadResult.exitCode === 0 ? targetHeadResult.stdout.trim() : "";
    if (!targetHead) return failure("git-failed", `branch not found: ${request.targetBranch}`);

    const sceneHeadResult = await run(request.mergeWorktreePath, [
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD",
    ]);
    const sceneHead = sceneHeadResult.exitCode === 0 ? sceneHeadResult.stdout.trim() : "";
    if (!sceneHead) return failure("git-failed", stderrDetail(sceneHeadResult));

    const aheadResult = await run(source.checkoutRoot, [
      "rev-list",
      "--count",
      `${targetHead}..${sceneHead}`,
    ]);
    if (aheadResult.exitCode !== 0) return failure("git-failed", stderrDetail(aheadResult));
    const mergedCount = Number.parseInt(aheadResult.stdout.trim(), 10);
    if (!Number.isFinite(mergedCount) || mergedCount <= 0) return failure("merge-nothing");

    if (checkout.path) {
      // 目标被主 checkout 检出：ff 会更新主 checkout 工作区，沿用重叠判定（§3.13）。
      const targetDirtyFiles = await listDirtyFiles(source.checkoutRoot);
      if (targetDirtyFiles === null) return failure("git-failed");
      if (targetDirtyFiles.length > 0) {
        const changed = await run(source.checkoutRoot, [
          "diff",
          "--name-only",
          "-z",
          targetHead,
          sceneHead,
        ]);
        if (changed.exitCode !== 0) return failure("git-failed", stderrDetail(changed));
        const changedFiles = new Set(changed.stdout.split("\0").filter(Boolean));
        const overlap = targetDirtyFiles.filter((file) => changedFiles.has(file));
        if (overlap.length > 0) {
          return failure(
            "merge-target-dirty",
            `overlapping files: ${overlap.slice(0, MERGE_CONFLICT_FILES_LIMIT).join(", ")}`,
          );
        }
      }
      const merged = await run(
        source.checkoutRoot,
        ["merge", "--no-edit", sceneHead],
        WORKTREE_MERGE_TIMEOUT_MS,
      );
      if (merged.exitCode !== 0 || merged.timedOut) {
        await run(source.checkoutRoot, ["merge", "--abort"]).catch(() => undefined);
        return failure("git-failed", stderrDetail(merged));
      }
    } else {
      // 未检出分支：移动引用即可，现场 HEAD 必然包含目标 HEAD（AI 的 merge 已完成）。
      const update = await run(
        source.sourceRoot,
        ["update-ref", `refs/heads/${request.targetBranch}`, sceneHead],
        WORKTREE_MERGE_TIMEOUT_MS,
      );
      if (update.exitCode !== 0) return failure("git-failed", stderrDetail(update));
    }
    log.info(
      undefined,
      `ai merge finalized source=${source.sourceRoot} scene=${request.mergeWorktreePath} branch=${request.targetBranch} commits=${mergedCount}`,
    );
    // 现场提交已是合并提交，对目标分支的推进表现为 fast-forward。
    return { ok: true, mode: "fast-forward", mergedCount };
  }

  return {
    listMergeStatuses,
    mergeIntoBranch,
    listMergeTargetBranches,
    startConflictedMerge,
    readMergeSceneState,
    applyMergeScene,
  };
}
