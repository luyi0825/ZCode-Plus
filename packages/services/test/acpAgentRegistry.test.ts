// 默认智能体（docs/acp-agent-backend.md §24）注册表读写与联动：数据落 {dataBaseDir}/.zcode/v2，
// 用 setDataBaseDir 指向临时目录隔离，不触碰真实用户配置。
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_AGENT_CATALOG } from "@zcode/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setDataBaseDir } from "../src/paths.js";
import {
  deleteCustomAcpAgent,
  getDefaultAcpAgent,
  hasEnabledAcpBackend,
  saveCustomAcpAgent,
  setAcpAgentEnabled,
  setDefaultAcpAgent,
} from "../src/zcode-agent/acpAgentRegistry.js";

describe("acpAgentRegistry 默认智能体", () => {
  beforeEach(() => {
    setDataBaseDir(mkdtempSync(join(tmpdir(), "zcode-acp-registry-test-")));
  });

  afterEach(() => {
    setDataBaseDir(null);
  });

  it("缺省无默认：读取返回 null", async () => {
    expect(await getDefaultAcpAgent()).toBeNull();
  });

  it("acp 分支设默认三元组后回显；取消默认回到 null", async () => {
    const saved = await saveCustomAcpAgent({ displayName: "我的 Agent", command: "my-agent" });
    await setDefaultAcpAgent({
      kind: "acp",
      agentBackendId: saved.id,
      modelId: "model-a",
      thoughtLevel: "high",
    });
    expect(await getDefaultAcpAgent()).toEqual({
      kind: "acp",
      agentBackendId: saved.id,
      modelId: "model-a",
      thoughtLevel: "high",
    });
    await setDefaultAcpAgent(null);
    expect(await getDefaultAcpAgent()).toBeNull();
  });

  it("内置 id 可设默认", async () => {
    await setDefaultAcpAgent({ kind: "acp", agentBackendId: "gemini" });
    expect(await getDefaultAcpAgent()).toEqual({ kind: "acp", agentBackendId: "gemini" });
  });

  it("native 分支可设默认原生模型；不校验后端候选", async () => {
    await setDefaultAcpAgent({
      kind: "native",
      modelSelection: { providerId: "zcode-agent", modelId: "glm-5.3" },
    });
    expect(await getDefaultAcpAgent()).toEqual({
      kind: "native",
      modelSelection: { providerId: "zcode-agent", modelId: "glm-5.3" },
    });
    await setDefaultAcpAgent({ kind: "native" });
    expect(await getDefaultAcpAgent()).toEqual({ kind: "native" });
  });

  it("未知后端 id 设置默认抛可读错误", async () => {
    await expect(
      setDefaultAcpAgent({ kind: "acp", agentBackendId: "custom:not-registered" }),
    ).rejects.toThrow("未知的 ACP agent");
  });

  it("删除默认条目联动清除默认标记", async () => {
    const saved = await saveCustomAcpAgent({ displayName: "我的 Agent", command: "my-agent" });
    await setDefaultAcpAgent({ kind: "acp", agentBackendId: saved.id, modelId: "model-a" });
    await deleteCustomAcpAgent(saved.id);
    expect(await getDefaultAcpAgent()).toBeNull();
  });

  it("停用默认条目不清除默认标记（预选端校验可用性回落原生）", async () => {
    const saved = await saveCustomAcpAgent({ displayName: "我的 Agent", command: "my-agent" });
    await setDefaultAcpAgent({ kind: "acp", agentBackendId: saved.id });
    await setAcpAgentEnabled(saved.id, false);
    expect(await getDefaultAcpAgent()).toEqual({ kind: "acp", agentBackendId: saved.id });
  });

  it("保存其他条目不影响已有默认标记", async () => {
    const first = await saveCustomAcpAgent({ displayName: "第一个", command: "a" });
    await setDefaultAcpAgent({ kind: "acp", agentBackendId: first.id });
    await saveCustomAcpAgent({ displayName: "第二个", command: "b" });
    expect(await getDefaultAcpAgent()).toEqual({ kind: "acp", agentBackendId: first.id });
  });
});

describe("acpAgentRegistry 可用后端门禁", () => {
  beforeEach(() => {
    setDataBaseDir(mkdtempSync(join(tmpdir(), "zcode-acp-backend-gate-test-")));
  });

  afterEach(() => {
    setDataBaseDir(null);
  });

  it("无注册文件时内置目录即可用", async () => {
    expect(await hasEnabledAcpBackend()).toBe(true);
  });

  it("内置全部停用且无自定义注册时不可用", async () => {
    for (const entry of ACP_AGENT_CATALOG) {
      await setAcpAgentEnabled(entry.id, false);
    }
    expect(await hasEnabledAcpBackend()).toBe(false);
  });

  it("内置全部停用但有未停用的自定义注册时可用", async () => {
    for (const entry of ACP_AGENT_CATALOG) {
      await setAcpAgentEnabled(entry.id, false);
    }
    await saveCustomAcpAgent({ displayName: "我的 Agent", command: "my-agent" });
    expect(await hasEnabledAcpBackend()).toBe(true);
  });

  it("内置与自定义全部停用后不可用", async () => {
    for (const entry of ACP_AGENT_CATALOG) {
      await setAcpAgentEnabled(entry.id, false);
    }
    const saved = await saveCustomAcpAgent({ displayName: "我的 Agent", command: "my-agent" });
    await setAcpAgentEnabled(saved.id, false);
    expect(await hasEnabledAcpBackend()).toBe(false);
  });
});
