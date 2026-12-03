/**
 * 评审链接识别（docs/git/code-review-menu-design.md §9.1、§11.2）。
 * 纯解析：只负责把用户粘贴的 URL 归一成 PR / MR 或仓库，不发起任何请求。
 * 放 shared：UI 的「评审链接」弹层与 Host 的 resolvePullRequestUrl 共用同一实现，
 * 避免两套解析漂移（§11.2）。
 *
 * 不限定托管域名：自建 GitHub Enterprise / GitLab（如 git.n.xiaomi.com）同样要能识别，
 * 平台按路径与域名特征推断，供后续选择 gh / glab。
 */
export type ReviewPlatform = "github" | "gitlab" | "unknown";

export type ReviewLinkTarget =
  | {
      kind: "pull-request";
      platform: ReviewPlatform;
      /** 原始托管域名（含端口），展示与后续 API base 用。 */
      host: string;
      /** GitHub 固定 owner；GitLab 可能是 group/subgroup 拼接。 */
      owner: string;
      repo: string;
      number: number;
      url: string;
    }
  | {
      kind: "repository";
      platform: ReviewPlatform;
      host: string;
      owner: string;
      repo: string;
      url: string;
    }
  | { kind: "invalid"; reason: "empty" | "unsupported" };

function toUrl(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    return new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
}

function inferPlatform(host: string, path: string): ReviewPlatform {
  if (path.includes("/-/merge_requests/") || host.includes("gitlab")) return "gitlab";
  if (/\/pull\/\d+/.test(path) || host.includes("github")) return "github";
  return "unknown";
}

export function parseReviewUrl(input: string): ReviewLinkTarget {
  const url = toUrl(input);
  if (!url) return { kind: "invalid", reason: input.trim() ? "unsupported" : "empty" };

  const host = url.hostname.replace(/^www\./i, "").toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  const origin = `${url.protocol}//${url.host}`;

  // GitLab MR：group/subgroup/project/-/merge_requests/123（自建实例同样适用）。
  const dashIndex = parts.indexOf("-");
  if (dashIndex >= 2 && parts[dashIndex + 1] === "merge_requests") {
    const number = Number(parts[dashIndex + 2]);
    const repo = parts[dashIndex - 1]!;
    const owner = parts.slice(0, dashIndex - 1).join("/");
    if (Number.isInteger(number) && number > 0 && owner) {
      return {
        kind: "pull-request",
        platform: "gitlab",
        host,
        owner,
        repo,
        number,
        url: `${origin}/${owner}/${repo}/-/merge_requests/${number}`,
      };
    }
  }

  // GitHub PR：/owner/repo/pull/123（含 GitHub Enterprise）。
  if (parts.length >= 4 && parts[2] === "pull") {
    const number = Number(parts[3]);
    if (Number.isInteger(number) && number > 0) {
      const owner = parts[0]!;
      const repo = parts[1]!;
      return {
        kind: "pull-request",
        platform: inferPlatform(host, url.pathname),
        host,
        owner,
        repo,
        number,
        url: `${origin}/${owner}/${repo}/pull/${number}`,
      };
    }
  }

  // 仓库：任意托管、任意域名；最后一段是仓库名，前面是 owner/组路径。
  if (parts.length >= 1) {
    const repo = parts[parts.length - 1]!;
    const owner = parts.slice(0, -1).join("/");
    return {
      kind: "repository",
      platform: inferPlatform(host, url.pathname),
      host,
      owner,
      repo,
      url: `${origin}/${parts.join("/")}`,
    };
  }
  return { kind: "invalid", reason: "unsupported" };
}
