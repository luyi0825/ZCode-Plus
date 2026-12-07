// ============================================================
// 声明式工作流 - YAML codec 与 dwf 脚本编译器
// ============================================================
//
// 规格：docs/design/v2/workflow-declarative.md。声明式定义在启动时编译成线性 dwf 脚本，
// 复用 dynamic-workflow 引擎；本模块是纯函数层（不读盘、不碰端口），读盘与技能加载在
// declarative-run.ts，存储识别在 store.ts。

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { DeclarativeWorkflowSchema, type DeclarativeWorkflow } from "@zcode/contracts";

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
    if (step.execution !== undefined) row.execution = step.execution;
    if (step.backend !== undefined) row.backend = step.backend;
    if (step.parallelWithPrevious !== undefined)
      row.parallelWithPrevious = step.parallelWithPrevious;
    if (step.timeoutMinutes !== undefined) row.timeoutMinutes = step.timeoutMinutes;
    row.prompt = step.prompt;
    if (step.skills !== undefined) row.skills = step.skills;
    if (step.model !== undefined) row.model = step.model;
    if (step.acp !== undefined) row.acp = step.acp;
    return row;
  });
  return stringifyYaml(body);
}

/** 技能注入 system prompt 的前置指引（模型面文本，英文进 provider transcript）。 */
const SKILL_SYSTEM_PREFIX = "Complete this step by following these skills:\n\n";

/** 单步组 prompt 与上一步结果之间的固定分隔文本。 */
const PREVIOUS_RESULT_SEPARATOR = "\n\n上一步结果：\n";

/** 多步组 prompt 与上一组全部结果之间的固定分隔文本。 */
const PREVIOUS_GROUP_SEPARATOR = "\n\n上一组结果：\n";

type DeclarativeStep = DeclarativeWorkflow["steps"][number];

/**
 * 步骤时间预算的注入文本（声明式 `timeoutMinutes`）：固定措辞进编译产物，是脚本哈希的
 * 一部分，同一数字必须逐字节相同。语义见 docs/declarative-workflows.md「执行语义」。
 */
function stepBudgetSuffix(minutes: number): string {
  return (
    `\n\n本步骤时间预算：${minutes} 分钟。` +
    "若本步需要等待外部过程（评审会话、长命令等），等待上限即本预算：预算内持续跟进直到完成；" +
    "到预算上限仍未完成时，如实报告当前状态与未完成原因后交卷；" +
    "不得在预算内提前交卷，也不得超出预算无限等待。"
  );
}

/** 该步实际发给子代理的 ask 文本：声明了 timeoutMinutes 时把预算契约追加到 prompt 尾部。 */
function stepAskText(step: DeclarativeStep): string {
  return step.timeoutMinutes === undefined
    ? step.prompt
    : step.prompt + stepBudgetSuffix(step.timeoutMinutes);
}

interface StepGroup {
  steps: { step: DeclarativeStep; index: number }[];
}

function groupSteps(steps: readonly DeclarativeStep[]): StepGroup[] {
  const groups: StepGroup[] = [];
  steps.forEach((step, index) => {
    const current = groups.at(-1);
    if (index > 0 && step.parallelWithPrevious === true && current !== undefined) {
      current.steps.push({ step, index });
    } else {
      groups.push({ steps: [{ step, index }] });
    }
  });
  return groups;
}

function skillBlock(name: string, body: string): string {
  return `<skill name="${name.replaceAll('"', "&quot;")}">\n${body}\n</skill>`;
}

function stepSkillBlocks(
  step: DeclarativeStep,
  skillBodies: ReadonlyMap<string, string>,
): string[] {
  return (step.skills ?? []).map((name) => {
    const body = skillBodies.get(name);
    if (body === undefined) throw new Error(`skill body missing for '${name}'`);
    return skillBlock(name, body);
  });
}

function previousGroupSuffix(group: StepGroup, resultName: (index: number) => string): string {
  if (group.steps.length === 1) {
    const only = group.steps[0];
    if (only === undefined) return "";
    return `${JSON.stringify(PREVIOUS_RESULT_SEPARATOR)} + ${resultName(only.index)}`;
  }
  const entries = group.steps.map(({ step, index }) => {
    const name = step.name ?? `第${index + 1}步`;
    return `${JSON.stringify(name)}: ${resultName(index)}`;
  });
  return `${JSON.stringify(PREVIOUS_GROUP_SEPARATOR)} + JSON.stringify({ ${entries.join(", ")} })`;
}

