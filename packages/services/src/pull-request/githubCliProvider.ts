import type {
  PullRequestFileSnapshot,
  PullRequestPublishCommentRequest,
  PullRequestSummary,
} from "@zcode/shared";
import { parseAnchorableLines } from "./anchorableLines.js";
import { parseCliJson, runCli } from "./cliRunner.js";
import type { PullRequestCliProvider } from "./pullRequestCliProvider.js";

/** gh pr list / gh pr view 共用的 JSON 字段集。 */
const GH_PR_JSON_FIELDS = [
  "number",
  "title",
  "state",
  "author",
  "isDraft",
  "updatedAt",
  "additions",
  "deletions",
  "changedFiles",
  "headRefName",
  "baseRefName",
  "headRefOid",
].join(",");

interface GhPrJson {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  author: { login: string } | null;
  isDraft: boolean;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
}

/** GitHub files API 单条记录；patch 缺失 = 二进制或超大文件（D4 已知边界）。 */
interface GhFileJson {
  filename: string;
  status: PullRequestFileSnapshot["status"];
  patch?: string | null;
}

function toSummary(pr: GhPrJson, owner: string, repo: string): PullRequestSummary {
  return {
    ref: {
      host: "github",
      owner,
      repo,
      number: pr.number,
      headSha: pr.headRefOid,
      baseBranch: pr.baseRefName,
      headBranch: pr.headRefName,
    },
    title: pr.title,
    state: pr.state.toLowerCase() as PullRequestSummary["state"],
    author: pr.author?.login ?? "",
    isDraft: pr.isDraft,
    updatedAt: Date.parse(pr.updatedAt) || 0,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
  };
}

function commentAnchorApiFields(
  params: PullRequestPublishCommentRequest,
): Array<[string, string]> {
  const anchor = params.anchor;
  if (!anchor) {
    return [];
  }
  if (anchor.kind === "file") {
    return [
      ["subject_type", "file"],
      ["path", anchor.path],
    ];
  }
  if (anchor.kind === "line") {
    return [
      ["subject_type", "line"],
      ["path", anchor.path],
      ["line", String(anchor.line)],
      ["side", anchor.side],
    ];
  }
  // 多行：start_line + start_side + line + side（§6.6），不用废弃的 position 参数（D4）。
  return [
    ["subject_type", "line"],
    ["path", anchor.path],
    ["line", String(anchor.endLine)],
    ["side", anchor.side],
    ["start_line", String(anchor.startLine)],
    ["start_side", anchor.side],
  ];
}

function toApiArgs(
  endpoint: string,
  fields: Array<[string, string]>,
  body: string,
): string[] {
  const args = ["api", endpoint];
  for (const [name, value] of fields) {
    args.push("-f", `${name}=${value}`);
  }
  args.push("-f", `body=${body}`);
  return args;
}

function extractCommentIdFromUrl(url: string): string {
  // gh pr comment 的 stdout 是评论 URL（…#issuecomment-<id>）。
  const marker = url.lastIndexOf("#issuecomment-");
  return marker >= 0 ? url.slice(marker + "#issuecomment-".length) : "";
}

function fileToSnapshot(file: GhFileJson): PullRequestFileSnapshot {
  const patch = file.patch ?? null;
  return {
    path: file.filename,
    status: file.status,
    patch,
    // 重命名等场景 patch 可能为空串；只有拿到正文才解析可锚定行（§6.1）。
    ...(patch ? { anchorableLines: parseAnchorableLines(patch) } : {}),
  };
}

export function createGithubCliProvider(binaryPath: string): PullRequestCliProvider {
  return {
    host: "github",

    async checkAvailability(cwd) {
      const result = await runCli(binaryPath, { cwd, args: ["auth", "status"] });
      if (result.timedOut) {
        return { available: false, reason: "gh auth status timed out." };
      }
      if (result.exitCode !== 0) {
        return {
          available: false,
          reason: result.stderr.trim() || "gh is not logged in. Run `gh auth login` first.",
        };
      }
      return { available: true };
    },

    async listPullRequests(cwd, owner, repo, state) {
      const args = [
        "pr",
        "list",
        "--repo",
        `${owner}/${repo}`,
        "--json",
        GH_PR_JSON_FIELDS,
        "--limit",
        "50",
      ];
      if (state && state !== "all") {
        args.push("--state", state);
      }
      const result = await runCli(binaryPath, { cwd, args });
      const prs = parseCliJson<GhPrJson[]>(result, "gh pr list");
      return prs.map((pr) => toSummary(pr, owner, repo));
    },

    async getCurrentPullRequest(cwd, owner, repo, branchName) {
      // gh pr view 按当前分支查关联 PR；显式 --repo 避免歧义。
      const result = await runCli(binaryPath, {
        cwd,
        args: [
          "pr",
          "view",
          branchName,
          "--repo",
          `${owner}/${repo}`,
          "--json",
          GH_PR_JSON_FIELDS,
        ],
      });
      if (result.exitCode !== 0 || result.timedOut) {
        // 当前分支没有关联 PR 是常态（CR-07），不是错误。
        return null;
      }
      try {
        return toSummary(parseCliJson<GhPrJson>(result, "gh pr view"), owner, repo);
      } catch {
        return null;
      }
    },

    // GitHub files 上限 3000 个文件（D4）；per_page=100 分页拉全，超过 30 页视为触顶。
    async getPullRequestFiles(cwd, ref) {
      const endpoint = `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files`;
      const snapshots: PullRequestFileSnapshot[] = [];
      const perPage = 100;
      for (let page = 1; page <= 30; page += 1) {
        const result = await runCli(binaryPath, {
          cwd,
          args: ["api", `${endpoint}?per_page=${perPage}&page=${page}`],
        });
        const files = parseCliJson<GhFileJson[]>(result, "gh api pulls/files");
        for (const file of files) {
          snapshots.push(fileToSnapshot(file));
        }
        if (files.length < perPage) {
          break;
        }
      }
      return snapshots;
    },

    async publishComment(cwd, params) {
      const { ref, body } = params;
      if (!params.anchor) {
        // PR 级评论走一级命令（D4）。
        const result = await runCli(binaryPath, {
          cwd,
          args: ["pr", "comment", String(ref.number), "--repo", `${ref.owner}/${ref.repo}`, "--body-file", "-"],
          input: body,
        });
        if (result.exitCode !== 0 || result.timedOut) {
          throw new Error(
            `gh pr comment failed (exit=${result.exitCode}): ${result.stderr.slice(0, 400) || "no stderr"}`,
          );
        }
        return { commentId: extractCommentIdFromUrl(result.stdout.trim()), url: result.stdout.trim() };
      }

      // 文件级与行级共用同一端点，靠 subject_type 区分（D4）。
      const endpoint =
        params.inReplyTo !== undefined
          ? `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments/${params.inReplyTo}/replies`
          : `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments`;
      const fields = commentAnchorApiFields(params);
      if (fields.length > 0 && params.inReplyTo === undefined) {
        // 顶层评论需要锚定到 head commit；回复会自动挂到线程所在 commit（§6.6）。
        fields.push(["commit_id", ref.headSha]);
      }
      const result = await runCli(binaryPath, {
        cwd,
        args: toApiArgs(endpoint, fields, body),
      });
      const json = parseCliJson<{ id: number; html_url?: string }>(result, "gh api comments");
      return {
        commentId: String(json.id),
        url: json.html_url ?? "",
      };
    },
  };
}
