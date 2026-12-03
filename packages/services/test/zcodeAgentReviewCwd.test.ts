import { describe, expect, it } from "vitest";
import { join, resolve } from "node:path";
import { getDataBaseDir } from "../src/paths.js";
import { isManagedReviewCwd } from "../src/zcode-agent/zcodeAgentService.js";
import { resolveManagedWorktreeRoot } from "@zcode/shared/managed-worktree";

// 评审会话 cwd 的受控放行边界（§7.4，2026-11-30；v7 §3.1b 增受管 worktree 根）：
// createSession.cwd 仅放行 <dataBaseDir>/reviews 受管落点与受管 worktree 根；
// 前缀伪造与越界路径必须拒绝——这是安全判定，不是行为细节，
// 边界漂移（startsWith 少了 sep、resolve 归一丢失）直接失败。
describe("isManagedReviewCwd（createSession.cwd 受控放行）", () => {
  const reviewRoot = resolve(join(getDataBaseDir(), "reviews"));
  const worktreeRoot = resolve(resolveManagedWorktreeRoot(getDataBaseDir()));

  it("reviews/ 受管落点放行（含克隆产物与 external 目录）", () => {
    expect(isManagedReviewCwd(join(reviewRoot, "github-acme-demo-418"))).toBe(true);
    expect(isManagedReviewCwd(join(reviewRoot, "external"))).toBe(true);
  });

  it("v7 受管 worktree 根放行（worktree CR 会话的执行 cwd，§3.1b）", () => {
    expect(isManagedReviewCwd(join(worktreeRoot, "3f2a", "repo"))).toBe(true);
  });

  it("前缀伪造与越界路径拒绝（reviews/worktrees 同级 / 相似名 / 任意目录）", () => {
    // 受管根本身不是合法会话 cwd：会话 cwd 是其下子目录，fail-closed。
    expect(isManagedReviewCwd(reviewRoot)).toBe(false);
    expect(isManagedReviewCwd(worktreeRoot)).toBe(false);
    expect(isManagedReviewCwd(resolve(join(reviewRoot, "..", "reviews-evil")))).toBe(false);
    expect(isManagedReviewCwd(resolve(join(worktreeRoot, "..", "worktrees-evil")))).toBe(false);
    expect(isManagedReviewCwd(resolve(join(reviewRoot, "..", "tasks")))).toBe(false);
    expect(isManagedReviewCwd(resolve("D:/elsewhere/reviews/anything"))).toBe(false);
    expect(isManagedReviewCwd(resolve("D:/elsewhere/worktrees/anything"))).toBe(false);
    expect(isManagedReviewCwd(resolve(reviewRoot + "-suffix"))).toBe(false);
    expect(isManagedReviewCwd(resolve(worktreeRoot + "-suffix"))).toBe(false);
  });

  it("相对路径按 resolve 归一后判定，不因形态差异放行越界", () => {
    expect(isManagedReviewCwd("./relative-reviews")).toBe(false);
  });
});
