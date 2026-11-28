import type {
  PullRequestFileSnapshot,
  PullRequestPublishCommentRequest,
  PullRequestSummary,
} from "@zcode/shared";
import { parseAnchorableLines } from "./anchorableLines.js";
import { parseCliJson, runCli } from "./cliRunner.js";
import type { PullRequestCliProvider } from "./pullRequestCliProvider.js";

/**
 * GitLab 走 glab：数据查询统一走 `glab api`（减少对 glab 子命令旗标的版本依赖），
 * 评论发布用 glab 一级命令（D4 表格裁决的形态）。
 */

/** glab api 的项目标识需要 URL-encode（owner/repo → owner%2Frepo）。 */
function encodeProjectPath(owner: string, repo: string): string {
  return `${encodeURIComponent(owner)}%2F${encodeURIComponent(repo)}`;
}

interface GlabMrJson {
  iid: number;
  title: string;
  state: "opened" | "closed" | "merged";
  author: { username: string } | null;
  /** ISO 8601。 */
  updated_at: string;
  /** 最新 commit SHA，等价于 PR head。 */
  sha: string;
  source_branch: string;
  target_branch: string;
  /** GitLab 以字符串给文件数；additions/deletions 列表接口不提供，用 0 占位。 */
  changes_count?: string | null;
  draft?: boolean;
}

interface GlabMrDiffJson {
  old_path: string;
  new_path: string;
  diff: string | null;
  new_file?: boolean;
  deleted_file?: boolean;
  renamed_file?: boolean;
}

function toSummary(mr: GlabMrJson, owner: string, repo: string): PullRequestSummary {
  return {
    ref: {
      host: "gitlab",
      owner,
      repo,
      number: mr.iid,
      headSha: mr.sha,
      baseBranch: mr.target_branch,
      headBranch: mr.source_branch,
    },
    title: mr.title,
    state: mr.state === "opened" ? "open" : mr.state,
    author: mr.author?.username ?? "",
    isDraft: mr.draft ?? false,
    updatedAt: Date.parse(mr.updated_at) || 0,
    additions: 0,
    deletions: 0,
    changedFiles: Number.parseInt(mr.changes_count ?? "0", 10) || 0,
  };
}

function toGitLabState(state: "open" | "closed" | "merged" | "all" | undefined): string {
  if (!state || state === "all") {
    return "all";
  }
  return state === "open" ? "opened" : state;
}

function diffToSnapshot(entry: GlabMrDiffJson): PullRequestFileSnapshot {
  const patch = entry.diff && entry.diff.length > 0 ? entry.diff : null;
  const status: PullRequestFileSnapshot["status"] = entry.new_file
    ? "added"
    : entry.deleted_file
      ? "removed"
      : entry.renamed_file
        ? "renamed"
        : "modified";
  return {
    path: entry.new_path,
    status,
    patch,
    ...(patch ? { anchorableLines: parseAnchorableLines(patch) } : {}),
  };
}

/** 行级评论按 side 选 --line（新侧）或 --old-line（旧侧）（§6.6 LINE-05）。 */
function lineNoteArgs(params: PullRequestPublishCommentRequest): string[] {
  const anchor = params.anchor;
  if (!anchor || anchor.kind === "file") {
    return anchor ? ["--file", anchor.path] : [];
  }
  if (anchor.kind === "line") {
    return [
      "--file",
      anchor.path,
      anchor.side === "left" ? "--old-line" : "--line",
      String(anchor.line),
    ];
  }
  // 多行区间用 --line <start>:<end>（§6.6）；GitLab 只支持新侧区间。
  return ["--file", anchor.path, "--line", `${anchor.startLine}:${anchor.endLine}`];
}

export function createGitlabCliProvider(binaryPath: string): PullRequestCliProvider {
  return {
    host: "gitlab",

    async checkAvailability(cwd) {
      const result = await runCli(binaryPath, { cwd, args: ["auth", "status"] });
      if (result.timedOut) {
        return { available: false, reason: "glab auth status timed out." };
      }
      if (result.exitCode !== 0) {
        return {
          available: false,
          reason: result.stderr.trim() || "glab is not logged in. Run `glab auth login` first.",
        };
      }
      return { available: true };
    },

    async listPullRequests(cwd, owner, repo, state) {
      const project = encodeProjectPath(owner, repo);
      const result = await runCli(binaryPath, {
        cwd,
        args: [
          "api",
          `projects/${project}/merge_requests?state=${toGitLabState(state)}&per_page=50&order_by=updated_at`,
        ],
      });
      const mrs = parseCliJson<GlabMrJson[]>(result, "glab api merge_requests");
      return mrs.map((mr) => toSummary(mr, owner, repo));
    },

    async getCurrentPullRequest(cwd, owner, repo, branchName) {
      const project = encodeProjectPath(owner, repo);
      const result = await runCli(binaryPath, {
        cwd,
        args: [
          "api",
          `projects/${project}/merge_requests?source_branch=${encodeURIComponent(branchName)}&state=opened&per_page=1`,
        ],
      });
      if (result.exitCode !== 0 || result.timedOut) {
        return null;
      }
      try {
        const mrs = parseCliJson<GlabMrJson[]>(result, "glab api merge_requests");
        return mrs.length > 0 ? toSummary(mrs[0]!, owner, repo) : null;
      } catch {
        return null;
      }
    },

    async getPullRequestFiles(cwd, ref) {
      const project = encodeProjectPath(ref.owner, ref.repo);
      const endpoint = `projects/${project}/merge_requests/${ref.number}/diffs`;
      const snapshots: PullRequestFileSnapshot[] = [];
      const perPage = 100;
      for (let page = 1; page <= 30; page += 1) {
        const result = await runCli(binaryPath, {
          cwd,
          args: ["api", `${endpoint}?per_page=${perPage}&page=${page}`],
        });
        const entries = parseCliJson<GlabMrDiffJson[]>(result, "glab api mr diffs");
        for (const entry of entries) {
          snapshots.push(diffToSnapshot(entry));
        }
        if (entries.length < perPage) {
          break;
        }
      }
      return snapshots;
    },

    async publishComment(cwd, params) {
      const { ref, body } = params;
      // glab mr note create：PR 级 / 文件级 / 行级 / 回复由旗标区分（D4、§6.6）。
      const args = [
        "mr",
        "note",
        "create",
        String(ref.number),
        "--message",
        body,
        ...lineNoteArgs(params),
      ];
      if (params.inReplyTo !== undefined) {
        args.push("--reply", params.inReplyTo);
      }
      const result = await runCli(binaryPath, { cwd, args });
      if (result.exitCode !== 0 || result.timedOut) {
        throw new Error(
          `glab mr note create failed (exit=${result.exitCode}): ${result.stderr.slice(0, 400) || "no stderr"}`,
        );
      }
      // glab 的成功输出是非结构化文本，拿不到 note id / permalink；留空由 UI 降级展示。
      return { commentId: "", url: "" };
    },
  };
}
