// ============================================================
// 声明式工作流 - YAML codec 与 dwf 脚本编译器
// ============================================================
//
// 规格：docs/design/v2/workflow-declarative.md。声明式定义在启动时编译成线性 dwf 脚本，
// 复用 dynamic-workflow 引擎；本模块是纯函数层（不读盘、不碰端口），读盘与技能加载在
// declarative-run.ts，存储识别在 store.ts。

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  DeclarativeWorkflowSchema,
  type DeclarativeWorkflow,
} from "@zcode/contracts";

export type DeclarativeWorkflowParseResult =
  | { ok: true; definition: DeclarativeWorkflow }
  | { ok: false; reason: "invalid_yaml" | "invalid_definition"; detail: string };

/** YAML 文本 → 定义。两种失败分开报：缩进坏与字段坏给用户的下一步建议不同。 */
export function parseDeclarativeWorkflow(source: string): DeclarativeWorkflowParseResult {
  let body: unknown;
  try {
    body = parseYaml(source);
  } catch (error) {
    return {
      ok: false,
      reason: "invalid_yaml",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const parsed = DeclarativeWorkflowSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      reason: "invalid_definition",
      detail: parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; "),
    };
  }
  return { ok: true, definition: parsed.data };
}

/**
 * 定义 → YAML 文本。键序固定（description → whenToUse → steps；name → prompt →
 * skills → model）：保存两次要得到逐字节相同的文件，否则每次编辑都在 git 里造无意义 diff。
 */
export function serializeDeclarativeWorkflow(definition: DeclarativeWorkflow): string {
  const body: Record<string, unknown> = { description: definition.description };
  if (definition.whenToUse !== undefined) body.whenToUse = definition.whenToUse;
  body.steps = definition.steps.map((step) => {
    const row: Record<string, unknown> = {};
    if (step.name !== undefined) row.name = step.name;
    row.prompt = step.prompt;
    if (step.skills !== undefined) row.skills = step.skills;
    if (step.model !== undefined) row.model = step.model;
    return row;
  });
  return stringifyYaml(body);
}

/** 技能注入 system prompt 的前置指引（模型面文本，英文进 provider transcript）。 */
const SKILL_SYSTEM_PREFIX =
  "Complete this step by following these skills:\n\n";

/** 第 N>1 步 prompt 与上一步结果之间的固定分隔文本。 */
const PREVIOUS_RESULT_SEPARATOR = "\n\n上一步结果：\n";

/**
 * 定义 + 技能正文 → 线性 dwf 脚本。确定性纯函数：同输入逐字节相同（resume 的脚本哈希
 * 比对基准）。字符串一律 JSON.stringify 成字面量——prompt / 技能正文里的引号、反引号、
 * `${`、换行都由它收口，不手写模板转义。
 *
 * `skillBodies` 必须覆盖定义里点名的每个技能（加载侧保证）；缺席即抛错，不静默丢技能。
 */
export function compileDeclarativeWorkflow(
  definition: DeclarativeWorkflow,
  skillBodies: ReadonlyMap<string, string>,
): string {
  const lines: string[] = [];
  definition.steps.forEach((step, index) => {
    const n = index + 1;
    const displayName = step.name ?? `第${n}步`;
    const personaFields: string[] = [];
    if (step.skills !== undefined && step.skills.length > 0) {
      const blocks = step.skills.map((name) => {
        const body = skillBodies.get(name);
        if (body === undefined) {
          throw new Error(`skill body missing for '${name}'`);
        }
        return `<skill name="${name.replaceAll('"', "&quot;")}">\n${body}\n</skill>`;
      });
      personaFields.push(`system: ${JSON.stringify(SKILL_SYSTEM_PREFIX + blocks.join("\n\n"))}`);
    }
    if (step.model !== undefined) {
      personaFields.push(`model: ${JSON.stringify(step.model)}`);
    }
    lines.push(`phase(${JSON.stringify(displayName)});`);
    lines.push(
      `const step${n} = agent(${JSON.stringify(displayName)}, { ${personaFields.join(", ")} });`,
    );
    const prompt = JSON.stringify(step.prompt);
    const askArg =
      index === 0
        ? prompt
        : `${prompt} + ${JSON.stringify(PREVIOUS_RESULT_SEPARATOR)} + result${n - 1}`;
    lines.push(`const result${n} = await step${n}.ask(${askArg});`);
  });
  lines.push(`return result${definition.steps.length};`);
  return `${lines.join("\n")}\n`;
}