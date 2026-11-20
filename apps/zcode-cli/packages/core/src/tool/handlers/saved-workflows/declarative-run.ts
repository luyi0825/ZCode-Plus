// ============================================================
// 声明式工作流 - 启动侧解析（读盘 + 技能加载 + 编译）
// ============================================================
//
// 两条执行路径（GUI 中枢 startSavedWorkflowRun 与 CreateWorkflow 的 saved 来源）共用的
// 合流点：声明式定义在这里变成与脚本档同形的 ResolvedSavedWorkflow，下游（analyzeScript、
// bindScriptModels、草稿、submit）对两种格式是同一段代码。技能正文经 SkillPort 加载——
// 与 Skill tool 同一条发现/读取规则，不另开技能读取路径。

import type { SavedWorkflowMeta, SavedWorkflowScope, SkillPort } from "@zcode/contracts";
import { compileDeclarativeWorkflow } from "./declarative.js";
import { parseSavedWorkflow, serializeSavedWorkflow } from "./frontmatter.js";
import {
  resolveSavedWorkflow,
  type ResolvedSavedWorkflow,
  type SavedWorkflowResolveFailure,
} from "./store.js";

export type SavedWorkflowScriptResolveResult =
  | ({ ok: true } & ResolvedSavedWorkflow)
  | SavedWorkflowResolveFailure
  | { ok: false; reason: "skill_error"; detail: string };

/**
 * 按名字解析一个保存的工作流并归一成脚本档形状。
 *
 * 脚本档恒等透传；声明式档加载技能、编译，并把编译产物重新包上 frontmatter 作为
 * `source`——草稿拷贝因此是一份合法可编辑的 dwf 文件，resume / 诊断行号语义不变。
 * 技能加载失败在提交前拒绝（零 run、零副作用），错误列出可用技能名。
 */
export async function resolveSavedWorkflowScript(options: {
  cwd: string;
  name: string;
  scope?: SavedWorkflowScope;
  homeDir?: string;
  skillPort?: SkillPort;
}): Promise<SavedWorkflowScriptResolveResult> {
  const found = resolveSavedWorkflow(options);
  if (!found.ok || found.kind === "script") return found;

  const { definition } = found;
  const skillNames = [
    ...new Set(definition.steps.flatMap((step) => step.skills ?? [])),
  ];
  const bodies = new Map<string, string>();
  if (skillNames.length > 0) {
    const port = options.skillPort;
    if (port === undefined) {
      return {
        ok: false,
        reason: "skill_error",
        detail: "This host cannot load skills; remove the steps' skills or run on a skill-capable host.",
      };
    }
    const missing: string[] = [];
    for (const name of skillNames) {
      try {
        const content = await port.loadSkill({ name, workingDirectory: options.cwd });
        bodies.set(name, content.content);
      } catch {
        missing.push(name);
      }
    }
    if (missing.length > 0) {
      let available = "(none)";
      try {
        const outcome = await port.discoverSkills({ workingDirectory: options.cwd });
        if (outcome.skills.length > 0) {
          available = outcome.skills.map((skill) => skill.name).join(", ");
        }
      } catch {
        // 目录扫不出来时只报缺失名，不连带失败。
      }
      return {
        ok: false,
        reason: "skill_error",
        detail: `Skills not found: ${missing.join(", ")}. Available skills: ${available}`,
      };
    }
  }

  const script = compileDeclarativeWorkflow(definition, bodies);
  const meta: SavedWorkflowMeta = {
    description: definition.description,
    ...(definition.whenToUse === undefined ? {} : { whenToUse: definition.whenToUse }),
  };
  const source = serializeSavedWorkflow(meta, script);
  // 序列化器与解析器互逆，这里必然 ok；bodyLineOffset 从同一份字节数出来，
  // 诊断行号与草稿文件对齐。
  const reparsed = parseSavedWorkflow(source);
  return {
    ok: true,
    kind: "script",
    name: found.name,
    path: found.path,
    scope: found.scope,
    meta,
    script,
    source,
    bodyLineOffset: reparsed.ok ? reparsed.bodyLineOffset : 0,
  };
}