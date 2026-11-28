import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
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
});
