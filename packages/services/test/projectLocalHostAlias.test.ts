import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import type { ProjectRepositoryContract } from "../src/project/contract.js";
import { createProjectService } from "../src/project/index.js";

// 回归背景（2026-11-20 用户报"添加项目失败 project-host-offline"）：独立 Server 的
// 项目存储 owner 是远端身份，Web 创建项目对话框「此电脑」固定发 hostId=local，
// route() 曾误判为离线远程 Host。allowLocalHostAlias 仅 standalone-server 装配启用。
const OWNER = "remote:server:test-machine";

function createHarness(options: { allowLocalHostAlias?: boolean; ownerHostId?: string }) {
  const savedInputs: unknown[] = [];
  const repository = {
    saveProject: async (input: unknown) => {
      savedInputs.push(input);
      return {
        id: "p1",
        hostId: (input as { hostId?: string }).hostId ?? "local",
        name: "t",
        roots: [],
      };
    },
    readTree: async () => ({ projects: [], tasks: [] }),
    deleteProject: async () => undefined,
  } as unknown as ProjectRepositoryContract;
  // 模拟真实装配的 resolveProjectHostService：连接缺失时以 project.host-offline 拒绝。
  const resolveHost = vi.fn(async () => {
    throw new Error("project.host-offline");
  });
  const read = vi.fn(async () => []);
  const service = createProjectService({
    repository: async () => repository,
    workspaceDirectory: tmpdir(),
    ownerHostId: options.ownerHostId ?? OWNER,
    directories: { home: async () => tmpdir(), read },
    resolveHost,
    allowLocalHostAlias: options.allowLocalHostAlias,
  });
  return { service, savedInputs, resolveHost, read };
}

describe("project service local 别名（standalone-server 的「此电脑」）", () => {
  it("缺省不启用别名：远端 owner 下 hostId=local 仍报 project.host-offline（桌面语义不变）", async () => {
    const { service, resolveHost } = createHarness({});
    await expect(
      service.saveProject({ hostId: "local", name: "t", roots: [tmpdir()] }),
    ).rejects.toThrow("project.host-offline");
    // 桌面语义：local 对远端 owner 仍交给 resolver 裁决（连接缺失即 offline），不被别名吞掉。
    expect(resolveHost).toHaveBeenCalledWith("local");
  });

  it("桌面 local owner 不受别名开关影响：local 仍本地保存", async () => {
    const { service, savedInputs } = createHarness({
      ownerHostId: "local",
      allowLocalHostAlias: true,
    });
    await service.saveProject({ hostId: "local", name: "t", roots: [tmpdir()] });
    expect(savedInputs).toHaveLength(1);
    expect((savedInputs[0] as { hostId?: string }).hostId).toBe("local");
  });

  it("启用别名：saveProject(local) 本地落库且 hostId 归一为 owner 身份", async () => {
    const { service, savedInputs, resolveHost } = createHarness({ allowLocalHostAlias: true });
    const saved = await service.saveProject({ hostId: "local", name: "t", roots: [tmpdir()] });
    expect(resolveHost).not.toHaveBeenCalled();
    expect((savedInputs[0] as { hostId?: string }).hostId).toBe(OWNER);
    expect(saved.hostId).toBe(OWNER);
  });

  it("启用别名：readDirectory(local) 走本机目录服务，不查远程连接", async () => {
    const { service, resolveHost, read } = createHarness({ allowLocalHostAlias: true });
    const result = await service.readDirectory({ hostId: "local", path: tmpdir() });
    expect(resolveHost).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalled();
    expect(result.path.length).toBeGreaterThan(0);
  });

  it("启用别名不吞其他 hostId：非 local 仍按远程路由", async () => {
    const { service, resolveHost } = createHarness({ allowLocalHostAlias: true });
    await expect(service.readTree({ hostId: "remote:ssh:other" })).rejects.toThrow(
      "project.host-offline",
    );
    expect(resolveHost).toHaveBeenCalledWith("remote:ssh:other");
  });

  it("启用别名：deleteProject(local) 别名到本地仓库，不抛 host-offline", async () => {
    const { service, resolveHost } = createHarness({ allowLocalHostAlias: true });
    await service.deleteProject("p1", "local");
    expect(resolveHost).not.toHaveBeenCalled();
  });
});
