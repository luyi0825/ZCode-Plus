// 声明式工作流（docs/design/v2/workflow-declarative.md）：codec 往返、编译形态、
// 双格式存储与启动侧解析。钉住的不变式：
//   1. 序列化确定性（保存两次逐字节相同）；坏 YAML / 未知字段 / 重名（含缺省名碰撞）被拒。
//   2. 编译产物是合法 dwf 脚本（过 analyzeScript），技能正文逐字节进 system，
//      prompt 特殊字符不逃逸，第 N>1 步接上一步结果。
//   3. 存储双格式 first-wins 与 resolve 同向；move 随扩展名走。
//   4. 启动侧解析：技能缺失在提交前拒绝并列出可用名；脚本档恒等透传。
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DeclarativeWorkflow, SkillContent, SkillPort } from "@zcode/contracts";
import {
  compileDeclarativeWorkflow,
  listSavedWorkflows,
  moveSavedWorkflow,
  parseDeclarativeWorkflow,
  resolveSavedWorkflow,
  resolveSavedWorkflowScript,
  saveDeclarativeWorkflow,
  saveSavedWorkflow,
  savedWorkflowExists,
  findSavedWorkflowShadowing,
  serializeDeclarativeWorkflow,
  analyzeScript,
} from "../src/index.js";

const dirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zcode-declarative-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const DEFINITION: DeclarativeWorkflow = {
  description: "审查流水线",
  steps: [
    {
      name: "审查",
      prompt: "审查改动，输出问题清单。",
      skills: ["review-skill", "style-skill"],
      model: "acme/gpt-5$high",
    },
    { name: "修复", prompt: "逐项修复。" },
  ],
};

function skillPortOf(bodies: Record<string, string>, available: string[]): SkillPort {
  return {
    discoverSkills: async () => ({
      skills: available.map((name) => ({ name }) as SkillContent["metadata"]),
      diagnostics: [],
      totalDiscovered: available.length,
    }),
    loadSkill: async ({ name }) => {
      const body = bodies[name];
      if (body === undefined) throw new Error(`Skill not found: ${name}`);
      return {
        metadata: { name } as SkillContent["metadata"],
        content: body,
        baseDirectory: ".",
        bytesRead: body.length,
        sizeBytes: body.length,
        truncated: false,
      };
    },
  };
}

describe("declarative codec", () => {
  it("round-trips byte-identically with fixed key order", () => {
    const text = serializeDeclarativeWorkflow(DEFINITION);
    const parsed = parseDeclarativeWorkflow(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.definition).toEqual(DEFINITION);
    expect(serializeDeclarativeWorkflow(parsed.definition)).toBe(text);
    expect(text.indexOf("description")).toBeLessThan(text.indexOf("steps"));
  });

  it("rejects invalid execution, ACP/model and first-step parallel combinations", () => {
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - prompt: p\n    parallelWithPrevious: true\n",
      ).ok,
    ).toBe(false);
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - prompt: p\n    execution: session\n    model: acme/gpt-5\n",
      ).ok,
    ).toBe(false);
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - prompt: p\n    model: acme/gpt-5\n    acp:\n      backendId: codex\n",
      ).ok,
    ).toBe(false);
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - prompt: p\n    backend: inherit\n    model: acme/gpt-5\n",
      ).ok,
    ).toBe(false);
    expect(
      parseDeclarativeWorkflow("description: x\nsteps:\n  - prompt: p\n    backend: acp\n").ok,
    ).toBe(false);
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - prompt: p\n    backend: acp\n    acp:\n      backendId: codex\n      thoughtLevel: high\n      reasoningEffort: high\n",
      ).ok,
    ).toBe(false);
  });

  it("rejects bad yaml, unknown fields, empty steps and duplicate names", () => {
    expect(parseDeclarativeWorkflow("steps: [").ok).toBe(false);
    expect(
      parseDeclarativeWorkflow("description: x\nsteps:\n  - prompt: p\n    typo: 1\n").ok,
    ).toBe(false);
    expect(parseDeclarativeWorkflow("description: x\nsteps: []\n").ok).toBe(false);
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - name: a\n    prompt: p\n  - name: a\n    prompt: q\n",
      ).ok,
    ).toBe(false);
    // 显式名撞上另一步的缺省名「第1步」同样是重名。
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - prompt: p\n  - name: 第1步\n    prompt: q\n",
      ).ok,
    ).toBe(false);
  });

  it("accepts timeoutMinutes in range and rejects out-of-range values", () => {
    expect(
      parseDeclarativeWorkflow(
        "description: x\nsteps:\n  - prompt: p\n    timeoutMinutes: 130\n",
      ).ok,
    ).toBe(true);
    for (const bad of ["0", "-5", "1.5", "1441", "abc", '"130"']) {
      expect(
        parseDeclarativeWorkflow(
          `description: x\nsteps:\n  - prompt: p\n    timeoutMinutes: ${bad}\n`,
        ).ok,
      ).toBe(false);
    }
  });

  it("round-trips timeoutMinutes between parallelWithPrevious and prompt", () => {
    const definition: DeclarativeWorkflow = {
      description: "d",
      steps: [{ name: "评审", prompt: "评审改动。", timeoutMinutes: 130 }],
    };
    const text = serializeDeclarativeWorkflow(definition);
    const parsed = parseDeclarativeWorkflow(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.definition).toEqual(definition);
    expect(serializeDeclarativeWorkflow(parsed.definition)).toBe(text);
    // 键序钉住：timeoutMinutes 在 parallelWithPrevious 之后、prompt 之前。
    expect(text.indexOf("timeoutMinutes")).toBeGreaterThan(text.indexOf("评审"));
    expect(text.indexOf("timeoutMinutes")).toBeLessThan(text.indexOf("prompt"));
  });
});

