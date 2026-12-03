import { describe, expect, it } from "vitest";
import {
  parseRemoteReviewRepoKey,
  pullRequestRefKey,
  pullRequestRepoKey,
} from "@zcode/shared";

describe("remote review repo key", () => {
  it("自建实例键含 host 与 hostname，往返解析不丢字段", () => {
    const identity = {
      host: "gitlab",
      hostname: "git.n.xiaomi.com",
      owner: "mit/hr/hr-basic",
      repo: "hrod-ng",
    } as const;
    const key = pullRequestRepoKey(identity);
    expect(key).toBe("remote:gitlab:git.n.xiaomi.com:mit/hr/hr-basic/hrod-ng");
    expect(parseRemoteReviewRepoKey(key)).toEqual(identity);
  });

  it("默认托管实例 hostname 可省；owner 含斜杠时以最后一段为仓库名", () => {
    expect(parseRemoteReviewRepoKey("remote:github::acme/payments-api")).toEqual({
      host: "github",
      owner: "acme",
      repo: "payments-api",
    });
  });

  it("非 remote 键与残缺键返回 null，不猜", () => {
    expect(parseRemoteReviewRepoKey("repo:D:\\workspace\\ZCode")).toBeNull();
    expect(parseRemoteReviewRepoKey("remote:gitlab:owner/repo")).toBeNull();
    expect(parseRemoteReviewRepoKey("remote:unknownhost::a/b")).toBeNull();
  });

  it("refKey 按实例域名区分同名仓库", () => {
    const ref = {
      host: "gitlab",
      owner: "acme",
      repo: "api",
      number: 7,
      headSha: "abc",
      baseBranch: "main",
      headBranch: "feat",
    } as const;
    expect(pullRequestRefKey(ref)).toBe("gitlab::acme/api#7");
    expect(pullRequestRefKey(ref, "git.n.xiaomi.com")).toBe("gitlab:git.n.xiaomi.com:acme/api#7");
  });
});
