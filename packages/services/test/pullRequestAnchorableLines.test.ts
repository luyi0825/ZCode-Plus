import { describe, expect, it } from "vitest";
import { isLineAnchorable, parseAnchorableLines } from "../src/pull-request/anchorableLines.js";

describe("parseAnchorableLines", () => {
  it("collects context, added and removed lines across hunks", () => {
    const patch = [
      "@@ -1,3 +1,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 20;",
      "+const b2 = 22;",
      " const c = 3;",
      "@@ -10,3 +11,4 @@",
      " const d = 4;",
      "+const e = 5;",
      " const f = 6;",
      " const g = 7;",
    ].join("\n");

    const lines = parseAnchorableLines(patch);
    // 上下文与新增行进新侧：第一个 hunk 新侧 1..4，第二个 hunk 新侧 11..14。
    expect(lines.right).toEqual([1, 2, 3, 4, 11, 12, 13, 14]);
    // 上下文与删除行进旧侧：第一个 hunk 旧侧 1..3，第二个 hunk 旧侧 10..12。
    expect(lines.left).toEqual([1, 2, 3, 10, 11, 12]);
  });

  it("defaults hunk count to 1 when omitted", () => {
    const patch = ["@@ -3 +3 @@", "-old", "+new"].join("\n");
    const lines = parseAnchorableLines(patch);
    expect(lines.left).toEqual([3]);
    expect(lines.right).toEqual([3]);
  });

  it("handles pure-addition hunks with zero old count", () => {
    const patch = ["@@ -0,0 +1,3 @@", "+a", "+b", "+c"].join("\n");
    const lines = parseAnchorableLines(patch);
    expect(lines.right).toEqual([1, 2, 3]);
    expect(lines.left).toEqual([]);
  });

  it("handles pure-deletion hunks with zero new count", () => {
    const patch = ["@@ -1,3 +0,0 @@", "-a", "-b", "-c"].join("\n");
    const lines = parseAnchorableLines(patch);
    expect(lines.right).toEqual([]);
    expect(lines.left).toEqual([1, 2, 3]);
  });

  it("ignores no-newline markers without consuming line numbers", () => {
    const patch = ["@@ -1,2 +1,2 @@", "-old", "\\ No newline at end of file", "+new", "\\ No newline at end of file"].join("\n");
    const lines = parseAnchorableLines(patch);
    expect(lines.left).toEqual([1]);
    expect(lines.right).toEqual([1]);
  });

  it("returns empty collections for a patch without hunks", () => {
    const patch = "diff --git a/x.txt b/x.txt\nnew file mode 100644\n";
    expect(parseAnchorableLines(patch)).toEqual({ right: [], left: [] });
  });

  it("does not leak content past a malformed hunk into line numbers", () => {
    // hunk 声明 2 行新侧，但正文给了 3 行；第三行不应被采集。
    const patch = ["@@ -1,1 +1,2 @@", "+a", "+b", "+c"].join("\n");
    const lines = parseAnchorableLines(patch);
    expect(lines.right).toEqual([1, 2]);
  });
});

describe("isLineAnchorable", () => {
  const lines = { right: [1, 2, 3], left: [2] };

  it("matches right-side lines only against the right collection", () => {
    expect(isLineAnchorable(lines, 1, "right")).toBe(true);
    expect(isLineAnchorable(lines, 1, "left")).toBe(false);
  });

  it("matches removed lines against the left collection", () => {
    expect(isLineAnchorable(lines, 2, "left")).toBe(true);
  });

  it("rejects lines outside any hunk", () => {
    expect(isLineAnchorable(lines, 99, "right")).toBe(false);
    expect(isLineAnchorable(lines, 99, "left")).toBe(false);
  });
});