describe("declarative compiler", () => {
  it("compiles a two-step pipeline that passes the dwf analyzer", () => {
    const bodies = new Map([
      ["review-skill", "review body"],
      ["style-skill", "style body"],
    ]);
    const script = compileDeclarativeWorkflow(DEFINITION, bodies);
    expect(script).toContain('phase("审查");');
    expect(script).toContain('agent("审查", { system: ');
    expect(script).toContain('model: "acme/gpt-5$high"');
    expect(script).toContain('<skill name=\\"review-skill\\">');
    expect(script).toContain("review body");
    expect(script).toContain('agent("修复", {  });');
    expect(script).toContain("+ result1);");
    expect(script.trimEnd().endsWith("return result2;")).toBe(true);
    const analysis = analyzeScript(script);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.ok).toBe(true);
  });

  it("escapes quotes, backticks and template holes in prompts", () => {
    const definition: DeclarativeWorkflow = {
      description: "d",
      steps: [{ prompt: 'a "b" `c` ${d} \\e\nline2' }],
    };
    const script = compileDeclarativeWorkflow(definition, new Map());
    const analysis = analyzeScript(script);
    expect(analysis.ok).toBe(true);
    expect(script).toContain('\\"b\\"');
    // 双引号字面量里反引号与 ${ 无需转义，逐字在场即安全。
    expect(script).toContain("`c`");
    expect(script).toContain("${d}");
    expect(script).toContain("\\\\e");
  });

  it("compiles parallel groups and passes the previous group as structured results", () => {
    const definition: DeclarativeWorkflow = {
      description: "d",
      steps: [
        { name: "collect-a", prompt: "a" },
        { name: "collect-b", prompt: "b", parallelWithPrevious: true },
        { name: "merge", prompt: "merge" },
      ],
    };
    const script = compileDeclarativeWorkflow(definition, new Map());
    expect(script).toContain("Promise.allSettled([lane1(), lane2()])");
    expect(script).toContain('JSON.stringify({ \"collect-a\": result1, \"collect-b\": result2 })');
    expect(script.trimEnd().endsWith("return result3;")).toBe(true);
    const analysis = analyzeScript(script);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.ok).toBe(true);
  });

  it("compiles default-session and ACP steps without native model bindings", () => {
    const definition: DeclarativeWorkflow = {
      description: "d",
      steps: [
        { name: "local", prompt: "local", execution: "session", skills: ["local-skill"] },
        {
          name: "external",
          prompt: "external",
          backend: "acp",
          acp: { backendId: "codex", modelId: "gpt-5.2-codex", thoughtLevel: "high" },
        },
      ],
    };
    const script = compileDeclarativeWorkflow(definition, new Map([["local-skill", "local body"]]));
    expect(script).toContain('agent(\"local\", { execution: \"session\" });');
    expect(script).toContain('\"Complete this step by following these skills:');
    expect(script).toContain('backend: \"acp\"');
    expect(script).toContain(
      'acp: {\"backendId\":\"codex\",\"modelId\":\"gpt-5.2-codex\",\"thoughtLevel\":\"high\"}',
    );
    expect(script).not.toContain('model: \"gpt-5.2-codex\"');
    const analysis = analyzeScript(script);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.ok).toBe(true);
  });

  it("injects the step budget contract into the ask text when timeoutMinutes is set", () => {
    const definition: DeclarativeWorkflow = {
      description: "d",
      steps: [{ name: "评审", prompt: "评审改动。", timeoutMinutes: 130 }],
    };
    const script = compileDeclarativeWorkflow(definition, new Map());
    expect(script).toContain("本步骤时间预算：130 分钟");
    expect(script).toContain("不得在预算内提前交卷");
    expect(script).toContain("评审改动。\\n\\n本步骤时间预算");
    expect(analyzeScript(script).ok).toBe(true);
    // 并行 lane 分支同样注入，且只注入声明了预算的步骤。
    const parallel: DeclarativeWorkflow = {
      description: "d",
      steps: [
        { name: "a", prompt: "a。", timeoutMinutes: 10 },
        { name: "b", prompt: "b。", parallelWithPrevious: true },
      ],
    };
    const parallelScript = compileDeclarativeWorkflow(parallel, new Map());
    expect(parallelScript).toContain("本步骤时间预算：10 分钟");
    expect(parallelScript).not.toContain("本步骤时间预算：130");
    expect(analyzeScript(parallelScript).ok).toBe(true);
  });

  it("does not inject budget text when timeoutMinutes is absent", () => {
    const bodies = new Map([
      ["review-skill", "review body"],
      ["style-skill", "style body"],
    ]);
    const script = compileDeclarativeWorkflow(DEFINITION, bodies);
    expect(script).not.toContain("本步骤时间预算");
    expect(analyzeScript(script).ok).toBe(true);
  });

  it("throws when a named skill body is missing", () => {
    expect(() => compileDeclarativeWorkflow(DEFINITION, new Map())).toThrow(/skill body missing/);
  });
});

