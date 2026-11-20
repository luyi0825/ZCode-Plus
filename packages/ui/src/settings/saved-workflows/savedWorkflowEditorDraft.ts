// 声明式工作流编辑器的纯规则：草稿形状、步骤操作、校验与落盘定义。
// 组件只管画与接线；这里不碰 store / 服务，逐条可穷举（docs/declarative-workflows.md「GUI」）。

import type { ZCodeDeclarativeWorkflow } from "@zcode/shared";
import {
  workflowRunSettingsModelCanonical,
  workflowRunSettingsModelOf,
  type WorkflowRunSettingsModel,
} from "@/components/workflow-timeline/workflowRunSettings.js";

/** 一步的草稿：name / whenToUse 用空串表示「没填」，落盘时省略；model 的 session 即「默认」。 */
export interface SavedWorkflowEditorStep {
  /** 列表键：增删排序不随索引漂移，输入框焦点与错误定位都认它。 */
  key: string;
  name: string;
  prompt: string;
  skills: string[];
  model: WorkflowRunSettingsModel;
}

export interface SavedWorkflowEditorDraft {
  name: string;
  description: string;
  whenToUse: string;
  steps: SavedWorkflowEditorStep[];
}

let stepKeySeq = 0;

function nextStepKey(): string {
  stepKeySeq += 1;
  return `step:${stepKeySeq}`;
}

export function createEditorStep(): SavedWorkflowEditorStep {
  return { key: nextStepKey(), name: "", prompt: "", skills: [], model: { kind: "session" } };
}

export function createEditorDraft(): SavedWorkflowEditorDraft {
  return { name: "", description: "", whenToUse: "", steps: [createEditorStep()] };
}

/** 已有声明式档 → 草稿；模型规范串经既有解析回到表单形状（坏串保留成查不到的具体模型）。 */
export function editorDraftFromDefinition(
  name: string,
  definition: ZCodeDeclarativeWorkflow,
): SavedWorkflowEditorDraft {
  return {
    name,
    description: definition.description,
    whenToUse: definition.whenToUse ?? "",
    steps: definition.steps.map((step) => ({
      key: nextStepKey(),
      name: step.name ?? "",
      prompt: step.prompt,
      skills: step.skills ?? [],
      model: workflowRunSettingsModelOf(step.model),
    })),
  };
}

export interface SavedWorkflowEditorStepErrors {
  prompt?: "required";
  name?: "duplicate";
}

export interface SavedWorkflowEditorErrors {
  name?: "required";
  description?: "required";
  steps?: "empty";
  /** 按步骤 key 索引；没有错误的步骤不在表里。 */
  stepErrors: Record<string, SavedWorkflowEditorStepErrors>;
}

/**
 * 客户端校验：名称 / 说明非空、至少一步、每步 prompt 非空、填了的步骤名不重复。
 * 名称的字符合法性由 agent 侧 schema 判（invalid_name 带诊断），这里不重复一份规则。
 * 全部通过 → undefined。
 */
export function validateEditorDraft(
  draft: SavedWorkflowEditorDraft,
): SavedWorkflowEditorErrors | undefined {
  const errors: SavedWorkflowEditorErrors = { stepErrors: {} };
  if (draft.name.trim().length === 0) errors.name = "required";
  if (draft.description.trim().length === 0) errors.description = "required";
  if (draft.steps.length === 0) errors.steps = "empty";
  const nameCounts = new Map<string, number>();
  for (const step of draft.steps) {
    const name = step.name.trim();
    if (name.length > 0) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  for (const step of draft.steps) {
    const stepErrors: SavedWorkflowEditorStepErrors = {};
    if (step.prompt.trim().length === 0) stepErrors.prompt = "required";
    const name = step.name.trim();
    if (name.length > 0 && (nameCounts.get(name) ?? 0) > 1) stepErrors.name = "duplicate";
    if (Object.keys(stepErrors).length > 0) errors.stepErrors[step.key] = stepErrors;
  }
  const hasErrors =
    errors.name !== undefined ||
    errors.description !== undefined ||
    errors.steps !== undefined ||
    Object.keys(errors.stepErrors).length > 0;
  return hasErrors ? errors : undefined;
}

/** 草稿 → 落盘定义：trim、技能去重、空的可选项一律省略（与 CLI 序列化同一条 strict schema）。 */
export function editorDraftToDefinition(
  draft: SavedWorkflowEditorDraft,
): ZCodeDeclarativeWorkflow {
  const whenToUse = draft.whenToUse.trim();
  return {
    description: draft.description.trim(),
    ...(whenToUse.length === 0 ? {} : { whenToUse }),
    steps: draft.steps.map((step) => {
      const name = step.name.trim();
      const skills = [...new Set(step.skills)];
      const model = workflowRunSettingsModelCanonical(step.model);
      return {
        ...(name.length === 0 ? {} : { name }),
        prompt: step.prompt.trim(),
        ...(skills.length === 0 ? {} : { skills }),
        ...(model === undefined ? {} : { model }),
      };
    }),
  };
}

/** 上移 / 下移一步；越界或找不到即原样返回。 */
export function moveEditorStep(
  steps: readonly SavedWorkflowEditorStep[],
  key: string,
  delta: -1 | 1,
): SavedWorkflowEditorStep[] {
  const index = steps.findIndex((step) => step.key === key);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= steps.length) return [...steps];
  const next = [...steps];
  const moved = next[index];
  const displaced = next[target];
  if (moved === undefined || displaced === undefined) return [...steps];
  next[index] = displaced;
  next[target] = moved;
  return next;
}