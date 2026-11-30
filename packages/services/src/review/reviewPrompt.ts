import type {
  PullRequestRef,
  PullRequestSummary,
  ReviewPlan,
  ReviewRepoPlan,
  ReviewSource,
} from "@zcode/shared";

/**
 * 评审会话输入组装（docs/git/code-review-menu-design.md §12）。
 *
 * 提示词文案的唯一来源是内置插件 `code-review` 的 SKILL.md（agent 在会话内经 Skill 工具
 * 加载）。本模块**不持有任何约束 / 流程 / 输出契约文案**（旧 REVIEW_SYSTEM_PROMPT /
 * CODE_COMMENT_OUTPUT_SPEC 已删），只做两件事：
 *
 * 1. 输出一句稳定的技能指向（协议头：引用插件资产，不是提示词副本）；
 * 2. 把评审计划格式化成**纯事实块**（仓库键 / cwd / 来源与 refs / 统计 / 文件清单），
 *    diff 文本一律不内联——变更由 agent 按目标形态自行获取（本地 git diff /
 *    gh pr diff / 外部 MR 在 Host 代克隆的检出目录里只读 diff），输入体量与 diff 大小无关。
 *
 * 契约钉死：`reviewPrompt.test.ts` 读取 SKILL.md 断言指令格式在场，措辞可改、格式漂移直接失败。
 */

/** 评审技能名（apps/zcode-cli/packages/code-review-plugin/skills/zcode-code-review）；zcode- 前缀防同名遮蔽。 */
export const REVIEW_SKILL_NAME = "zcode-code-review";

/** 评审会话禁用的写类工具；名称必须与 CLI 工具注册表一致（edit.ts / write.ts / apply-patch.ts）。 */
export const REVIEW_TOOL_DENYLIST: readonly string[] = ["Edit", "Write", "ApplyPatch"];

/** 事实块中文件清单的截断上限；全量清单 agent 可用 git diff --name-only 自取。 */
const FACTS_FILE_LIST_LIMIT = 100;

/** 技能指向（协议头）：把输出契约与变更获取方式委托给插件 SKILL.md 单源。 */
const SKILL_INVOCATION_PREFIX = [
  `请加载 ${REVIEW_SKILL_NAME} 技能并严格按其只读约束、判断口径与输出契约（::code-comment 指令）执行本次评审。`,
  "变更内容不在本消息中给出：按该技能「确定范围与获取变更」一节，结合下方事实自行获取；本消息只提供目标事实。",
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

/** 文件清单事实（截断到上限，超限给计数与自取指引）。 */
function fileListFacts(files: readonly string[]): string[] {
  const listed = files.slice(0, FACTS_FILE_LIST_LIMIT);
  if (listed.length === 0) {
    return [];
  }
  return [
    "- 变更文件：",
    ...listed.map((file) => `  - ${file}`),
    ...(files.length > listed.length
      ? [`  - ……（共 ${files.length} 个，可用 git diff --name-only 自取全量清单）`]
      : []),
  ];
}

/** 单仓库的事实分节；失败仓库显式留痕，agent 不猜为什么少了一块（§8.5）。 */
function repoFactsSection(repo: ReviewRepoPlan, index: number, total: number): string {
  const lines = [
    `## 仓库 ${index + 1}/${total}：${repo.repoRoot}`,
    `- 工作区（你的 cwd）：${repo.workspacePath}`,
    `- 变更来源：${describeSource(repo.source)}`,
    `- 变更统计：+${repo.additions} -${repo.deletions}，${repo.files.length} 个文件`,
  ];
  if (repo.baseRef !== undefined || repo.headRef !== undefined) {
    lines.push(`- refs：base=${repo.baseRef ?? "(当前分支 upstream)"} head=${repo.headRef ?? "HEAD"}`);
  }
  lines.push(...fileListFacts(repo.files));
  if (repo.status === "failed") {
    lines.unshift(`> 该仓库的变更事实获取失败，本次跳过：${repo.error ?? "unknown error"}`);
  }
  return lines.join("\n");
}

/** 评审计划 → 会话首条输入：技能指向 + 纯事实块（托管路径，§12）。 */
export function buildReviewSessionInput(plan: ReviewPlan): string {
  const sections = plan.repos.map((repo, index) => repoFactsSection(repo, index, plan.repos.length));
  const skipped =
    plan.skippedRoots.length > 0
      ? [
          "",
          "以下目录不是 git 仓库，未纳入评审：",
          ...plan.skippedRoots.map((skipped) => `- ${skipped.rootPath}（${skipped.reason}）`),
        ].join("\n")
      : "";
  return [
    SKILL_INVOCATION_PREFIX,
    "",
    "# 评审目标事实",
    "",
    "对下列仓库的变更做代码评审。评审是只读的。",
    skipped,
    "",
    ...sections,
  ].join("\n");
}

/** 外部 MR 评审（S3）的发现项归属键：与 shared 的 remote 评审键同一形状。 */
export function externalReviewRepoKey(ref: PullRequestRef, hostname?: string): string {
  return `remote:${ref.host}:${hostname ?? ""}:${ref.owner}/${ref.repo}`;
}

/**
 * 外部 MR 评审输入（§6，2026-11-30 起 Host 代克隆）：发起编排层先经
 * `clonePullRequestWorkspace` 克隆检出 MR head，会话 cwd = 克隆目录。本输入只携带事实
 * （检出目录 / refs 与 headSha / 统计 / 清单），不内联 diff 文本；agent 在检出目录里
 * 只跑只读 `git diff origin/<base>...HEAD`，克隆与写盘动作不进只读评审会话。
 * headSha 用克隆返回值（远端已推进时新于 ref.headSha）钉死评审目标，agent 结论与
 * 登记记录对得上账。
 */
export function buildExternalReviewSessionInput(params: {
  ref: PullRequestRef;
  summary: PullRequestSummary;
  files: readonly string[];
  /** Host 克隆编排产出的检出目录（评审会话 cwd）；声明必须与真实 cwd 一致。 */
  workspacePath: string;
  /** 克隆检出后的实际 head commit；以它为本次评审目标，不用链接解析时的旧值。 */
  headSha: string;
  /** 自建实例域名（评审链接解析得到），进外部仓库归属键。 */
  hostname?: string;
}): string {
  const { ref, summary, files, workspacePath, headSha, hostname } = params;
  const hostLabel = ref.host === "gitlab" ? "GitLab " : "GitHub ";
  return [
    SKILL_INVOCATION_PREFIX,
    "",
    "# 评审目标事实",
    "",
    `对外部 MR 的变更做代码评审。评审是只读的。你的 cwd 是已检出该 MR head 的克隆目录（产品代为克隆，本地分支 mr-${ref.number}）：不要克隆、不要改动检出内容，直接在 cwd 取变更。`,
    "",
    `## MR：${hostLabel}${ref.owner}/${ref.repo} #${ref.number}`,
    `- 检出目录（你的 cwd）：${workspacePath}`,
    `- MR 编号：${ref.number}（head ${headSha.slice(0, 7)}，以该 commit 为准；远端后续推进不改变本次评审目标）`,
    `- 分支：${ref.headBranch} → ${ref.baseBranch}`,
    `- 获取变更：git diff origin/${ref.baseBranch}...HEAD`,
    `- 变更统计：+${summary.additions} -${summary.deletions}，${summary.changedFiles} 个文件`,
    ...fileListFacts([...files]),
    "",
    `发现项指令的 repo 参数固定取：${externalReviewRepoKey(ref, hostname)}`,
  ].join("\n");
}