describe("dual-format store", () => {
  it("lists both formats, script wins same-name, declarative carries kind", () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    saveDeclarativeWorkflow({ cwd, name: "pipe", definition: DEFINITION, homeDir });
    saveSavedWorkflow({
      cwd,
      name: "legacy",
      meta: { description: "脚本档" },
      script: "return 1;",
      homeDir,
    });
    const listed = listSavedWorkflows({ cwd, homeDir });
    expect(listed.invalid).toEqual([]);
    const byName = new Map(listed.entries.map((entry) => [entry.name, entry]));
    expect(byName.get("pipe")?.kind).toBe("declarative");
    expect(byName.get("pipe")?.description).toBe("审查流水线");
    expect(byName.get("legacy")?.kind).toBeUndefined();

    // 同名双格式：脚本档 first-wins，与文件名排序同向。
    saveSavedWorkflow({
      cwd,
      name: "pipe",
      meta: { description: "遮蔽者" },
      script: "return 2;",
      homeDir,
    });
    const shadowed = listSavedWorkflows({ cwd, homeDir });
    const pipe = shadowed.entries.find((entry) => entry.name === "pipe");
    expect(pipe?.kind).toBeUndefined();
    expect(pipe?.description).toBe("遮蔽者");
    expect(savedWorkflowExists({ cwd, name: "pipe", homeDir })).toBe(true);
  });

  it("moves a declarative file byte-for-byte and refuses existing targets", () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    saveDeclarativeWorkflow({
      cwd,
      name: "glob",
      definition: DEFINITION,
      scope: "global",
      homeDir,
    });
    expect(
      findSavedWorkflowShadowing({ cwd, name: "glob", scope: "global", homeDir }),
    ).toBeUndefined();
    const moved = moveSavedWorkflow({ cwd, name: "glob", homeDir });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.to.endsWith(".workflow.yaml")).toBe(true);
    const resolved = resolveSavedWorkflow({ cwd, name: "glob", homeDir });
    expect(resolved.ok && resolved.kind === "declarative").toBe(true);
    // 项目档已有同名（任一格式）即拒绝。
    saveDeclarativeWorkflow({
      cwd,
      name: "glob",
      definition: DEFINITION,
      scope: "global",
      homeDir,
    });
    const again = moveSavedWorkflow({ cwd, name: "glob", homeDir });
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.reason).toBe("target_exists");
  });

  it("reports broken declarative files as invalid without sinking the list", () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    const dir = join(cwd, ".zcode", "workflows");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "broken.workflow.yaml"), "steps: [", "utf8");
    saveDeclarativeWorkflow({ cwd, name: "good", definition: DEFINITION, homeDir });
    const listed = listSavedWorkflows({ cwd, homeDir });
    expect(listed.entries.map((entry) => entry.name)).toEqual(["good"]);
    expect(listed.invalid).toHaveLength(1);
    expect(listed.invalid[0]?.path.endsWith("broken.workflow.yaml")).toBe(true);
  });
});

