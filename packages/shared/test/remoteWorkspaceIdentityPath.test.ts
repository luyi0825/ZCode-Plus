import { describe, expect, it } from "vitest";
import {
  buildServerRemoteWorkspaceIdentity,
  parseRemoteWorkspaceIdentity,
  restoreWorkspacePathFromIdentity,
} from "../src/remote-workspace-identity.js";

describe("restoreWorkspacePathFromIdentity（identity posix 路径 → 本机执行路径）", () => {
  it("win32 上还原盘符路径为反斜杠形态（与 path.resolve 输出一致）", () => {
    expect(restoreWorkspacePathFromIdentity("/D:/workspace/ZCode", "win32")).toBe(
      "D:\\workspace\\ZCode",
    );
    expect(restoreWorkspacePathFromIdentity("/c:/Users/dev/project", "win32")).toBe(
      "c:\\Users\\dev\\project",
    );
  });

  it("posix 平台原样返回（CLI 跑在远端 posix 机器）", () => {
    expect(restoreWorkspacePathFromIdentity("/D:/workspace/ZCode", "linux")).toBe(
      "/D:/workspace/ZCode",
    );
    expect(restoreWorkspacePathFromIdentity("/home/dev/project", "darwin")).toBe(
      "/home/dev/project",
    );
  });

  it("win32 上非盘符路径不受影响（ssh/wsl 远端 posix 目录、根路径）", () => {
    expect(restoreWorkspacePathFromIdentity("/home/dev/project", "win32")).toBe(
      "/home/dev/project",
    );
    expect(restoreWorkspacePathFromIdentity("/", "win32")).toBe("/");
    expect(restoreWorkspacePathFromIdentity("/D:/", "win32")).toBe("D:\\");
  });

  it("与构造/解析对偶：Windows 路径进 identity 后能在 win32 还原执行路径", () => {
    const identity = buildServerRemoteWorkspaceIdentity({
      serverId: "DESKTOP-TEST",
      workspacePath: "D:\\workspace\\ZCode",
    });
    const parsed = parseRemoteWorkspaceIdentity(identity)!;
    expect(parsed.workspacePath).toBe("/D:/workspace/ZCode");
    expect(restoreWorkspacePathFromIdentity(parsed.workspacePath, "win32")).toBe(
      "D:\\workspace\\ZCode",
    );
    // identity 键本身保持 posix 归一形态，不受还原影响。
    expect(identity).toBe("remote:server:desktop-test:/D:/workspace/ZCode");
  });
});