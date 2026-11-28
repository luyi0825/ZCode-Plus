import type {
  PullRequestCommentResult,
  PullRequestFileSnapshot,
  PullRequestFilesRequest,
  PullRequestHost,
  PullRequestProviderStateRequest,
  PullRequestPublishCommentRequest,
} from "@zcode/shared";
import { resolve } from "node:path";
import {
  createGitCommandProvider,
  type GitCommandProvider,
} from "../git/providers/gitCommandProvider.js";
import { createGithubCliProvider } from "./githubCliProvider.js";
import { createGitlabCliProvider } from "./gitlabCliProvider.js";
import type { IPullRequestService } from "./pullRequest.js";
import type { PullRequestCliProvider } from "./pullRequestCliProvider.js";

export interface PullRequestServiceOptions {
  gitCommandProvider?: GitCommandProvider;
}

interface OriginInfo {
  host: PullRequestHost;
  owner: string;
  repo: string;
}

const PROVIDER_AVAILABILITY_TTL_MS = 60_000;

/** 从 git remote URL 推断 PR 平台与 owner/repo（§6.1 host 由 origin 推断）。 */
export function parseOriginInfo(
  originUrl: string,
): { host: PullRequestHost; owner: string; repo: string } | null {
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
  const pullRequestHost: PullRequestHost | null = host.includes("github")
    ? "github"
    : host.includes("gitlab")
      ? "gitlab"
      : null;
  if (!pullRequestHost) {
    return null;
  }
  return { host: pullRequestHost, owner: segments[1]!, repo: segments[2]! };
}

export function createPullRequestService(
  options?: PullRequestServiceOptions,
): IPullRequestService {
  const commandProvider = options?.gitCommandProvider ?? createGitCommandProvider();

  const providers = new Map<PullRequestHost, PullRequestCliProvider>();
  function getProvider(host: PullRequestHost): PullRequestCliProvider {
    const cached = providers.get(host);
    if (cached) {
      return cached;
    }
    // 二进制解析失败时延迟到 checkAvailability 里体现，不让构造抛错。
    const provider: PullRequestCliProvider =
      host === "github"
        ? createGithubCliProvider("gh")
        : createGitlabCliProvider("glab");
    providers.set(host, provider);
    return provider;
  }

  async function resolveOriginInfo(workspacePath: string): Promise<OriginInfo | null> {
    const result = await commandProvider.run({
      cwd: workspacePath,
      args: ["remote", "get-url", "origin"],
    });
    if (result.exitCode !== 0 || result.timedOut) {
      return null;
    }
    const originUrl = result.stdout.trim();
    return originUrl.length > 0 ? parseOriginInfo(originUrl) : null;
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

  // 可用性探测有子进程成本，按 workspace 短 TTL 缓存（§7 缓存按 workspaceKey 隔离）。
  const availabilityCache = new Map<
    string,
    { expiresAt: number; value: { available: boolean; reason?: string } }
  >();

  // PR files 快照按 head SHA 失效（§7）：head 变了必须重拉，行级校验依据不能沿用旧快照。
  const filesCache = new Map<
    string,
    { headSha: string; files: PullRequestFileSnapshot[] }
  >();

  async function getProviderState(params: PullRequestProviderStateRequest) {
    const { workspacePath } = params;
    const origin = await resolveOriginInfo(workspacePath);
    if (!origin) {
      return {
        host: null,
        available: false,
        reason: "No GitHub / GitLab origin remote is configured for this workspace.",
      };
    }
    const provider = getProvider(origin.host);
    const cacheKey = `${workspacePath}:${origin.host}`;
    const cached = availabilityCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { host: origin.host, ...cached.value };
    }
    const value = await provider.checkAvailability(resolve(workspacePath));
    availabilityCache.set(cacheKey, {
      expiresAt: Date.now() + PROVIDER_AVAILABILITY_TTL_MS,
      value,
    });
    return { host: origin.host, ...value };
  }

  return {
    getProviderState,

    async listPullRequests(params) {
      const origin = await resolveOriginInfo(params.workspacePath);
      if (!origin) {
        return [];
      }
      const cwd = resolve(params.workspacePath);
      const provider = getProvider(origin.host);
      const availability = await provider.checkAvailability(cwd);
      if (!availability.available) {
        return [];
      }
      return await provider.listPullRequests(cwd, origin.owner, origin.repo, params.state);
    },

    async getCurrentPullRequest(params) {
      const origin = await resolveOriginInfo(params.workspacePath);
      if (!origin) {
        return null;
      }
      const branchName = await resolveBranchName(params.workspacePath);
      if (!branchName) {
        return null;
      }
      const cwd = resolve(params.workspacePath);
      const provider = getProvider(origin.host);
      const availability = await provider.checkAvailability(cwd);
      if (!availability.available) {
        return null;
      }
      return await provider.getCurrentPullRequest(cwd, origin.owner, origin.repo, branchName);
    },

    async getPullRequestFiles(params: PullRequestFilesRequest) {
      const { ref } = params;
      const cacheKey = `${params.workspacePath}:${ref.owner}/${ref.repo}#${ref.number}`;
      const cached = filesCache.get(cacheKey);
      if (cached && cached.headSha === ref.headSha) {
        return cached.files;
      }
      const provider = getProvider(ref.host);
      const files = await provider.getPullRequestFiles(resolve(params.workspacePath), ref);
      filesCache.set(cacheKey, { headSha: ref.headSha, files });
      return files;
    },

    async publishComment(params: PullRequestPublishCommentRequest): Promise<PullRequestCommentResult> {
      const provider = getProvider(params.ref.host);
      return await provider.publishComment(resolve(params.workspacePath), params);
    },
  };
}
