import type {
  CommentAnchor,
  PullRequestComment,
  PullRequestFileSnapshot,
  PullRequestRef,
  PullRequestSummary,
} from "@zcode/shared";
import { parseAnchorableLines } from "./anchorableLines.js";
import { parseCliJson, runCli } from "./cliRunner.js";
import type { PullRequestCliContext, PullRequestCliProvider } from "./pullRequestCliProvider.js";

/**
 * GitLab 走 glab：数据查询统一走 `glab api`（减少对 glab 子命令旗标的版本依赖），
 * 评论发布也走 `glab api`（能拿到 note id / permalink，且行级 position 可精确构造）。
 * 自建实例经 ctx.env.GITLAB_HOST 切换（§6）；glab api 按 project path 精确操作，
 * 不依赖 cwd 的 git 推断，因此免 clone 场景 cwd 只需存在即可。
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
  /** 行级评论 position 载荷需要的三把 SHA（§9.2）。 */
  diff_refs?: { base_sha: string; start_sha: string; head_sha: string } | null;
}

interface GlabMrDiffJson {
  old_path: string;
  new_path: string;
  diff: string | null;
  new_file?: boolean;
  deleted_file?: boolean;
  renamed_file?: boolean;
}

/** discussions 接口的 note；system note（状态流转）不是协作评论，过滤掉。 */
interface GlabDiscussionNoteJson {
  id: number;
  body: string;
  author: { username: string } | null;
  created_at: string;
  system?: boolean;
  resolvable?: boolean;
  resolved?: boolean;
  position?: {
    position_type: string;
    old_path?: string | null;
    new_path?: string | null;
    old_line?: number | null;
    new_line?: number | null;
    /** position 所在 diff 的 head；与 MR 当前 head 不一致 = force-push 后失效。 */
    head_sha?: string | null;
    line_range?: unknown;
  } | null;
}

