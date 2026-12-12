import { describe, expect, it } from "vitest";
import { pullRequestRepoKey } from "@zcode/shared";
import {
  normalizePullRequestRepoIdentity,
  parseOriginInfo,
  pickPreferredRemoteName,
} from "../src/pull-request/pullRequestService.js";

describe("pickPreferredRemoteName", () => {
  it("分支上游远程优先：fork 工作流不要求远程名为 origin", () => {
    expect(
      pickPreferredRemoteName({
        branchRemote: "fork",
        pushDefault: "upstream",
        remotes: ["fork", "upstream"],
      }),
    ).toBe("fork");
  });

  it("分支跟踪本地远程（.）时跳过，回落到 pushDefault", () => {
    expect(
      pickPreferredRemoteName({
        branchRemote: ".",
        pushDefault: "upstream",
        remotes: ["origin", "upstream"],
      }),
    ).toBe("upstream");
  });

  it("无分支远程配置时依次取 pushDefault、origin、唯一远程", () => {
    expect(
      pickPreferredRemoteName({
        branchRemote: null,
        pushDefault: "fork",
        remotes: ["origin", "fork"],
      }),
    ).toBe("fork");
    expect(
      pickPreferredRemoteName({
        branchRemote: null,
        pushDefault: null,
        remotes: ["origin", "fork"],
      }),
    ).toBe("origin");
    expect(
      pickPreferredRemoteName({ branchRemote: null, pushDefault: null, remotes: ["fork"] }),
    ).toBe("fork");
  });

  it("多远程且无配置时返回 null，不猜", () => {
    expect(
      pickPreferredRemoteName({
        branchRemote: null,
        pushDefault: null,
        remotes: ["fork", "upstream"],
      }),
    ).toBeNull();
    expect(
      pickPreferredRemoteName({ branchRemote: null, pushDefault: null, remotes: [] }),
    ).toBeNull();
  });
});

describe("normalizePullRequestRepoIdentity（§7.4 本地克隆匹配键归一）", () => {
  it("默认托管域名省略 hostname，与注册表入表同规则，键才能对上", () => {
    expect(normalizePullRequestRepoIdentity(parseOriginInfo("https://github.com/octo/hello.git")!)).toEqual({
      host: "github",
      owner: "octo",
      repo: "hello",
    });
    expect(normalizePullRequestRepoIdentity(parseOriginInfo("https://gitlab.com/g/h.git")!)).toEqual({
      host: "gitlab",
      owner: "g",
      repo: "h",
    });
  });

  it("自建实例保留 hostname，身份键与注册表 identity 完全一致（含 SCP 形态 origin）", () => {
    const identity = normalizePullRequestRepoIdentity(
      parseOriginInfo("git@git.n.xiaomi.com:hr/mi-hrod-api.git")!,
    );
    expect(identity).toEqual({
      host: "gitlab",
      hostname: "git.n.xiaomi.com",
      owner: "hr",
      repo: "mi-hrod-api",
    });
    expect(
      pullRequestRepoKey(identity),
    ).toBe(
      pullRequestRepoKey({
        host: "gitlab",
        hostname: "git.n.xiaomi.com",
        owner: "hr",
        repo: "mi-hrod-api",
      }),
    );
  });

  it("多级群组的自建 GitLab：owner 是完整群组路径，repo 是最后一段", () => {
    expect(
      normalizePullRequestRepoIdentity(
        parseOriginInfo("https://gitlab.example.com/group/subgroup/project.git")!,
      ),
    ).toEqual({
      host: "gitlab",
      hostname: "gitlab.example.com",
      owner: "group/subgroup",
      repo: "project",
    });
  });
});
