// ACP 注册表 CLI 只读解析器回归（docs/acp-agent-backend.md §13.2 补口 / §14.2 CLI 只读例外）。
// 钉住：内置预置解析（目录专名 + 平台启动表）、自定义条目、停用名单读取、
// 文件缺失 / 损坏按空注册表处理、未知 id 返回 undefined（调用方 fail-closed）。
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acpAgentLaunchFor,
  type AcpAgentsFile,
} from "../src/acp-agent-catalog.js";
import {
  listDisabledAcpAgentIdsLocal,
  resolveAcpAgentBackendLocal,
} from "../src/node/acpAgentRegistryReader.js";

const dirs: string[] = [];
function makeDataRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "zcode-acp-registry-reader-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeAgentsFile(dataRootDir: string, file: AcpAgentsFile): void {
  const v2 = join(dataRootDir, ".zcode", "v2");
  mkdirSync(v2, { recursive: true });
  writeFileSync(join(v2, "acp-agents.json"), JSON.stringify(file), "utf8");
}

describe("resolveAcpAgentBackendLocal（CLI 只读解析，§13.2 补口）", () => {
  it("内置预置：启动表按平台解析，displayName 取目录专名", async () => {
    const win32 = acpAgentLaunchFor("win32");
    expect(win32.kimi).toMatchObject({ command: "kimi.cmd", args: ["acp"] });
    const linux = acpAgentLaunchFor("linux");
    expect(linux.kimi).toMatchObject({ command: "kimi", args: ["acp"] });

    const resolved = await resolveAcpAgentBackendLocal("gemini", {
      dataRootDir: makeDataRoot(),
      platform: "linux",
    });
    expect(resolved).toMatchObject({
      kind: "acp",
      command: "gemini",
      args: ["--experimental-acp"],
      displayName: "Gemini CLI",
      id: "gemini",
    });
  });

  it("自定义条目：command/args/env 全量解析，displayName 用注册名", async () => {
    const root = makeDataRoot();
    writeAgentsFile(root, {
      version: 1,
      agents: [
        {
          id: "custom:test-1",
          displayName: "Qoder CLI",
          command: "C:\\qoder\\qodercli.exe",
          args: ["--acp"],
          env: { QODER_TOKEN: "t" },
        },
      ],
    });
    const resolved = await resolveAcpAgentBackendLocal("custom:test-1", { dataRootDir: root });
    expect(resolved).toMatchObject({
      kind: "acp",
      command: "C:\\qoder\\qodercli.exe",
      args: ["--acp"],
      env: { QODER_TOKEN: "t" },
      displayName: "Qoder CLI",
      id: "custom:test-1",
    });
  });

  it("未知 id 与缺失文件都返回 undefined（调用方 fail-closed），不抛错", async () => {
    const missing = await resolveAcpAgentBackendLocal("custom:none", {
      dataRootDir: makeDataRoot(),
    });
    expect(missing).toBeUndefined();
    const emptyRoot = makeDataRoot();
    expect(await resolveAcpAgentBackendLocal("gemini", { dataRootDir: emptyRoot })).toMatchObject({
      displayName: "Gemini CLI",
    });
  });

  it("损坏的注册文件按空注册表处理，不阻断内置预置", async () => {
    const root = makeDataRoot();
    const v2 = join(root, ".zcode", "v2");
    mkdirSync(v2, { recursive: true });
    writeFileSync(join(v2, "acp-agents.json"), "{ broken", "utf8");
    expect(await listDisabledAcpAgentIdsLocal({ dataRootDir: root })).toEqual([]);
    expect(await resolveAcpAgentBackendLocal("gemini", { dataRootDir: root })).toMatchObject({
      id: "gemini",
    });
  });
});

describe("listDisabledAcpAgentIdsLocal（§21 停用名单）", () => {
  it("读取停用名单，供调用方拒绝新建会话", async () => {
    const root = makeDataRoot();
    writeAgentsFile(root, {
      version: 1,
      agents: [],
      disabledAgentIds: ["kimi", "custom:x"],
    });
    expect(await listDisabledAcpAgentIdsLocal({ dataRootDir: root })).toEqual([
      "kimi",
      "custom:x",
    ]);
  });
});
