import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ReviewPlan } from "@zcode/shared";
import {
  REVIEW_SKILL_NAME,
  REVIEW_TOOL_DENYLIST,
  buildExternalReviewSessionInput,
  buildReviewSessionInput,
  externalReviewRepoKey,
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

describe("buildReviewSessionInput（事实块，§12）", () => {
  it("每仓库一节，repoRoot 作归属键，统计与文件清单在场", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).toContain("## 仓库 1/2：D:/r/a");
    expect(input).toContain("## 仓库 2/2：D:/r/b");
    expect(input).toContain("变更统计：+2 -1，1 个文件");
    expect(input).toContain("- x.ts");
  });

  it("不内联 diff 文本，并指向 code-review 技能（§12 单源）", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).not.toContain("diff --git");
    expect(input).toContain("code-review");
    expect(input).toContain("::code-comment");
    expect(input).toContain("自行获取");
  });

  it("分支差异来源携带 refs 事实，供 agent 自取 diff", () => {
    const plan = buildPlan({
      repos: [
        {
          repoRoot: "D:/r/a",
          workspacePath: "D:/r/a",
          workspaceInRepoPath: "",
          repoKind: "main-tree",
          source: { kind: "diff", sourceId: "branch-comparison" },
          files: ["x.ts"],
          additions: 2,
          deletions: 1,
          baseRef: "origin/main",
          headRef: "feature/x",
          status: "pending",
        },
      ],
    });
    const input = buildReviewSessionInput(plan);
    expect(input).toContain("分支差异");
    expect(input).toContain("base=origin/main head=feature/x");
  });

  it("marks failed repos explicitly instead of letting the model guess", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).toContain("该仓库的变更事实获取失败");
    expect(input).toContain("not a git repository");
  });

  it("keeps skipped non-repository roots visible", () => {
    const input = buildReviewSessionInput(buildPlan());
    expect(input).toContain("D:/r/docs（not-repository）");
  });

  it("文件清单截断到上限并给自取指引", () => {
    const files = Array.from({ length: 120 }, (_, index) => `f${index + 1}.ts`);
    const input = buildReviewSessionInput(
      buildPlan({
        repos: [
          {
            repoRoot: "D:/r/a",
            workspacePath: "D:/r/a",
            workspaceInRepoPath: "",
            repoKind: "main-tree",
            source: { kind: "diff", sourceId: "unstaged" },
            files,
            additions: 1,
            deletions: 0,
            status: "pending",
          },
        ],
        skippedRoots: [],
      }),
    );
    expect(input).toContain("- f100.ts");
    expect(input).not.toContain("- f101.ts");
    expect(input).toContain("共 120 个");
    expect(input).toContain("git diff --name-only");
  });
});

describe("buildExternalReviewSessionInput（S3 事实块 + Host 代克隆检出目录，§6）", () => {
  const ref = {
    host: "github" as const,
    owner: "acme",
    repo: "demo",
    number: 418,
    headSha: "abc1234def",
    baseBranch: "main",
    headBranch: "feature/x",
  };
  const summary = {
    ref,
    title: "t",
    state: "open" as const,
    author: "a",
    isDraft: false,
    updatedAt: 0,
    additions: 412,
    deletions: 88,
    changedFiles: 7,
  };
  const cloneDir = "D:/soft-data/zcode/reviews/github-acme-demo-418";
  const clonedHead = "fedcba7654";

  it("携带检出目录 / headSha 钉死 / 分支 / 统计 / 归属键，不内联 diff、不给克隆指令", () => {
    const input = buildExternalReviewSessionInput({
      ref,
      summary,
      files: ["src/a.ts"],
      workspacePath: cloneDir,
      headSha: clonedHead,
    });
    expect(input).toContain(`检出目录（你的 cwd）：${cloneDir}`);
    // headSha 用克隆返回值钉死评审目标，不用链接解析时的旧值。
    expect(input).toContain("head fedcba7");
    expect(input).not.toContain("abc1234");
    expect(input).toContain("mr-418");
    expect(input).toContain(`git diff origin/${ref.baseBranch}...HEAD`);
    expect(input).toContain("#418");
    expect(input).toContain("feature/x → main");
    expect(input).toContain("+412 -88");
    expect(input).toContain("- src/a.ts");
    expect(input).toContain(externalReviewRepoKey(ref));
    expect(input).not.toContain("diff --git");
    // agent 自克隆形态废止：输入不再携带克隆地址。
    expect(input).not.toContain("https://");
  });

  it("自建实例域名进归属键；分节指引声明不要克隆", () => {
    const gitlabRef = { ...ref, host: "gitlab" as const };
    const custom = buildExternalReviewSessionInput({
      ref: { ...ref, host: "gitlab" },
      summary,
      files: [],
      workspacePath: cloneDir,
      headSha: clonedHead,
      hostname: "git.n.example.com",
    });
    expect(custom).toContain(externalReviewRepoKey(gitlabRef, "git.n.example.com"));
    expect(custom).toContain("不要克隆");
  });
});

// 提示词单源契约（docs/plugins/code-review-plugin.md §3）：SKILL.md 是只读约束与
// ::code-comment 输出契约的唯一持有处；措辞可改，解析器依赖的格式漂移直接失败。
describe("SKILL.md 提示词契约（解析器依赖）", () => {
  const skillPath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../apps/zcode-cli/packages/code-review-plugin/skills/zcode-code-review/SKILL.md",
  );
  const skill = readFileSync(skillPath, "utf-8");

  it("技能名与契约测试引用一致", () => {
    expect(skill).toContain(`name: ${REVIEW_SKILL_NAME}`);
  });

  it("::code-comment 指令携带全部解析依赖字段", () => {
    const directive = /::code-comment\{[^\n]*\}/u.exec(skill)?.[0];
    expect(directive, "SKILL.md 必须包含一条 ::code-comment 指令").toBeTruthy();
    for (const field of ["title=", "body=", "file=", "start=", "end=", "priority=", "repo="]) {
      expect(directive).toContain(field);
    }
  });

  it("只读约束与收敛底线在场（单源，不再有 services 副本）", () => {
    expect(skill).toContain("不得修改任何文件");
    expect(skill).toContain("git commit / push");
    expect(skill).toContain("新增行");
    expect(skill).toContain("P0–P2");
    expect(skill).toContain("300 字");
  });

  it("变更自取与外部 MR 已检出指引在场（输入不内联 diff 的事实前提）", () => {
    expect(skill).toContain("确定范围与获取变更");
    expect(skill).toContain("git diff");
    // 外部 MR 由 Host 代克隆（§6 2026-11-30）：技能只指引在检出目录里只读取 diff，
    // 自克隆步骤（blob:none / fetch pull//merge-requests/）废止。
    expect(skill).toContain("mr-<编号>");
    expect(skill).toContain("origin/<base分支>...HEAD");
    expect(skill).toContain("不要克隆");
    expect(skill).not.toContain("--filter=blob:none");
  });
});

describe("REVIEW_TOOL_DENYLIST", () => {
  it("blocks the mutating file tools", () => {
    expect(REVIEW_TOOL_DENYLIST).toContain("Edit");
    expect(REVIEW_TOOL_DENYLIST).toContain("Write");
    expect(REVIEW_TOOL_DENYLIST).toContain("ApplyPatch");
  });
});
