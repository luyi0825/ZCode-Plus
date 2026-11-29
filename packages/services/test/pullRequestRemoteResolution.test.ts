import { describe, expect, it } from "vitest";
import { pickPreferredRemoteName } from "../src/pull-request/pullRequestService.js";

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
