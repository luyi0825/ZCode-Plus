import { describe, expect, it } from "vitest";
import type { ReviewPlan } from "@zcode/shared";
import {
  REVIEW_TOOL_DENYLIST,
  buildReviewSessionInput,
} from "../src/review/reviewPrompt.js";

function buildPlan(overrides?: Partial<ReviewPlan>): ReviewPlan {
  return {
    target: {
      scope: { kind: "repo", repoRoot: "D:/r/a", workspacePath: "D:/r/a" },
      source: { kind: "diff", sourceId: "unstaged" },
    },
    repos: [
      {
        repoRoot: "D:/r/a",
        workspacePath: "D:/r/a",
        workspaceInRepoPath: "",
        repoKind: "main-tree",
        source: { kind: "diff", sourceId: "unstaged" },
        diffText: "diff --git a/x.ts b/x.ts",
        files: ["x.ts"],
        additions: 2,
        deletions: 1,
        status: "pending",
      },
      {
        repoRoot: "D:/r/b",
        workspacePath: "D:/r/b",
        workspaceInRepoPath: "pkg",
        repoKind: "linked-worktree",
        source: { kind: "diff", sourceId: "unstaged" },
        diffText: "",
        files: [],
        additions: 0,
        deletions: 0,
        status: "failed",
        error: "not a git repository",
      },
    ],
    skippedRoots: [{ rootPath: "D:/r/docs", reason: "not-repository" }],
    createdAt: 0,
    ...overrides,
  };
}

describe("buildReviewSessionInput", () => {
  it("renders one section per repo with the repoRoot as ownership key", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).toContain("## 仓库 1/2：D:/r/a");
    expect(input).toContain("## 仓库 2/2：D:/r/b");
    expect(input).toContain("变更统计：+2 -1，1 个文件");
  });

  it("marks failed repos explicitly instead of letting the model guess", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).toContain("该仓库的 diff 获取失败");
    expect(input).toContain("not a git repository");
  });

  it("keeps skipped non-repository roots visible", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).toContain("D:/r/docs（not-repository）");
  });

  it("instructs the model to emit repo on every code-comment", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).toContain("::code-comment{");
    expect(input).toContain('repo="<分节头的仓库键>"');
  });
});

describe("REVIEW_TOOL_DENYLIST", () => {
  it("blocks the mutating file tools", () => {
    expect(REVIEW_TOOL_DENYLIST).toContain("Edit");
    expect(REVIEW_TOOL_DENYLIST).toContain("Write");
    expect(REVIEW_TOOL_DENYLIST).toContain("ApplyPatch");
  });
});
