import type {
  PullRequestComment,
  PullRequestCommentResult,
  PullRequestCommentsRequest,
  PullRequestFileSnapshot,
  PullRequestFilesRequest,
  PullRequestHost,
  PullRequestProviderStateRequest,
  PullRequestPublishCommentRequest,
  PullRequestRepoIdentity,
  PullRequestResolveDiscussionRequest,
  PullRequestResolveUrlRequest,
  PullRequestResolveUrlResult,
} from "@zcode/shared";
import { parseReviewUrl, pullRequestRepoKey } from "@zcode/shared";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createGitCommandProvider,
  type GitCommandProvider,
} from "../git/providers/gitCommandProvider.js";
import { createGithubCliProvider } from "./githubCliProvider.js";
import { createGitlabCliProvider } from "./gitlabCliProvider.js";
import type { PullRequestCliContext } from "./pullRequestCliProvider.js";
import type { IPullRequestService } from "./pullRequest.js";
import type { PullRequestCliProvider } from "./pullRequestCliProvider.js";
import { getDataBaseDir } from "../paths.js";

export interface PullRequestServiceOptions {
  gitCommandProvider?: GitCommandProvider;
}

interface RemoteInfo {
  host: PullRequestHost;
  /** 推送远程 URL 的实际域名：自建实例注入 GITLAB_HOST / GH_HOST 用（§6 host env）。 */
  hostname: string;
  owner: string;
  repo: string;
}

const PROVIDER_AVAILABILITY_TTL_MS = 60_000;

/**
 * §7.4 克隆编排的命令超时：clone/fetch 是长耗时网络操作，15s 默认超时必然误杀；
 * 放宽到 10 分钟，超时按失败处理并清理半成品。
 */
const CLONE_COMMAND_TIMEOUT_MS = 600_000;

/** git 报错取尾部非空行（stderr 末尾才是原因，前面多为进度行）。 */
function gitErrorTail(output: string): string {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-3)
    .join("；");
}

/**
 * S3 PR CLI 的目标目录（§6）：稳定空目录，非 git、非项目，无 repo 参数的 PR 服务调用
 * 以它为 gh/glab 的 cwd。2026-11-30 起外部评审会话 cwd 改为克隆产物目录
 * （clonePullRequestWorkspace 落点），不再用本目录——本目录仅服务 CLI 进程定位。
 */
export function externalReviewWorkspaceCwd(): string {
  const dir = join(getDataBaseDir(), "reviews", "external");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 从 git remote URL 推断 PR 平台与 owner/repo（§6.1 host 由推送远程推断）。 */
export function parseOriginInfo(
  originUrl: string,
): { host: PullRequestHost; hostname: string; owner: string; repo: string } | null {
  // 归一 SCP 形态（git@github.com:owner/repo.git）与 URL 形态。
  const normalized = originUrl
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "")
    .replace(/^[^/]*@/, "")
    .replace(/:/, "/")
    .replace(/\.git$/, "");
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.length < 3) {
    return null;
  }
  const host = segments[0]!.toLowerCase();
  // 宽松匹配覆盖自托管实例（gitlab.example.com / ghe.example.com）。
  // Bugfix（设计 §6「不限定托管域名……如 git.n.xiaomi.com 都识别」）：域名不含
  // github/gitlab 字样的自建 GitLab 此前被误判为纯本地仓库，本地 S2 列 MR 永远
  // 为空、§7.4 身份匹配也失效。与注册表入表同一约定（useReviewCenter.addRepoByUrl：
  // unknown → gitlab）；非 GitLab 的少数派远程会在 glab 调用时如实报错，不静默。
  const pullRequestHost: PullRequestHost = host.includes("github") ? "github" : "gitlab";
  // GitLab 仓库可位于多级群组下（如 group/subgroup/project），
  // owner 必须是最后一段之前的完整群组路径，与 parseReviewUrl / parseRemoteReviewRepoKey 同口径。
  return {
    host: pullRequestHost,
    hostname: host,
    owner: segments.slice(1, -1).join("/"),
    repo: segments[segments.length - 1]!,
  };
}

/**
 * §7.4 本地克隆匹配的键归一：parseOriginInfo 结果 → 仓库身份。
 * hostname 规则与注册表入表同源（useReviewCenter.addRepoByUrl）：默认托管域名省略，
 * 否则 pullRequestRepoKey 两侧键不一致，本地克隆与注册表永远匹配不上。
 */