function finalGroupResult(group: StepGroup, resultName: (index: number) => string): string {
  if (group.steps.length === 1) return resultName(group.steps[0]!.index);
  const entries = group.steps.map(({ step, index }) => {
    const name = step.name ?? `第${index + 1}步`;
    return `${JSON.stringify(name)}: ${resultName(index)}`;
  });
  return `{ ${entries.join(", ")} }`;
}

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
  const groups = groupSteps(definition.steps);
  const resultName = (index: number) => `result${index + 1}`;
  groups.forEach((group, groupIndex) => {
    const previous = groups[groupIndex - 1];
    const suffix = previous === undefined ? "" : ` + ${previousGroupSuffix(previous, resultName)}`;
    const parallel =
      group.steps.length > 1 && group.steps.every(({ step }) => step.execution !== "session");
    if (parallel) {
      const lanes = group.steps.map(({ step, index }) => {
        const n = index + 1;
        const displayName = step.name ?? `第${n}步`;
        const blocks = stepSkillBlocks(step, skillBodies);
        const personaFields: string[] = [];
        if (blocks.length > 0) {
          personaFields.push(
            `system: ${JSON.stringify(SKILL_SYSTEM_PREFIX + blocks.join("\n\n"))}`,
          );
        }
        if (step.backend !== undefined) {
          personaFields.push(`backend: ${JSON.stringify(step.backend)}`);
        }
        if (step.acp !== undefined) {
          personaFields.push(`acp: ${JSON.stringify(step.acp)}`);
        } else if (step.model !== undefined) {
          personaFields.push(`model: ${JSON.stringify(step.model)}`);
        }
        const prompt = `${JSON.stringify(stepAskText(step))}${suffix}`;
        return [
          `const lane${n} = async () => {`,
          `  phase(${JSON.stringify(displayName)});`,
          `  const step${n} = agent(${JSON.stringify(displayName)}, { ${personaFields.join(", ")} });`,
          `  return await step${n}.ask(${prompt});`,
          `};`,
        ].join("\n");
      });
      lines.push(...lanes);
      const settled = `settled${groupIndex + 1}`;
      lines.push(
        `const ${settled} = await Promise.allSettled([${group.steps
          .map(({ index }) => `lane${index + 1}()`)
          .join(", ")}]);`,
      );
      group.steps.forEach(({ index }, laneIndex) => {
        lines.push(
          `if (${settled}[${laneIndex}].status === "rejected") throw ${settled}[${laneIndex}].reason;`,
        );
        lines.push(`const ${resultName(index)} = ${settled}[${laneIndex}].value;`);
      });
      return;
    }
    for (const { step, index } of group.steps) {
      const n = index + 1;
      const displayName = step.name ?? `第${n}步`;
      const blocks = stepSkillBlocks(step, skillBodies);
      const session = step.execution === "session";
      const personaFields: string[] = [];
      if (session) {
        personaFields.push('execution: "session"');
      } else {
        if (blocks.length > 0) {
          personaFields.push(
            `system: ${JSON.stringify(SKILL_SYSTEM_PREFIX + blocks.join("\n\n"))}`,
          );
        }
        if (step.backend !== undefined) {
          personaFields.push(`backend: ${JSON.stringify(step.backend)}`);
        }
        if (step.acp !== undefined) {
          personaFields.push(`acp: ${JSON.stringify(step.acp)}`);
        } else if (step.model !== undefined) {
          personaFields.push(`model: ${JSON.stringify(step.model)}`);
        }
      }
      const skillPrefix =
        session && blocks.length > 0
          ? `${JSON.stringify(SKILL_SYSTEM_PREFIX + blocks.join("\n\n") + "\n\n")} + `
          : "";
      lines.push(`phase(${JSON.stringify(displayName)});`);
      lines.push(
        `const step${n} = agent(${JSON.stringify(displayName)}, { ${personaFields.join(", ")} });`,
      );
      lines.push(
        `const ${resultName(index)} = await step${n}.ask(${skillPrefix}${JSON.stringify(stepAskText(step))}${suffix});`,
      );
    }
  });
  const lastGroup = groups.at(-1);
  if (lastGroup !== undefined) lines.push(`return ${finalGroupResult(lastGroup, resultName)};`);
  return `${lines.join("\n")}\n`;
}
