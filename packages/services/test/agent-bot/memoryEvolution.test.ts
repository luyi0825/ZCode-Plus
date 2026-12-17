import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryIndexPath } from "../../src/agent-bot/botHome.js";
import { createMemoryEvolution } from "../../src/agent-bot/memoryEvolution.js";
import type { ServiceLogger } from "../../src/logger/serviceLogger.js";
import type { AgentBotEvolutionFrequency } from "@zcode/shared";

const settings = {
  autoMemoryEvolution: true,
  evolutionFrequency: "daily" as AgentBotEvolutionFrequency,
  evolutionModelSelection: null,
  evolutionThoughtLevel: null,
};

function stubLogger(): ServiceLogger {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
}

async function readIndexLines(homeDir: string): Promise<string[]> {
  const text = await readFile(memoryIndexPath(homeDir), "utf8");
  return text.split("\n").filter((line) => line.startsWith("- "));
}

describe("agent-bot memory evolution tidyUp", () => {
  it("空索引整理不调用模型，只记一次成功", async () => {
    // 回归：空索引也送模型整理时，模型会按格式编出「无可整理」之类的假行被当真写入
    //（2026-12-16 实测记忆卡出现「（记忆索引为空，无可整理项）」）。
    const homeDir = await mkdtemp(join(tmpdir(), "agent-bot-memory-"));
    try {
      const generateText = vi.fn(async () => ({ text: "- 12-16 假记忆" }));
      const onChanged = vi.fn(async () => {});
      const memory = createMemoryEvolution({
        homeDir: () => homeDir,
        textGenerator: { generateText },
        logger: stubLogger(),
        onChanged,
      });

      await memory.tidyUp({ id: "bot-1" }, settings, false);

      expect(generateText).not.toHaveBeenCalled();
      const state = JSON.parse(
        await readFile(join(homeDir, "memory", ".tidyup", "state.json"), "utf8"),
      );
      expect(state.failCount).toBe(0);
      expect(state.paused).toBe(false);
      expect(state.lastTidyAt).toBeGreaterThan(0);
      // 空索引不产生记忆文件：索引在有实际内容时才创建
      await expect(readFile(memoryIndexPath(homeDir), "utf8")).rejects.toThrow();
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it("有记忆行时正常调用模型并写回整理结果", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "agent-bot-memory-"));
    try {
      await mkdir(join(homeDir, "memory"), { recursive: true });
      await writeFile(memoryIndexPath(homeDir), "# 记忆\n\n- 12-15 旧记忆行\n", "utf8");
      const generateText = vi.fn(async () => ({ text: "- 12-16 整理后的行" }));
      const onChanged = vi.fn(async () => {});
      const memory = createMemoryEvolution({
        homeDir: () => homeDir,
        textGenerator: { generateText },
        logger: stubLogger(),
        onChanged,
      });

      await memory.tidyUp({ id: "bot-1" }, settings, false);

      expect(generateText).toHaveBeenCalledTimes(1);
      expect(await readIndexLines(homeDir)).toEqual(["- 12-16 整理后的行"]);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });
});