export function normalizePullRequestRepoIdentity(parsed: {
  host: PullRequestHost;
  hostname: string;
  owner: string;
  repo: string;
}): PullRequestRepoIdentity {
  const isDefaultHost =
    (parsed.host === "gitlab" && parsed.hostname === "gitlab.com") ||
    (parsed.host === "github" && parsed.hostname === "github.com");
  return {
    host: parsed.host,
    ...(isDefaultHost ? {} : { hostname: parsed.hostname }),
    owner: parsed.owner,
    repo: parsed.repo,
  };
}

/**
 * 推送远程优先级与 gitCliRepo.resolvePushRemote 一致（§7.2）：
 * 分支上游远程 → remote.pushDefault → origin → 唯一远程。
 * 多远程且无以上配置时返回 null——无法判断时不猜。
 */
export function pickPreferredRemoteName(params: {
  branchRemote: string | null;
  pushDefault: string | null;
  remotes: string[];
}): string | null {
  // "." 表示分支跟踪的是本地远程，不指向托管仓库，交给下一级。
  if (params.branchRemote && params.branchRemote !== ".") {
    return params.branchRemote;
  }
  if (params.pushDefault) {
    return params.pushDefault;
  }
  if (params.remotes.includes("origin")) {
    return "origin";
  }
  return params.remotes.length === 1 ? params.remotes[0]! : null;
}

