import { buildServerRemoteWorkspaceIdentity } from "@zcode/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveServerWorkspaces } from "../src/http.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("server-info declared workspace identity", () => {
  it("publishes the stable server identity for the default workspace", () => {
    vi.stubEnv("ZCODE_SERVER_ID", "server-a");
    vi.stubEnv("ZCODE_SERVER_WORKSPACE", "/repo/project");
    expect(resolveServerWorkspaces({})).toEqual([
      {
        path: "/repo/project",
        label: "project",
        workspaceIdentity: buildServerRemoteWorkspaceIdentity({
          serverId: "server-a",
          workspacePath: "/repo/project",
        }),
      },
    ]);
  });

  it("fills missing identities and preserves declared ones", () => {
    vi.stubEnv("ZCODE_SERVER_ID", "server-a");
    const declared = buildServerRemoteWorkspaceIdentity({
      serverId: "server-a",
      workspacePath: "/kept",
    });
    expect(
      resolveServerWorkspaces({
        workspaces: [{ path: "/filled" }, { path: "/kept", workspaceIdentity: declared }],
      }),
    ).toEqual([
      {
        path: "/filled",
        workspaceIdentity: buildServerRemoteWorkspaceIdentity({
          serverId: "server-a",
          workspacePath: "/filled",
        }),
      },
      { path: "/kept", workspaceIdentity: declared },
    ]);
  });
});