interface GlabDiscussionJson {
  id: string;
  notes: GlabDiscussionNoteJson[];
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

/** GraphQL diffStatsSummary 节点（按 iid 匹配回列表 summary）。 */
export interface GlabDiffStatsNode {
  iid: string;
  diffStatsSummary?: { additions?: number; deletions?: number; fileCount?: number } | null;
}

/**
 * 构造批量查 MR 行数统计的 GraphQL query。REST 列表接口不返回 additions/deletions
 * （实测 gitlab.com，changes_count 也只在单 MR 详情有），唯一一次拿全的途径是 GraphQL；
 * iids 全部为 GitLab 返回的正整数、projectPath 无引号/反斜杠时才拼入，否则放弃统计（降级）。
 */
export function buildDiffStatsQuery(iids: number[], projectPath: string): string | null {
  const safeIids = iids.filter((iid) => Number.isSafeInteger(iid) && iid > 0);
  if (safeIids.length === 0 || /["\\]/.test(projectPath)) {
    return null;
  }
  return `query { project(fullPath: "${projectPath}") { mergeRequests(iids: [${safeIids.map((iid) => `"${iid}"`).join(", ")}], first: 100) { nodes { iid diffStatsSummary { additions deletions fileCount } } } } }`;
}

/** 把 GraphQL 统计合并回列表 summary；缺失/失败的 iid 保持原值（0 占位）。 */
export function mergeDiffStats(
  summaries: PullRequestSummary[],
  nodes: GlabDiffStatsNode[],
): PullRequestSummary[] {
  const statsByIid = new Map(nodes.map((node) => [node.iid, node.diffStatsSummary]));
  return summaries.map((summary) => {
    const stats = statsByIid.get(String(summary.ref.number));
    if (!stats) {
      return summary;
    }
    return {
      ...summary,
      additions: stats.additions ?? summary.additions,
      deletions: stats.deletions ?? summary.deletions,
      changedFiles: stats.fileCount ?? summary.changedFiles,
    };
  });
}

interface GlabGraphqlDiffStatsResponse {
  data?: {
    project?: { mergeRequests?: { nodes?: GlabDiffStatsNode[] } | null } | null;
  } | null;
}

/** 列表后追加行数统计；GraphQL 失败（实例禁用/旧版本）静默降级为原 summary，不阻塞列表。 */
async function appendDiffStats(
  binaryPath: string,
  summaries: PullRequestSummary[],
  projectPath: string,
  cwd: string,
  env?: Record<string, string>,
): Promise<PullRequestSummary[]> {
  const query = buildDiffStatsQuery(
    summaries.map((summary) => summary.ref.number),
    projectPath,
  );
  if (!query) {
    return summaries;
  }
  try {
    const result = await runCli(binaryPath, {
      cwd,
      args: ["api", "graphql", "-f", `query=${query}`],
      ...(env ? { env } : {}),
    });
    const payload = parseCliJson<GlabGraphqlDiffStatsResponse>(result, "glab api graphql");
    return mergeDiffStats(summaries, payload.data?.project?.mergeRequests?.nodes ?? []);
  } catch {
    return summaries;
  }
}

/**
 * GitLab diffs API 的 diff 字段只有 hunk（@@ 开头），缺 `diff --git` / `---` / `+++`
 * 文件头（实测 gitlab.com，路径在独立的 old_path/new_path）；@pierre/diffs PatchDiff
 * 要求恰好 1 个标准 file diff，缺头解析出 0 个 file diff，渲染时抛
 * "FileDiff: Provided patch must contain exactly 1 file diff"。
 * 这里用 old_path/new_path 补全标准头；hunk 原样保留，行级锚定行号不变。
 */
export function buildGitStylePatch(entry: GlabMrDiffJson): string | null {
  const body = entry.diff && entry.diff.length > 0 ? entry.diff : null;
  if (!body) return null;
  // 已带完整头的响应（部分 GitLab 版本）原样透传，避免双头被拆成 2 个 file diff。
  if (body.startsWith("diff --git")) return body;
  const oldLabel = entry.new_file ? "/dev/null" : `a/${entry.old_path}`;
  const newLabel = entry.deleted_file ? "/dev/null" : `b/${entry.new_path}`;
  return [
    `diff --git a/${entry.old_path} b/${entry.new_path}`,
    `--- ${oldLabel}`,
    `+++ ${newLabel}`,
    body,
  ].join("\n");
}

function diffToSnapshot(entry: GlabMrDiffJson): PullRequestFileSnapshot {
  const patch = buildGitStylePatch(entry);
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

/** position → CommentAnchor：新侧行 right，旧侧行 left；无行号 = 文件级（§10.2）。 */
function positionToAnchor(
  position: NonNullable<GlabDiscussionNoteJson["position"]>,
): CommentAnchor | undefined {
  if (position.position_type !== "text") {
    return undefined;
  }
  const path = position.new_path ?? position.old_path ?? undefined;
  if (!path) {
    return undefined;
  }
  if (position.new_line != null) {
    return { kind: "line", path, line: position.new_line, side: "right" };
  }
  if (position.old_line != null) {
    return { kind: "line", path, line: position.old_line, side: "left" };
  }
  return { kind: "file", path };
}

function mrWebUrl(ctx: PullRequestCliContext | undefined, ref: PullRequestRef): string {
  // 自建实例经 env 传入域名；gitlab.com 缺省可省。
  const hostname = ctx?.env?.GITLAB_HOST ?? "gitlab.com";
  return `https://${hostname}/${ref.owner}/${ref.repo}/-/merge_requests/${ref.number}`;
}

export function createGitlabCliProvider(binaryPath: string): PullRequestCliProvider {
  return {
    host: "gitlab",

    async checkAvailability(cwd, ctx) {
      // 按 identity 选对登录态（§16 自建实例登录态）：全局 auth status 会检查全部已配置
      // 实例，任一 host 未登录即 exit 1，多 host 并存时被无关实例拖累；--hostname 限定目标，
      // GITLAB_HOST 缺省即 gitlab.com。
      const hostname = ctx?.env?.GITLAB_HOST ?? "gitlab.com";
      const result = await runCli(binaryPath, {
        cwd,
        args: ["auth", "status", "--hostname", hostname],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      if (result.timedOut) {
        return { available: false, reason: "glab auth status timed out." };
      }
      if (result.exitCode !== 0) {
        return {
          available: false,
          reason:
            result.stderr.trim() ||
            "glab is not logged in. Run `glab auth login --hostname <host>` first.",
        };
      }
      return { available: true };
    },

    async listPullRequests(cwd, owner, repo, state, ctx) {
      const project = encodeProjectPath(owner, repo);
      const result = await runCli(binaryPath, {
        cwd,
        args: [
          "api",
          `projects/${project}/merge_requests?state=${toGitLabState(state)}&per_page=50&order_by=updated_at`,
        ],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      const mrs = parseCliJson<GlabMrJson[]>(result, "glab api merge_requests");
      const summaries = mrs.map((mr) => toSummary(mr, owner, repo));
      return await appendDiffStats(binaryPath, summaries, `${owner}/${repo}`, cwd, ctx?.env);
    },

    async getCurrentPullRequest(cwd, owner, repo, branchName, ctx) {
      const project = encodeProjectPath(owner, repo);
      const result = await runCli(binaryPath, {
        cwd,
        args: [
          "api",
          `projects/${project}/merge_requests?source_branch=${encodeURIComponent(branchName)}&state=opened&per_page=1`,
        ],
        ...(ctx?.env ? { env: ctx.env } : {}),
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

    async fetchPullRequestSummary(cwd, ref, ctx) {
      const project = encodeProjectPath(ref.owner, ref.repo);
      const result = await runCli(binaryPath, {
        cwd,
        args: ["api", `projects/${project}/merge_requests/${ref.number}`],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      const mr = parseCliJson<GlabMrJson>(result, "glab api merge_request");
      return toSummary(mr, ref.owner, ref.repo);
    },

    async getPullRequestFiles(cwd, ref, ctx) {
      const project = encodeProjectPath(ref.owner, ref.repo);
      const endpoint = `projects/${project}/merge_requests/${ref.number}/diffs`;
      const snapshots: PullRequestFileSnapshot[] = [];
      const perPage = 100;
      for (let page = 1; page <= 30; page += 1) {
        const result = await runCli(binaryPath, {
          cwd,
          args: ["api", `${endpoint}?per_page=${perPage}&page=${page}`],
          ...(ctx?.env ? { env: ctx.env } : {}),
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

    async getPullRequestComments(cwd, ref, ctx) {
      const project = encodeProjectPath(ref.owner, ref.repo);
      const endpoint = `projects/${project}/merge_requests/${ref.number}/discussions`;
      const discussions: GlabDiscussionJson[] = [];
      const perPage = 100;
      for (let page = 1; page <= 30; page += 1) {
        const result = await runCli(binaryPath, {
          cwd,
          args: ["api", `${endpoint}?per_page=${perPage}&page=${page}`],
          ...(ctx?.env ? { env: ctx.env } : {}),
        });
        const pageDiscussions = parseCliJson<GlabDiscussionJson[]>(result, "glab api discussions");
        discussions.push(...pageDiscussions);
        if (pageDiscussions.length < perPage) {
          break;
        }
      }
      const comments: PullRequestComment[] = [];
      const baseUrl = mrWebUrl(ctx, ref);
      for (const discussion of discussions) {
        // system note 是状态流转记录（- assigned to @x），不是协作评论。
        const notes = discussion.notes.filter((note) => !note.system);
        if (notes.length === 0) {
          continue;
        }
        // 线程 resolve 态按可解决 note 聚合：全部 resolved 才算已解决（§10.5 平台解决态）。
        const resolvable = notes.filter((note) => note.resolvable);
        const threadResolved =
          resolvable.length > 0 ? resolvable.every((note) => note.resolved) : undefined;
        const rootId = String(notes[0]!.id);
        notes.forEach((note, index) => {
          const anchor = note.position ? positionToAnchor(note.position) : undefined;
          comments.push({
            commentId: String(note.id),
            author: note.author?.username ?? "",
            body: note.body,
            createdAt: Date.parse(note.created_at) || 0,
            ...(anchor ? { anchor } : {}),
            // 线程内第二条起是回复；父 id 挂线程首条 note（§10.2）。
            ...(index > 0 ? { inReplyTo: rootId } : {}),
            discussionId: discussion.id,
            url: `${baseUrl}#note_${note.id}`,
            // position 的 head 与 MR 当前 head 不一致 = force-push 后行级失效。
            ...(note.position?.head_sha && note.position.head_sha !== ref.headSha
              ? { outdated: true }
              : {}),
            ...(threadResolved !== undefined ? { resolved: threadResolved } : {}),
          });
        });
      }
      return comments;
    },

    async resolveDiscussion(cwd, ref, discussionId, resolved, ctx) {
      const project = encodeProjectPath(ref.owner, ref.repo);
      const result = await runCli(binaryPath, {
        cwd,
        args: [
          "api",
          `projects/${project}/merge_requests/${ref.number}/discussions/${encodeURIComponent(discussionId)}?resolved=${resolved ? "true" : "false"}`,
          "-X",
          "PUT",
        ],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      if (result.exitCode !== 0 || result.timedOut) {
        throw new Error(
          `glab api resolve discussion failed (exit=${result.exitCode}): ${result.stderr.slice(0, 400) || "no stderr"}`,
        );
      }
    },

    async publishComment(cwd, params, ctx) {
      const { ref, body } = params;
      const project = encodeProjectPath(ref.owner, ref.repo);
      const base = `projects/${project}/merge_requests/${ref.number}`;

      // 行级 / 文件级评论先取 diff_refs：position 载荷必须带三把 SHA（§9.2）。
      const needDiffRefs = params.anchor !== undefined && params.inReplyTo === undefined;
      let diffRefs: GlabMrJson["diff_refs"] | null = null;
      if (needDiffRefs) {
        const summaryResult = await runCli(binaryPath, {
          cwd,
          args: ["api", base],
          ...(ctx?.env ? { env: ctx.env } : {}),
        });
        diffRefs =
          parseCliJson<GlabMrJson>(summaryResult, "glab api merge_request").diff_refs ?? null;
        if (!diffRefs) {
          throw new Error("GitLab MR has no diff_refs; cannot anchor a line comment.");
        }
      }

      // 实测（git.n.xiaomi.com + glab 1.130）：glab api 走 JSON body，括号字段名
      // （position[base_sha]）会被拒绝；position 必须作为整体 JSON 经 -F 传（§9.2）。
      const fields: Array<[string, string]> = [["body", body]];
      const jsonFields: Array<[string, string]> = [];
      if (params.anchor && params.inReplyTo === undefined) {
        const anchor = params.anchor;
        const path = anchor.path;
        const position: Record<string, unknown> = {
          base_sha: diffRefs!.base_sha,
          start_sha: diffRefs!.start_sha,
          head_sha: ref.headSha,
          position_type: "text",
          old_path: path,
          new_path: path,
        };
        if (anchor.kind === "line") {
          if (anchor.side === "right") {
            position.new_line = anchor.line;
          } else {
            position.old_line = anchor.line;
          }
        } else if (anchor.kind === "range") {
          // GitLab 的区间 line_range 端点要求 line_code（diff SHA 行代码），实测传
          // {line,type} 形状 400 拒绝（"must be a valid line code"）；区间锚退化为
          // 起始行单行锚，评论正文自带完整位置说明（§9.2）。
          position.new_line = anchor.startLine;
        }
        jsonFields.push(["position", JSON.stringify(position)]);
      }

      // 顶层走 discussions / notes 端点；回复挂到既有线程（§10.2 inReplyTo = discussionId）。
      const endpoint =
        params.inReplyTo !== undefined
          ? `${base}/discussions/${encodeURIComponent(params.inReplyTo)}/notes`
          : params.anchor
            ? `${base}/discussions`
            : `${base}/notes`;
      const args = ["api", endpoint, "-X", "POST"];
      for (const [name, value] of fields) {
        // body 等简单字段走 -f；position 等 JSON 载荷走 -F（glab 解析后进 JSON body）。
        args.push("-f", `${name}=${value}`);
      }
      for (const [name, value] of jsonFields) {
        args.push("-F", `${name}=${value}`);
      }
      const result = await runCli(binaryPath, {
        cwd,
        args,
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      if (result.exitCode !== 0 || result.timedOut) {
        throw new Error(
          `glab api publish comment failed (exit=${result.exitCode}): ${result.stderr.slice(0, 400) || "no stderr"}`,
        );
      }
      const json = parseCliJson<{
        id?: number | string;
        note_id?: number;
        notes?: Array<{ id: number }> | null;
      }>(result, "glab api publish comment");
      // notes 端点返回 note 对象（id=note）；discussions 端点返回 discussion
      // （顶层 id 是 discussion id，评论 id 取首条 note），实测确认。
      const commentId = String(json.note_id ?? json.notes?.[0]?.id ?? json.id ?? "");
      const baseUrl = mrWebUrl(ctx, ref);
      return {
        commentId,
        url: commentId ? `${baseUrl}#note_${commentId}` : baseUrl,
      };
    },

    async createPullRequest(cwd, owner, repo, params, ctx) {
      const project = encodeProjectPath(owner, repo);
      const args = [
        "api",
        "-X",
        "POST",
        `projects/${project}/merge_requests`,
        "-f",
        `source_branch=${params.headBranch}`,
        "-f",
        `target_branch=${params.baseBranch}`,
        "-f",
        `title=${params.title}`,
      ];
      if (params.description) {
        args.push("-f", `description=${params.description}`);
      }
      if (params.draft) {
        args.push("-f", "draft=true");
      }
      const result = await runCli(binaryPath, {
        cwd,
        args,
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      const created = parseCliJson<{ iid: number }>(result, "glab api merge_request create");
      // 创建响应可能缺 changes_count 等字段，回读一次拿完整摘要（与 fetchPullRequestSummary 同源）。
      const summary = await runCli(binaryPath, {
        cwd,
        args: ["api", `projects/${project}/merge_requests/${created.iid}`],
        ...(ctx?.env ? { env: ctx.env } : {}),
      });
      return toSummary(parseCliJson<GlabMrJson>(summary, "glab api merge_request"), owner, repo);
    },
  };
}
