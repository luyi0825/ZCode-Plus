import type { PullRequestRef, PullRequestSummary, ReviewPlan, ReviewSource } from "@zcode/shared";

/**
 * 评审会话的输入格式化与只读约束常量（docs/git/code-review-menu-design.md §6.4、D2）。
 * 评审 = 受限的 agent 任务：system prompt 只是第三道防线，强制靠 toolDenylist 与
 * Bash 只读判定（两者由会话创建编排层下发）。
 */

/** 评审会话禁用的写类工具；名称必须与 CLI 工具注册表一致（edit.ts / write.ts / apply-patch.ts）。 */
export const REVIEW_TOOL_DENYLIST: readonly string[] = ["Edit", "Write", "ApplyPatch"];

/** 第三道防线的只读声明；前两层（工具面、Bash 判定）才是强制（§6.4）。 */
export const REVIEW_SYSTEM_PROMPT = [
  "你是代码评审 agent。本次会话是只读评审：",
  "- 不得修改任何文件，不得执行 git commit / push，不得创建 PR，不得发布任何评论。",
  "- 你只阅读代码与 diff，并在回复正文中输出评审发现。",
  "- 只报告你确定的问题；不确定或需要运行才能确认的问题不输出。",
].join("\n");

function describeSource(source: ReviewSource): string {
  if (source.kind === "pull-request") {
    const ref = source.ref;
    return `${ref.host} PR #${ref.number}（head ${ref.headSha.slice(0, 7)}，base ${ref.baseBranch}）`;
  }
  const labels = {
    unstaged: "未暂存变更",
    staged: "已暂存变更",
    "branch-comparison": "分支差异",
  } as const;
  return labels[source.sourceId];
}

const CODE_COMMENT_OUTPUT_SPEC = [
  "## 输出要求",
  "",
  "对每条发现，在回复正文中输出一条 code-comment 结构化指令：",
  "",
  '::code-comment{title="问题标题" body="为什么是问题、影响是什么" file="相对当前仓库工作区的路径" start="起始行" end="结束行" priority="0|1|2|3" repo="<分节头的仓库键>"}',
  "",
  "- priority：0=阻断 1=严重 2=一般 3=轻微。",
  "- repo：必须取分节头的仓库键；多仓库评审不可省略。",
  "- file：相对该仓库工作区（你的 cwd）的路径。",
  "- start / end：可选行号；单行问题只给 start。",
  "- 没有发现时不要输出指令，直接说明未发现问题。",
  // 输出收敛底线（docs/git/code-review-menu-design.md §12，2026-11-29 增补）：
  // 与 /cr 就地命令（code-review-plugin commands/cr.md）同源，修改任一处必须同步另一处。
  "- 收敛规则：发现只锚定 diff 新增行（+ 行），不评审未改动的既有代码。",
  "- 同一根因的多处问题合并为一条发现（位置取首个，其余在 body 中列出）。",
  "- 只报 P0–P2；风格、命名类 P3 不单独输出。",
  "- 最多输出 10 条，超出时只保留优先级最高的；单条 body 不超过 300 字。",
].join("\n");

/** 把评审计划格式化成评审会话的用户输入；分节头带 repoRoot，作为发现项归属键（§6.4）。 */
export function buildReviewSessionInput(plan: ReviewPlan): string {
  const sections = plan.repos.map((repo, index) => {
    const lines = [
      `## 仓库 ${index + 1}/${plan.repos.length}：${repo.repoRoot}`,
      `- 工作区（你的 cwd）：${repo.workspacePath}`,
      `- 变更来源：${describeSource(repo.source)}`,
      `- 变更统计：+${repo.additions} -${repo.deletions}，${repo.files.length} 个文件`,
      "",
      "```diff",
      repo.diffText,
      "```",
    ];
    if (repo.status === "failed") {
      // 该仓库 diff 失败，agent 不需要猜为什么少了一块（§8.5）。
      lines.unshift(`> 该仓库的 diff 获取失败，本次跳过：${repo.error ?? "unknown error"}`);
    }
    return lines.join("\n");
  });

  const skipped =
    plan.skippedRoots.length > 0
      ? [
          "",
          "以下目录不是 git 仓库，未纳入评审：",
          ...plan.skippedRoots.map((skipped) => `- ${skipped.rootPath}（${skipped.reason}）`),
        ].join("\n")
      : "";

  return [
    "# 代码评审任务",
    "",
    "对下列仓库的变更做代码评审。评审是只读的。",
    skipped,
    "",
    ...sections,
    "",
    CODE_COMMENT_OUTPUT_SPEC,
  ].join("\n");
}

/** 外部 MR 评审（S3 免 clone）的发现项归属键：与 shared 的 remote 评审键同一形状。 */
export function externalReviewRepoKey(ref: PullRequestRef, hostname?: string): string {
  return `remote:${ref.host}:${hostname ?? ""}:${ref.owner}/${ref.repo}`;
}

/**
 * 外部 MR 评审输入（§6）：cwd 是外部空目录（reviews/external），diff 文本自包含
 * （来自 resolvePullRequestUrl 的 patch 拼接）；发现项 repo 参数固定为外部仓库键。
 */
export function buildExternalReviewSessionInput(params: {
  ref: PullRequestRef;
  summary: PullRequestSummary;
  diffText: string;
  /** 自建实例域名（评审链接解析得到），进外部仓库归属键。 */
  hostname?: string;
}): string {
  const { ref, summary, diffText } = params;
  const hostLabel = ref.host === "gitlab" ? "GitLab " : "GitHub ";
  return [
    "# 代码评审任务",
    "",
    "对外部 MR 的变更做代码评审。评审是只读的：本次会话的 cwd 是外部空目录，",
    "没有本地代码，所有变更都在下方 diff 中。",
    "",
    `## MR：${hostLabel}${ref.owner}/${ref.repo} #${ref.number}`,
    `- 标题：${summary.title}`,
    `- 分支：${ref.headBranch} → ${ref.baseBranch}（head ${ref.headSha.slice(0, 7)}）`,
    `- 变更统计：+${summary.additions} -${summary.deletions}，${summary.changedFiles} 个文件`,
    "",
    "```diff",
    diffText,
    "```",
    "",
    CODE_COMMENT_OUTPUT_SPEC.replace(
      'repo="<分节头的仓库键>"',
      `repo="${externalReviewRepoKey(ref, params.hostname)}"`,
    ),
  ].join("\n");
}
