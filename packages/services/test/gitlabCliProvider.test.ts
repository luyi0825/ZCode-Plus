// buildGitStylePatch：GitLab diffs API 缺 git 文件头导致 PatchDiff 崩溃的回归测试。
// buildDiffStatsQuery / mergeDiffStats：列表接口无行数统计、GraphQL 批量补齐的回归测试。
import { describe, expect, it } from "vitest";
import type { PullRequestSummary } from "@zcode/shared";
import {
  buildDiffStatsQuery,
  buildGitStylePatch,
  mergeDiffStats,
} from "../src/pull-request/gitlabCliProvider.js";

function entry(
  overrides: Partial<{
    old_path: string;
    new_path: string;
    diff: string | null;
    new_file: boolean;
    deleted_file: boolean;
    renamed_file: boolean;
  }> = {},
) {
  return {
    old_path: "src/foo.ts",
    new_path: "src/foo.ts",
    diff: "@@ -1,2 +1,2 @@\n const a = 1;\n-const b = 2;\n+const b = 20;",
    new_file: false,
    deleted_file: false,
    renamed_file: false,
    ...overrides,
  };
}

describe("buildGitStylePatch", () => {
  it("prepends git file headers for hunk-only diffs", () => {
    const patch = buildGitStylePatch(entry());
    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -1,2 +1,2 @@",
        " const a = 1;",
        "-const b = 2;",
        "+const b = 20;",
      ].join("\n"),
    );
  });

  it("uses /dev/null for added files", () => {
    // GitLab API 对新增/删除文件返回 old_path === new_path（与 git diff --git 头一致）。
    const patch = buildGitStylePatch(
      entry({ new_file: true, old_path: "src/new.ts", new_path: "src/new.ts" }),
    );
    expect(patch).toContain("diff --git a/src/new.ts b/src/new.ts\n--- /dev/null\n+++ b/src/new.ts");
  });

  it("uses /dev/null for deleted files", () => {
    const patch = buildGitStylePatch(
      entry({ deleted_file: true, old_path: "src/gone.ts", new_path: "src/gone.ts" }),
    );
    expect(patch).toContain("diff --git a/src/gone.ts b/src/gone.ts\n--- a/src/gone.ts\n+++ /dev/null");
  });

  it("keeps old/new paths distinct for renamed files", () => {
    const patch = buildGitStylePatch(
      entry({ renamed_file: true, old_path: "src/old.ts", new_path: "src/new.ts" }),
    );
    expect(patch).toContain("diff --git a/src/old.ts b/src/new.ts\n--- a/src/old.ts\n+++ b/src/new.ts");
  });

  it("passes through diffs that already carry a git header", () => {
    const full = "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b";
    expect(buildGitStylePatch(entry({ diff: full }))).toBe(full);
  });

  it("returns null for empty or missing diff", () => {
    expect(buildGitStylePatch(entry({ diff: null }))).toBeNull();
    expect(buildGitStylePatch(entry({ diff: "" }))).toBeNull();
  });
});

describe("buildDiffStatsQuery", () => {
  it("builds a batched GraphQL query with project path and iids", () => {
    const query = buildDiffStatsQuery([474, 477], "mit/hr/hr-basic");
    expect(query).toBe(
      'query { project(fullPath: "mit/hr/hr-basic") { mergeRequests(iids: ["474", "477"], first: 100) { nodes { iid diffStatsSummary { additions deletions fileCount } } } } }',
    );
  });

  it("returns null when no valid iid or unsafe project path", () => {
    expect(buildDiffStatsQuery([0, -1], "mit/hr/hr-basic")).toBeNull();
    expect(buildDiffStatsQuery([474], 'mit/hr"basic')).toBeNull();
    expect(buildDiffStatsQuery([474], "mit/hr\\basic")).toBeNull();
  });
});

describe("mergeDiffStats", () => {
  function summary(number: number): PullRequestSummary {
    return {
      ref: {
        host: "gitlab",
        owner: "mit",
        repo: "hr-basic",
        number,
        headSha: "sha",
        baseBranch: "master",
        headBranch: "feature",
      },
      title: "t",
      state: "open",
      author: "a",
      isDraft: false,
      updatedAt: 0,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
    };
  }

  it("merges stats by iid and keeps missing entries untouched", () => {
    const merged = mergeDiffStats([summary(474), summary(477)], [
      { iid: "474", diffStatsSummary: { additions: 12, deletions: 3, fileCount: 2 } },
      { iid: "999", diffStatsSummary: { additions: 1, deletions: 1, fileCount: 1 } },
    ]);
    expect(merged[0]).toMatchObject({ additions: 12, deletions: 3, changedFiles: 2 });
    expect(merged[1]).toMatchObject({ additions: 0, deletions: 0, changedFiles: 0 });
  });

  it("falls back to original values for partial stats", () => {
    const merged = mergeDiffStats([summary(474)], [
      { iid: "474", diffStatsSummary: { additions: 12 } },
    ]);
    expect(merged[0]).toMatchObject({ additions: 12, deletions: 0, changedFiles: 0 });
  });
});
