import type {
  CommentAnchor,
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestFileSnapshot,
  PullRequestPublishCommentRequest,
  PullRequestRef,
  PullRequestSummary,
} from "@zcode/shared";
import { parseAnchorableLines } from "./anchorableLines.js";
import { parseCliJson, runCli } from "./cliRunner.js";
import type { PullRequestCliContext, PullRequestCliProvider } from "./pullRequestCliProvider.js";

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

/** 行级 review comment（pulls/{n}/comments）。 */
interface GhReviewCommentJson {
  id: number;
  body: string;
  user: { login: string } | null;
  created_at: string;
  html_url: string;
  in_reply_to_id?: number | null;
  path?: string | null;
  line?: number | null;
  original_line?: number | null;
  side?: "LEFT" | "RIGHT" | null;
  commit_id?: string | null;
}

/** PR 级 issue comment（issues/{n}/comments）。 */
interface GhIssueCommentJson {
  id: number;
  body: string;
  user: { login: string } | null;
  created_at: string;
  html_url: string;
}

/** GraphQL reviewThreads：resolve 以线程为单位（§8.2 GitHub 无 discussion 级 API）。 */
interface GhReviewThreadGraphql {
  id: string;
  isResolved: boolean;
  comments: { nodes: Array<{ databaseId: number }> };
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

function commentAnchorApiFields(params: PullRequestPublishCommentRequest): Array<[string, string]> {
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

function toApiArgs(endpoint: string, fields: Array<[string, string]>, body: string): string[] {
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

function reviewCommentToPullRequestComment(
  raw: GhReviewCommentJson,
  threads: Map<number, { discussionId: string; resolved?: boolean }>,
): PullRequestComment {
  const anchor: CommentAnchor | undefined =
    raw.path && (raw.line != null || raw.original_line != null)
      ? {
          kind: "line",
          path: raw.path,
          line: (raw.side === "LEFT" ? raw.original_line : raw.line) ?? raw.original_line ?? 0,
          side: raw.side === "LEFT" ? "left" : "right",
        }
      : raw.path
        ? { kind: "file", path: raw.path }
        : undefined;
  const thread = threads.get(raw.id);
  // in_reply_to_id 直接就是父评论 id（GitHub 顶层评论 id 语义，§10.2）。
  const inReplyTo = raw.in_reply_to_id != null ? String(raw.in_reply_to_id) : undefined;
  return {
    commentId: String(raw.id),
    author: raw.user?.login ?? "",
    body: raw.body,
    createdAt: Date.parse(raw.created_at) || 0,
    ...(anchor ? { anchor } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    // 线程 id 用 GraphQL reviewThread node id；issue 级评论没有线程。
    ...(thread
      ? {
          discussionId: thread.discussionId,
          ...(thread.resolved !== undefined ? { resolved: thread.resolved } : {}),
        }
      : {}),
    url: raw.html_url,
  };
}

export function createGithubCliProvider(binaryPath: string): PullRequestCliProvider {
  return {
    host: "github",

    async checkAvailability(cwd, ctx) {
      // 按 identity 选对登录态（§16 自建实例登录态）：gh auth status 会列出全部已配置实例，
      // 任一 host 未登录即 exit 1，多 host 并存时被无关实例拖累；--hostname 限定目标，
      // GH_HOST 缺省即 github.com。
      const hostname = ctx?.env?.GH_HOST ?? "github.com";
      const result = await runCli(binaryPath, {
        cwd,
        args: ["auth", "status", "--hostname", hostname],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      if (result.timedOut) {
        return { available: false, reason: "gh auth status timed out." };
      }
      if (result.exitCode !== 0) {
        return {
          available: false,
          reason:
            result.stderr.trim() ||
            "gh is not logged in. Run `gh auth login --hostname <host>` first.",
        };
      }
      return { available: true };
    },

    async listPullRequests(cwd, owner, repo, state, ctx) {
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
      const result = await runCli(binaryPath, {
        cwd,
        args,
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      const prs = parseCliJson<GhPrJson[]>(result, "gh pr list");
      return prs.map((pr) => toSummary(pr, owner, repo));
    },

    async getCurrentPullRequest(cwd, owner, repo, branchName, ctx) {
      // gh pr view 按当前分支查关联 PR；显式 --repo 避免歧义；自建实例经 host env 指向（§6）。
      const result = await runCli(binaryPath, {
        cwd,
        args: ["pr", "view", branchName, "--repo", `${owner}/${repo}`, "--json", GH_PR_JSON_FIELDS],
        ...(ctx?.env ? { env: ctx.env } : {}),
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

    async fetchPullRequestSummary(cwd, ref, ctx) {
      const result = await runCli(binaryPath, {
        cwd,
        args: [
          "pr",
          "view",
          String(ref.number),
          "--repo",
          `${ref.owner}/${ref.repo}`,
          "--json",
          GH_PR_JSON_FIELDS,
        ],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      return toSummary(parseCliJson<GhPrJson>(result, "gh pr view"), ref.owner, ref.repo);
    },

    // GitHub files 上限 3000 个文件（D4）；per_page=100 分页拉全，超过 30 页视为触顶。
    async getPullRequestFiles(cwd, ref, ctx) {
      const endpoint = `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files`;
      const snapshots: PullRequestFileSnapshot[] = [];
      const perPage = 100;
      for (let page = 1; page <= 30; page += 1) {
        const result = await runCli(binaryPath, {
          cwd,
          args: ["api", `${endpoint}?per_page=${perPage}&page=${page}`],
          ...(ctx?.env ? { env: ctx.env } : {}),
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

    async getPullRequestComments(cwd, ref, ctx) {
      const env = ctx?.env;
      // 行级 review comments + PR 级 issue comments（§8.2）。
      const reviewResult = await runCli(binaryPath, {
        cwd,
        args: ["api", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments?per_page=100`],
        ...(env ? { env } : {}),
      });
      const reviewComments = parseCliJson<GhReviewCommentJson[]>(
        reviewResult,
        "gh api pulls/comments",
      );
      const issueResult = await runCli(binaryPath, {
        cwd,
        args: ["api", `repos/${ref.owner}/${ref.repo}/issues/${ref.number}/comments?per_page=100`],
        ...(env ? { env } : {}),
      });
      const issueComments = parseCliJson<GhIssueCommentJson[]>(
        issueResult,
        "gh api issues/comments",
      );

      // reviewThreads 的 id / resolved 态经 GraphQL 拿；失败不阻塞评论列表，只缺 resolve 态。
      const threads = new Map<number, { discussionId: string; resolved?: boolean }>();
      const threadIdByDatabaseId = new Map<number, { id: string; isResolved: boolean }>();
      try {
        const graphqlResult = await runCli(binaryPath, {
          cwd,
          args: [
            "api",
            "graphql",
            "-f",
            `query=query { repository(owner: "${ref.owner}", name: "${ref.repo}") { pullRequest(number: ${ref.number}) { reviewThreads(first: 100) { nodes { id isResolved comments(first: 100) { nodes { databaseId } } } } } } }`,
          ],
          ...(env ? { env } : {}),
        });
        const payload = parseCliJson<{
          data?: {
            repository?: {
              pullRequest?: {
                reviewThreads?: { nodes?: GhReviewThreadGraphql[] | null } | null;
              } | null;
            } | null;
          };
        }>(graphqlResult, "gh api graphql reviewThreads");
        for (const node of payload.data?.repository?.pullRequest?.reviewThreads?.nodes ?? []) {
          for (const comment of node.comments.nodes) {
            threadIdByDatabaseId.set(comment.databaseId, {
              id: node.id,
              isResolved: node.isResolved,
            });
          }
        }
      } catch {
        // GraphQL 失败（权限 / 版本）降级为无线程 id：评论可见，Resolve 动作不可用。
      }
      for (const [databaseId, thread] of threadIdByDatabaseId) {
        threads.set(databaseId, { discussionId: thread.id, resolved: thread.isResolved });
      }

      const comments: PullRequestComment[] = [];
      for (const raw of reviewComments) {
        comments.push(reviewCommentToPullRequestComment(raw, threads));
      }
      for (const raw of issueComments) {
        comments.push({
          commentId: String(raw.id),
          author: raw.user?.login ?? "",
          body: raw.body,
          createdAt: Date.parse(raw.created_at) || 0,
          url: raw.html_url,
        });
      }
      return comments;
    },

    async resolveDiscussion(cwd, ref, discussionId, resolved, ctx) {
      // GitHub 只有 review thread 有 resolve；issue 级评论没有线程概念，直接报错不静默。
      const mutation = resolved
        ? `mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } } }`
        : `mutation($thread: ID!) { unresolveReviewThread(input: { threadId: $thread }) { thread { isResolved } } }`;
      const result = await runCli(binaryPath, {
        cwd,
        args: ["api", "graphql", "-f", `query=${mutation}`, "-f", `thread=${discussionId}`],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      if (result.exitCode !== 0 || result.timedOut) {
        throw new Error(
          `gh api resolveReviewThread failed (exit=${result.exitCode}): ${result.stderr.slice(0, 400) || "no stderr"}`,
        );
      }
      const payload = parseCliJson<{ errors?: unknown }>(result, "gh api resolveReviewThread");
      if (payload.errors) {
        throw new Error(
          `resolveReviewThread returned errors: ${JSON.stringify(payload.errors).slice(0, 400)}`,
        );
      }
    },

    async publishComment(cwd, params, ctx) {
      const { ref, body } = params;
      if (!params.anchor) {
        // PR 级评论走一级命令（D4）。
        const result = await runCli(binaryPath, {
          cwd,
          args: [
            "pr",
            "comment",
            String(ref.number),
            "--repo",
            `${ref.owner}/${ref.repo}`,
            "--body-file",
            "-",
          ],
          input: body,
          ...(ctx?.env ? { env: ctx.env } : {}),
        });
        if (result.exitCode !== 0 || result.timedOut) {
          throw new Error(
            `gh pr comment failed (exit=${result.exitCode}): ${result.stderr.slice(0, 400) || "no stderr"}`,
          );
        }
        return {
          commentId: extractCommentIdFromUrl(result.stdout.trim()),
          url: result.stdout.trim(),
        };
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
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      const json = parseCliJson<{ id: number; html_url?: string }>(result, "gh api comments");
      return {
        commentId: String(json.id),
        url: json.html_url ?? "",
      };
    },

    async createPullRequest(cwd, owner, repo, params, ctx) {
      const args = [
        "api",
        "-X",
        "POST",
        `repos/${owner}/${repo}/pulls`,
        "-f",
        `title=${params.title}`,
        "-f",
        `head=${params.headBranch}`,
        "-f",
        `base=${params.baseBranch}`,
      ];
      if (params.description) {
        args.push("-f", `body=${params.description}`);
      }
      if (params.draft) {
        // 布尔字段走 -F（typed），-f 会把 true 当字符串传。
        args.push("-F", "draft=true");
      }
      const result = await runCli(binaryPath, {
        cwd,
        args,
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      const created = parseCliJson<{ number: number }>(result, "gh api pulls create");
      // REST 创建响应不含 additions / deletions / changedFiles，回读一次拿完整摘要。
      const view = await runCli(binaryPath, {
        cwd,
        args: [
          "pr",
          "view",
          String(created.number),
          "--repo",
          `${owner}/${repo}`,
          "--json",
          GH_PR_JSON_FIELDS,
        ],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      return toSummary(parseCliJson<GhPrJson>(view, "gh pr view"), owner, repo);
    },
  };
}
