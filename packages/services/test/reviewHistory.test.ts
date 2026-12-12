import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDataBaseDir } from "../src/paths.js";
import {
  createReviewHistoryService,
  IReviewHistoryService,
} from "../src/review/reviewHistory.js";
import type { ReviewRegisterRequest } from "@zcode/shared";

const WORKSPACE = "D:/fake/repo-root";

function singleRepoRegister(sessionId: string): ReviewRegisterRequest {
  return {
    workspacePath: WORKSPACE,
    sessionId,
    target: {
      scope: { kind: "repo", repoRoot: WORKSPACE, workspacePath: WORKSPACE },
      source: { kind: "diff", sourceId: "unstaged" },
    },
    repos: [{ repoRoot: WORKSPACE, workspacePath: WORKSPACE, workspaceInRepoPath: "" }],
  };
}

describe("createReviewHistoryService", () => {
  let dataDir: string;
  let service: IReviewHistoryService;

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "zcode-review-history-"));
    setDataBaseDir(dataDir);
    service = createReviewHistoryService();
  });

  afterEach(async () => {
    // 每个用例独立 workspace，避免相互污染。
    await rm(join(dataDir, "reviews"), { recursive: true, force: true });
  });

  afterAll(async () => {
    setDataBaseDir(null);
    await rm(dataDir, { recursive: true, force: true });
  });

  it("registers a review and assigns sequential findingIds on register", async () => {
    await service.registerReview(singleRepoRegister("sess-1"));
    const findings = await service.registerFindings({
      workspacePath: WORKSPACE,
      sessionId: "sess-1",
      findings: [
        {
          repoRoot: WORKSPACE,
          file: "src/a.ts",
          priority: 0,
          title: "missing null check",
          detail: "deref without guard",
        },
        {
          repoRoot: WORKSPACE,
          file: "src/b.ts",
          priority: 2,
          title: "unused import",
          detail: "dead code",
        },
      ],
    });

    expect(findings.map((finding) => finding.findingId)).toEqual([
      "finding-sess-1-1",
      "finding-sess-1-2",
    ]);
    // 单仓库计划直接归属唯一仓库（§6.4）。
    expect(findings.every((finding) => finding.repoRoot === WORKSPACE)).toBe(true);
    expect(findings.every((finding) => finding.state === "open")).toBe(true);

    const reviews = await service.listReviews({ workspacePath: WORKSPACE });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.findings).toHaveLength(2);
  });

  it("marks multi-repo findings with unknown repo as unassigned instead of guessing", async () => {
    await service.registerReview({
      ...singleRepoRegister("sess-2"),
      repos: [
        { repoRoot: "D:/fake/repo-a", workspacePath: "D:/fake/repo-a", workspaceInRepoPath: "" },
        { repoRoot: "D:/fake/repo-b", workspacePath: "D:/fake/repo-b", workspaceInRepoPath: "pkg" },
      ],
    });
    const findings = await service.registerFindings({
      workspacePath: WORKSPACE,
      sessionId: "sess-2",
      findings: [
        {
          // 命中计划仓库 → 正常归属。
          repoRoot: "D:/fake/repo-b",
          file: "handler.ts",
          priority: 1,
          title: "ok repo",
          detail: "matched",
        },
        {
          // 不命中任何计划仓库 → 归属不明（空串），不按文件名猜（ATTR-01）。
          repoRoot: "D:/fake/other-repo",
          file: "src/x.ts",
          priority: 1,
          title: "unknown repo",
          detail: "unmatched",
        },
      ],
    });

    expect(findings[0]?.repoRoot).toBe("D:/fake/repo-b");
    expect(findings[1]?.repoRoot).toBe("");

    // 人指定归属后回填（updateFindingRepoRoot）。
    await service.updateFindingRepoRoot({
      workspacePath: WORKSPACE,
      findingId: findings[1]!.findingId,
      repoRoot: "D:/fake/repo-a",
    });
    const reviews = await service.listReviews({ workspacePath: WORKSPACE });
    expect(reviews[0]?.findings[1]?.repoRoot).toBe("D:/fake/repo-a");
  });

  it("enforces the finding state machine and rejects invalid transitions", async () => {
    await service.registerReview(singleRepoRegister("sess-3"));
    const findings = await service.registerFindings({
      workspacePath: WORKSPACE,
      sessionId: "sess-3",
      findings: [
        { repoRoot: WORKSPACE, file: "src/a.ts", priority: 0, title: "t", detail: "d" },
      ],
    });
    const findingId = findings[0]!.findingId;

    // open → fixing → recheck → fixed（§6.7 主链路）。
    await service.updateFindingState({ workspacePath: WORKSPACE, findingId, state: "fixing" });
    await service.updateFindingState({ workspacePath: WORKSPACE, findingId, state: "recheck" });
    await service.updateFindingState({ workspacePath: WORKSPACE, findingId, state: "fixed" });

    // 非法转换 fail-fast（fixing → fixed 跳过复查）。
    await service.registerReview(singleRepoRegister("sess-4"));
    const second = await service.registerFindings({
      workspacePath: WORKSPACE,
      sessionId: "sess-4",
      findings: [
        { repoRoot: WORKSPACE, file: "src/a.ts", priority: 0, title: "t", detail: "d" },
      ],
    });
    const secondId = second[0]!.findingId;
    await service.updateFindingState({ workspacePath: WORKSPACE, findingId: secondId, state: "fixing" });
    await expect(
      service.updateFindingState({
        workspacePath: WORKSPACE,
        findingId: secondId,
        state: "fixed",
      }),
    ).rejects.toThrow(/Invalid review finding state transition/);
  });

  it("saves, lists and deletes comment drafts", async () => {
    const saved = await service.saveDraft({
      workspacePath: WORKSPACE,
      body: "This hunk misses a guard.",
      ref: {
        host: "github",
        owner: "acme",
        repo: "demo",
        number: 1,
        headSha: "abc123",
        baseBranch: "main",
        headBranch: "feature/x",
      },
      anchor: { kind: "line", path: "src/a.ts", line: 10, side: "right" },
    });

    let drafts = await service.listDrafts({ workspacePath: WORKSPACE });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.body).toBe("This hunk misses a guard.");
    expect(drafts[0]?.draftId).toBe(saved.draftId);

    await service.deleteDraft({ workspacePath: WORKSPACE, draftId: saved.draftId });
    drafts = await service.listDrafts({ workspacePath: WORKSPACE });
    expect(drafts).toHaveLength(0);
  });

  // v7 §3.1c 分账：origin 登记时写死，缺省读取按 review-center（存量兼容）。
  it("records origin and originSessionId at registration; missing fields read as review-center", async () => {
    await service.registerReview({
      ...singleRepoRegister("sess-origin-1"),
      origin: "session",
      originSessionId: "host-session-9",
    });
    await service.registerReview(singleRepoRegister("sess-origin-2"));

    const reviews = await service.listReviews({ workspacePath: WORKSPACE });
    const withOrigin = reviews.find((review) => review.reviewId === "sess-origin-1");
    const withoutOrigin = reviews.find((review) => review.reviewId === "sess-origin-2");
    expect(withOrigin?.origin).toBe("session");
    expect(withOrigin?.originSessionId).toBe("host-session-9");
    expect(withoutOrigin?.origin).toBeUndefined();
  });

  // v7 §3.1d 生命周期联动：worktree 删除 / 宿主会话归档删除清理记录（ORIG/LIFE 场景）。
  it("deletes session-origin records by originSessionId but keeps review-center records", async () => {
    await service.registerReview({
      ...singleRepoRegister("sess-clean-1"),
      origin: "session",
      originSessionId: "host-session-a",
    });
    await service.registerReview({
      ...singleRepoRegister("sess-clean-2"),
      origin: "session",
      originSessionId: "host-session-b",
    });
    await service.registerReview(singleRepoRegister("sess-clean-3"));

    const removed = await service.deleteReviewsByOriginSession({
      workspacePath: WORKSPACE,
      originSessionId: "host-session-a",
    });
    expect(removed).toBe(1);

    const remaining = await service.listReviews({ workspacePath: WORKSPACE });
    expect(remaining.map((review) => review.reviewId).sort()).toEqual([
      "sess-clean-2",
      "sess-clean-3",
    ]);
  });

  it("deletes worktree-scoped records by worktreePath and leaves other scopes intact", async () => {
    const worktreeRegister = (sessionId: string): ReviewRegisterRequest => ({
      workspacePath: WORKSPACE,
      sessionId,
      target: {
        scope: { kind: "worktree", worktreePath: "C:/wt/3f2a/repo", baseRef: "main" },
        source: { kind: "diff", sourceId: "branch-comparison" },
      },
      repos: [
        { repoRoot: "C:/wt/3f2a/repo", workspacePath: "C:/wt/3f2a/repo", workspaceInRepoPath: "" },
      ],
    });
    await service.registerReview(worktreeRegister("sess-wt-1"));
    await service.registerReview({
      ...worktreeRegister("sess-wt-2"),
      target: {
        scope: { kind: "worktree", worktreePath: "C:/wt/77aa/repo", baseRef: "main" },
        source: { kind: "diff", sourceId: "branch-comparison" },
      },
    });
    await service.registerReview(singleRepoRegister("sess-wt-3"));

    const removed = await service.deleteReviewsByWorktree({
      workspacePath: WORKSPACE,
      worktreePath: "C:/wt/3f2a/repo",
    });
    expect(removed).toBe(1);

    const remaining = await service.listReviews({ workspacePath: WORKSPACE });
    expect(remaining.map((review) => review.reviewId).sort()).toEqual([
      "sess-wt-2",
      "sess-wt-3",
    ]);
  });

  // v7 §3.1：分组与标星同源落盘（repo-groups.json）。
  it("persists repo groups and stars", async () => {
    await service.setRepoGroup({ repoKey: "local:D:/repo-a", group: "服务" });
    await service.setRepoGroup({ repoKey: "remote:gitlab:h.acme.com:g/x", group: "前端" });
    await service.setRepoStarred({ repoKey: "local:D:/repo-a", starred: true });
    // 未指定组名不入列表：setRepoGroup 自带建组，无需独立 addGroup。
    let store = await service.listRepoGroups();
    expect(store.groups).toEqual(["服务", "前端"]);
    expect(store.assignment["local:D:/repo-a"]).toBe("服务");
    expect(store.starred["local:D:/repo-a"]).toBe(true);

    // 移出分组（null）：assignment 清除，组保留（空组由用户显式管理）。
    await service.setRepoGroup({ repoKey: "local:D:/repo-a", group: null });
    store = await service.listRepoGroups();
    expect(store.assignment["local:D:/repo-a"]).toBeUndefined();
    expect(store.groups).toContain("服务");
  });

  // 2026-12-08：MR 标星落盘（repo-groups.json 的 starredMrs）；旧文件无该字段照常读取。
  it("persists MR stars and reads legacy files without starredMrs", async () => {
    await service.setMrStarred({ mrKey: "mit/hr/hr-basic/hrod/mi-hrod-api#482", starred: true });
    await service.setMrStarred({ mrKey: "luyi0825/ZCode-Plus#1", starred: false });
    const store = await service.listRepoGroups();
    expect(store.starredMrs).toEqual({
      "mit/hr/hr-basic/hrod/mi-hrod-api#482": true,
      "luyi0825/ZCode-Plus#1": false,
    });

    // 旧文件（只有仓库分组 / 标星）读取时 starredMrs 缺省为空，不算无效文件。
    await writeFile(
      join(dataDir, "reviews", "repo-groups.json"),
      JSON.stringify({ version: 1, groups: ["服务"], assignment: {}, starred: { "local:x": true } }),
      "utf-8",
    );
    const legacy = await service.listRepoGroups();
    expect(legacy.starredMrs).toEqual({});
    expect(legacy.starred).toEqual({ "local:x": true });
  });

  // 2026-12-07：单条记录手动删除（会话 tab 二次确认后调用）——按 reviewId 精确删一条；
  // 删不存在的 id 幂等返回 0，不抛错。
  it("deleteReview removes exactly one record by reviewId and is idempotent", async () => {
    await service.registerReview(singleRepoRegister("sess-del-a"));
    await service.registerReview(singleRepoRegister("sess-del-b"));
    const before = await service.listReviews({ workspacePath: WORKSPACE });
    expect(before.map((review) => review.reviewId).sort()).toEqual(["sess-del-a", "sess-del-b"]);

    expect(await service.deleteReview({ workspacePath: WORKSPACE, reviewId: "sess-del-a" })).toBe(1);
    const after = await service.listReviews({ workspacePath: WORKSPACE });
    expect(after.map((review) => review.reviewId)).toEqual(["sess-del-b"]);

    expect(await service.deleteReview({ workspacePath: WORKSPACE, reviewId: "nope" })).toBe(0);
    expect((await service.listReviews({ workspacePath: WORKSPACE })).length).toBe(1);
  });
});