describe("resolveSavedWorkflowScript", () => {
  it("compiles declarative definitions with loaded skill bodies", async () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    saveDeclarativeWorkflow({ cwd, name: "pipe", definition: DEFINITION, homeDir });
    const resolved = await resolveSavedWorkflowScript({
      cwd,
      name: "pipe",
      homeDir,
      skillPort: skillPortOf({ "review-skill": "review body", "style-skill": "style body" }, [
        "review-skill",
        "style-skill",
      ]),
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.kind).toBe("script");
    expect(resolved.script).toContain("review body");
    expect(resolved.meta.description).toBe("审查流水线");
    // source 是合法 frontmatter + 脚本（草稿拷贝形状），行号偏移与之一致。
    expect(resolved.source.startsWith("/* zcode-workflow")).toBe(true);
    expect(resolved.source.endsWith(resolved.script)).toBe(true);
    expect(resolved.bodyLineOffset).toBeGreaterThan(0);
    expect(analyzeScript(resolved.script).ok).toBe(true);
  });

  it("rejects unknown skills before any run, listing available names", async () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    saveDeclarativeWorkflow({ cwd, name: "pipe", definition: DEFINITION, homeDir });
    const resolved = await resolveSavedWorkflowScript({
      cwd,
      name: "pipe",
      homeDir,
      skillPort: skillPortOf({}, ["other-skill"]),
    });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.reason).toBe("skill_error");
    expect(resolved.detail).toContain("review-skill");
    expect(resolved.detail).toContain("other-skill");
  });

  it("rejects skill-bearing definitions when the host has no skill port", async () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    saveDeclarativeWorkflow({ cwd, name: "pipe", definition: DEFINITION, homeDir });
    const resolved = await resolveSavedWorkflowScript({ cwd, name: "pipe", homeDir });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.reason).toBe("skill_error");
  });

  it("passes script entries through unchanged", async () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    saveSavedWorkflow({
      cwd,
      name: "legacy",
      meta: { description: "d" },
      script: "return 1;",
      homeDir,
    });
    const resolved = await resolveSavedWorkflowScript({ cwd, name: "legacy", homeDir });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.script).toBe("return 1;");
  });

  it("compiles skill-free definitions without a skill port", async () => {
    const cwd = makeDir();
    const homeDir = makeDir();
    saveDeclarativeWorkflow({
      cwd,
      name: "plain",
      definition: { description: "d", steps: [{ prompt: "做事" }] },
      homeDir,
    });
    const resolved = await resolveSavedWorkflowScript({ cwd, name: "plain", homeDir });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.script).toContain('agent("第1步", {  });');
  });
});
