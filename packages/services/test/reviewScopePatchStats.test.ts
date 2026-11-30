import { describe, expect, it } from "vitest";
import type { PullRequestFileSnapshot } from "@zcode/shared";
import { countPatchLines } from "../src/review/reviewScope.js";

// countPatchLines 是 MR 列表 / 详情行数展示与评审计划统计的同一口径（§3.1、§8.1）；
// 导出复用后成为跨包 API，hunk 头排除、null patch、空串边界钉死。
describe("countPatchLines（MR 变更行数统计口径）", () => {
  const file = (patch: string | null): PullRequestFileSnapshot => ({
    path: "a.ts",
    status: "modified",
    patch,
  });

  it("统计 + / - 行，排除 diff 文件头（+++ / ---）", () => {
    const counts = countPatchLines([
      file("@@ -1,3 +1,4 @@\n context\n-old\n+new\n+added\n+++ b/a.ts\n--- a/a.ts"),
    ]);
    expect(counts).toEqual({ additions: 2, deletions: 1 });
  });

  it("null patch（二进制 / 超大文件）与空文件列表不计入", () => {
    expect(countPatchLines([file(null)])).toEqual({ additions: 0, deletions: 0 });
    expect(countPatchLines([])).toEqual({ additions: 0, deletions: 0 });
  });

  it("多文件累计；纯新增 MR 只报 additions（对应组件单侧隐藏）", () => {
    const counts = countPatchLines([file("+a\n+b"), file("+c\n-d")]);
    expect(counts).toEqual({ additions: 3, deletions: 1 });
    expect(countPatchLines([file("+only")])).toEqual({ additions: 1, deletions: 0 });
  });
});