export function createPullRequestService(options?: PullRequestServiceOptions): IPullRequestService {
  const commandProvider = options?.gitCommandProvider ?? createGitCommandProvider();

  const providers = new Map<PullRequestHost, PullRequestCliProvider>();
  function getProvider(host: PullRequestHost): PullRequestCliProvider {
    const cached = providers.get(host);
    if (cached) {
      return cached;
    }
    // 二进制解析失败时延迟到 checkAvailability 里体现，不让构造抛错。
    const provider: PullRequestCliProvider =
      host === "github" ? createGithubCliProvider("gh") : createGitlabCliProvider("glab");
    providers.set(host, provider);
    return provider;
  }

  /** 读可选 git config：未设置（exit 1）或读取失败都按未设置处理，交给回退链下一级。 */
  async function readOptionalGitConfig(workspacePath: string, key: string): Promise<string | null> {
    const result = await commandProvider.run({
      cwd: workspacePath,
      args: ["config", "--get", key],
    });
    if (result.exitCode !== 0 || result.timedOut) {
      return null;
    }
    const value = result.stdout.trim();
    return value.length > 0 ? value : null;
  }

  async function listRemoteNames(workspacePath: string): Promise<string[]> {
    const result = await commandProvider.run({
      cwd: workspacePath,
      args: ["remote"],
    });
    if (result.exitCode !== 0 || result.timedOut) {
      return [];
    }
    return result.stdout
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
  }

  async function readRemoteUrl(workspacePath: string, remoteName: string): Promise<string | null> {
    const result = await commandProvider.run({
      cwd: workspacePath,
      args: ["remote", "get-url", remoteName],
    });
    if (result.exitCode !== 0 || result.timedOut) {
      return null;
    }
    const url = result.stdout.trim();
    return url.length > 0 ? url : null;
  }

  // 本地仓库的 PR 平台按推送远程推断（§7.2）：fork 工作流只有 fork / upstream 远程，
  // 写死 origin 会把这类仓库误判成纯本地仓库，MR 列表永远为空。
  async function resolveRemoteInfo(workspacePath: string): Promise<RemoteInfo | null> {
    const branchName = await resolveBranchName(workspacePath);
    const branchRemote = branchName
      ? await readOptionalGitConfig(workspacePath, `branch.${branchName}.remote`)
      : null;
    const pushDefault = await readOptionalGitConfig(workspacePath, "remote.pushDefault");
    const remotes = await listRemoteNames(workspacePath);
    const remoteName = pickPreferredRemoteName({ branchRemote, pushDefault, remotes });
    if (!remoteName) {
      return null;
    }
    const remoteUrl = await readRemoteUrl(workspacePath, remoteName);
    return remoteUrl ? parseOriginInfo(remoteUrl) : null;
  }

  async function resolveBranchName(workspacePath: string): Promise<string | null> {
    const result = await commandProvider.run({
      cwd: workspacePath,
      args: ["rev-parse", "--abbrev-ref", "HEAD"],
    });
    if (result.exitCode !== 0 || result.timedOut) {
      return null;
    }
    const branch = result.stdout.trim();
    // detached HEAD 无分支关联语义。
    return branch.length > 0 && branch !== "HEAD" ? branch : null;
  }

  /**
   * host env ctx（§6 自建实例 / §16 登录态）：hostname 缺省或默认实例不注入，
   * 与 provider 的 --hostname 探测同源；多 host 并存时按 identity 选对登录态。
   */
  function hostEnvCtx(host: PullRequestHost, hostname?: string): PullRequestCliContext {
    const isDefaultHost =
      !hostname ||
      (host === "gitlab" && hostname === "gitlab.com") ||
      (host === "github" && hostname === "github.com");
    if (isDefaultHost) {
      return {};
    }
    return { env: { [host === "gitlab" ? "GITLAB_HOST" : "GH_HOST"]: hostname } };
  }

  /**
   * CLI 执行目标解析（§7.2）：带 repo（远程仓库身份）时用外部空目录作 cwd（免 clone，
   * 子进程 spawn 要求 cwd 存在）+ host env 指向自建实例；否则按本地工作区 cwd。
   */
  function resolveCliTarget(params: { workspacePath?: string; repo?: PullRequestRepoIdentity }): {
    cwd: string;
    ctx: PullRequestCliContext;
  } {
    if (params.repo) {
      // 外部评审 cwd：稳定空目录，非 git、非项目（§6）；必须先存在否则 spawn 失败。
      const externalDir = externalReviewWorkspaceCwd();
      return { cwd: externalDir, ctx: hostEnvCtx(params.repo.host, params.repo.hostname) };
    }
    // 无 repo 必须有本地工作区；两者皆缺是调用方错误，fail-fast 不猜。
    if (!params.workspacePath || params.workspacePath.trim().length === 0) {
      throw new Error("PR request requires a local workspacePath or a remote repo identity.");
    }
    return { cwd: resolve(params.workspacePath), ctx: {} };
  }

  // 可用性探测有子进程成本，按 workspace 短 TTL 缓存（§7 缓存按 workspaceKey 隔离）。
  const availabilityCache = new Map<
    string,
    { expiresAt: number; value: { available: boolean; reason?: string } }
  >();

  // PR files 快照按 head SHA 失效（§7）：head 变了必须重拉，行级校验依据不能沿用旧快照。
  const filesCache = new Map<string, { headSha: string; files: PullRequestFileSnapshot[] }>();

  async function getProviderState(params: PullRequestProviderStateRequest) {
    const { workspacePath } = params;
    const remote = await resolveRemoteInfo(workspacePath);
    if (!remote) {
      return {
        host: null,
        available: false,
        reason: "No GitHub / GitLab remote is configured for this workspace.",
      };
    }
    const provider = getProvider(remote.host);
    // 缓存键带 hostname：可用性按实例探测（§16），同一 workspace 换远程后不能沿用旧结论。
    const cacheKey = `${workspacePath}:${remote.host}:${remote.hostname}`;
    const cached = availabilityCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { host: remote.host, ...cached.value };
    }
    const value = await provider.checkAvailability(
      resolve(workspacePath),
      hostEnvCtx(remote.host, remote.hostname),
    );
    availabilityCache.set(cacheKey, {
      expiresAt: Date.now() + PROVIDER_AVAILABILITY_TTL_MS,
      value,
    });
    return { host: remote.host, ...value };
  }

  return {
    getProviderState,

    // §7.4 本地克隆匹配：解析推送远程身份；hostname 归一与注册表入表同规则
    // （normalizePullRequestRepoIdentity 单源），纯文本解析不探测登录态。
    async resolveRepoIdentity(params) {
      const remote = await resolveRemoteInfo(params.workspacePath);
      return remote ? normalizePullRequestRepoIdentity(remote) : null;
    },

    // §7.4 克隆编排（§6 隔离约束）：仓库+MR 一个目录，多 MR 并行评审/修复互不影响；
    // hostname 进目录名避免跨实例同 owner/repo 碰撞。凭据走本机 git 凭据链，
    // 失败如实抛错；失败时清理半成品目录，避免残留无 .git 目录干扰下次复用判定。
    async clonePullRequestWorkspace(params) {
      const { identity, ref } = params;
      const dirName = [
        identity.host,
        ...(identity.hostname ? [identity.hostname] : []),
        identity.owner,
        identity.repo,
        String(ref.number),
      ].join("-");
      const workspacePath = join(getDataBaseDir(), "reviews", dirName);
      const cloneUrl = `https://${
        identity.hostname ?? (identity.host === "gitlab" ? "gitlab.com" : "github.com")
      }/${identity.owner}/${identity.repo}.git`;
      const mrFetchRef =
        identity.host === "gitlab" ? `merge-requests/${ref.number}/head` : `pull/${ref.number}/head`;
      const cloned = !existsSync(join(workspacePath, ".git"));
      if (cloned) {
        const clone = await commandProvider.run({
          cwd: getDataBaseDir(),
          args: ["clone", "--filter=blob:none", cloneUrl, workspacePath],
          timeoutMs: CLONE_COMMAND_TIMEOUT_MS,
        });
        if (clone.exitCode !== 0 || clone.timedOut) {
          rmSync(workspacePath, { recursive: true, force: true });
          throw new Error(
            `克隆仓库失败（${cloneUrl}）：${gitErrorTail(clone.stderr || clone.stdout) || "git clone 未正常完成"}`,
          );
        }
      }
      const fetch = await commandProvider.run({
        cwd: workspacePath,
        args: ["fetch", "origin", mrFetchRef],
        timeoutMs: CLONE_COMMAND_TIMEOUT_MS,
      });
      if (fetch.exitCode !== 0 || fetch.timedOut) {
        throw new Error(
          `拉取 MR #${ref.number} head 失败：${gitErrorTail(fetch.stderr || fetch.stdout) || "git fetch 未正常完成"}`,
        );
      }
      // 检出到本地分支 mr-<n>（跟踪 FETCH_HEAD）：修复会话需要稳定分支而不是游离 head。
      const checkout = await commandProvider.run({
        cwd: workspacePath,
        args: ["checkout", "-B", `mr-${ref.number}`, "FETCH_HEAD"],
      });
      if (checkout.exitCode !== 0 || checkout.timedOut) {
        throw new Error(
          `检出 MR #${ref.number} 失败：${gitErrorTail(checkout.stderr || checkout.stdout) || "git checkout 未正常完成"}`,
        );
      }
      const head = await commandProvider.run({
        cwd: workspacePath,
        args: ["rev-parse", "HEAD"],
      });
      if (head.exitCode !== 0 || head.timedOut || head.stdout.trim().length === 0) {
        throw new Error("检出后无法读取 head commit（git rev-parse 失败）");
      }
      return { workspacePath, headSha: head.stdout.trim(), cloned };
    },

    async listPullRequests(params) {
      // 远程仓库身份直连（S4）；否则按 cwd 的推送远程推断（S1/S2 不变，§7.2）。
      if (params.repo) {
        const { cwd, ctx } = resolveCliTarget({ repo: params.repo });
        const provider = getProvider(params.repo.host);
        const availability = await provider.checkAvailability(cwd, ctx);
        if (!availability.available) {
          throw new Error(availability.reason ?? "PR CLI is not available.");
        }
        return await provider.listPullRequests(
          cwd,
          params.repo.owner,
          params.repo.repo,
          params.state,
          ctx,
        );
      }
      if (!params.workspacePath) {
        return [];
      }
      const remote = await resolveRemoteInfo(params.workspacePath);
      if (!remote) {
        return [];
      }
      const cwd = resolve(params.workspacePath);
      const provider = getProvider(remote.host);
      // 本地工作区指向自建实例时，探测与列表同样注入 host env，不查错实例（§6/§16）。
      const ctx = hostEnvCtx(remote.host, remote.hostname);
      const availability = await provider.checkAvailability(cwd, ctx);
      if (!availability.available) {
        return [];
      }
      return await provider.listPullRequests(cwd, remote.owner, remote.repo, params.state, ctx);
    },

    async getCurrentPullRequest(params) {
      const remote = await resolveRemoteInfo(params.workspacePath);
      if (!remote) {
        return null;
      }
      const branchName = await resolveBranchName(params.workspacePath);
      if (!branchName) {
        return null;
      }
      const cwd = resolve(params.workspacePath);
      const provider = getProvider(remote.host);
      // 同 listPullRequests：自建实例下当前分支 PR 查询也走 host env，不查错实例。
      const ctx = hostEnvCtx(remote.host, remote.hostname);
      const availability = await provider.checkAvailability(cwd, ctx);
      if (!availability.available) {
        return null;
      }
      return await provider.getCurrentPullRequest(cwd, remote.owner, remote.repo, branchName, ctx);
    },

    async createPullRequest(params) {
      const remote = await resolveRemoteInfo(params.workspacePath);
      if (!remote) {
        throw new Error("No GitHub / GitLab remote is configured for this workspace.");
      }
      const cwd = resolve(params.workspacePath);
      const provider = getProvider(remote.host);
      // 与 listPullRequests 同口径：自建实例注入 host env，不查错实例（§6/§16）。
      const ctx = hostEnvCtx(remote.host, remote.hostname);
      const availability = await provider.checkAvailability(cwd, ctx);
      if (!availability.available) {
        throw new Error(availability.reason ?? "PR CLI is not available.");
      }
      // 写操作不做重复创建：当前分支已有 MR 时如实报错，调用方改走「查看 MR」。
      const existing = await provider.getCurrentPullRequest(
        cwd,
        remote.owner,
        remote.repo,
        params.headBranch,
        ctx,
      );
      if (existing) {
        throw new Error(`当前分支已有关联的 MR #${existing.ref.number}，不重复创建。`);
      }
      return await provider.createPullRequest(
        cwd,
        remote.owner,
        remote.repo,
        {
          headBranch: params.headBranch,
          baseBranch: params.baseBranch,
          title: params.title,
          ...(params.description ? { description: params.description } : {}),
          ...(params.draft ? { draft: params.draft } : {}),
        },
        ctx,
      );
    },

    async getPullRequestFiles(params: PullRequestFilesRequest) {
      const { ref } = params;
      const { cwd, ctx } = resolveCliTarget(params);
      // 缓存键带 repo 身份：同一 MR 经本地 / 远程两条路径的 cwd 不同，不能互串（§7 缓存隔离）。
      const cacheKey = `${params.repo ? pullRequestRepoKey(params.repo) : params.workspacePath}:${ref.owner}/${ref.repo}#${ref.number}`;
      const cached = filesCache.get(cacheKey);
      if (cached && cached.headSha === ref.headSha) {
        return cached.files;
      }
      const provider = getProvider(ref.host);
      const files = await provider.getPullRequestFiles(cwd, ref, ctx);
      filesCache.set(cacheKey, { headSha: ref.headSha, files });
      return files;
    },

    async publishComment(
      params: PullRequestPublishCommentRequest,
    ): Promise<PullRequestCommentResult> {
      const { cwd, ctx } = resolveCliTarget(params);
      const provider = getProvider(params.ref.host);
      return await provider.publishComment(cwd, params, ctx);
    },

    async getPullRequestComments(
      params: PullRequestCommentsRequest,
    ): Promise<PullRequestComment[]> {
      const { cwd, ctx } = resolveCliTarget(params);
      const provider = getProvider(params.ref.host);
      return await provider.getPullRequestComments(cwd, params.ref, ctx);
    },

    async resolveDiscussion(params: PullRequestResolveDiscussionRequest): Promise<void> {
      const { cwd, ctx } = resolveCliTarget(params);
      const provider = getProvider(params.ref.host);
      await provider.resolveDiscussion(cwd, params.ref, params.discussionId, params.resolved, ctx);
    },

    async resolvePullRequestUrl(
      params: PullRequestResolveUrlRequest,
    ): Promise<PullRequestResolveUrlResult> {
      // Host 侧解析复用 shared 纯函数（§11.2），与 UI 弹层同一套识别逻辑。
      const target = parseReviewUrl(params.url);
      if (target.kind !== "pull-request") {
        throw new Error(
          target.kind === "invalid"
            ? "链接无法识别为 MR / PR"
            : "仓库链接请先添加到仓库列表，再选择其中的 MR 评审",
        );
      }
      // 自建实例域名注入 host env（github.com / gitlab.com 缺省实例无需注入）。
      const isDefaultHost =
        (target.platform === "gitlab" && target.host === "gitlab.com") ||
        (target.platform === "github" && target.host === "github.com");
      const ctx: PullRequestCliContext = isDefaultHost
        ? {}
        : { env: { [target.platform === "gitlab" ? "GITLAB_HOST" : "GH_HOST"]: target.host } };
      const provider = getProvider(target.platform === "gitlab" ? "gitlab" : "github");
      const repoIdentity: PullRequestRepoIdentity = {
        host: provider.host,
        ...(isDefaultHost ? {} : { hostname: target.host }),
        owner: target.owner,
        repo: target.repo,
      };
      const { cwd } = resolveCliTarget({ repo: repoIdentity });
      const availability = await provider.checkAvailability(cwd, ctx);
      if (!availability.available) {
        throw new Error(availability.reason ?? "PR CLI is not available.");
      }
      const summary = await provider.fetchPullRequestSummary(
        cwd,
        {
          host: provider.host,
          owner: target.owner,
          repo: target.repo,
          number: target.number,
          headSha: "",
          baseBranch: "",
          headBranch: "",
        },
        ctx,
      );
      const files = await provider.getPullRequestFiles(cwd, summary.ref, ctx);
      // 只回变更事实（文件清单，§6）：不拼 patch 全文——外部评审的 diff 由 agent
      // 自克隆后取（2026-11-30 起输入不内联 diff），patch 不再进评审输入。
      return { ref: summary.ref, summary, files: files.map((file) => file.path) };
    },
  };
}
