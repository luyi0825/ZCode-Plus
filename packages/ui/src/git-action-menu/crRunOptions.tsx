// CR 发起配置的候选事实源与配置行展示件（docs/git/code-review-menu-design.md §3.2、§8.3）。
//
// 单源于 git-action-menu 模块：审查中心发起弹窗 / 批量 CR 弹窗（review-center）与
// Git 中心评审对象选择器（本模块 ReviewTargetDialog）共用同一份候选与同一套配置行样式，
// 候选项全部来自 ZCode 真实数据（已保存工作流、workspace 技能目录、ACP 注册表），
// 不用原型词表；打开期间每次重拉，保持与注册表 / 目录同步。
import { useEffect, useState } from "react";
import { ACP_AGENT_CATALOG } from "@zcode/shared";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

/** 下拉候选项：value 落 CrConfig，label 为展示名。 */
export interface ReviewRunOption {
  value: string;
  label: string;
}

interface ReviewRunOptionsState {
  skills: ReviewRunOption[];
  workflows: ReviewRunOption[];
  acp: ReviewRunOption[];
  loading: boolean;
}

const EMPTY_RUN_OPTIONS: ReviewRunOptionsState = {
  skills: [],
  workflows: [],
  acp: [],
  loading: true,
};

/**
 * 打开期间拉取三类真实候选（每次打开重拉，保持与注册表/目录同步）：
 * - 技能：workspace 技能目录（不带 sessionId = 新草稿口径，与 Composer 同一 authority）。
 * - 工作流：目标目录项目档 + 全局档（全局名与项目档同名时以「（全局）」后缀区分）。
 * - ACP：内置目录 + 自定义注册 − 停用名单（与设置页、新建会话同一份 Host 注册表事实）。
 */
export function useReviewRunOptions(open: boolean, workspacePath: string): ReviewRunOptionsState {
  const services = useServices();
  const agentService = services.zcodeAgentService;
  const [options, setOptions] = useState<ReviewRunOptionsState>(EMPTY_RUN_OPTIONS);
  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setOptions(EMPTY_RUN_OPTIONS);
    const patch = (partial: Partial<ReviewRunOptionsState>) => {
      if (!cancelled) setOptions((current) => ({ ...current, ...partial }));
    };
    const warn = (scope: string, error: unknown) => {
      logger.warn(`[review-start] ${scope}拉取失败`, {
        error: error instanceof Error ? error.message : String(error),
      });
    };
    const workloads: Array<Promise<void>> = [
      agentService
        .getSkillReferenceCatalog({ workspacePath })
        .then((catalog) =>
          patch({
            skills: catalog.skills.map((skill) => ({ value: skill.name, label: skill.name })),
          }),
        )
        .catch((error: unknown) => warn("技能目录", error)),
      Promise.all([
        agentService.listSavedWorkflows({ workspacePath }),
        agentService.listSavedWorkflows({ workspacePath, scope: "global" }),
      ])
        .then(([project, global]) =>
          patch({
            workflows: [
              ...project.workflows.map((workflow) => ({
                value: workflow.name,
                label: workflow.name,
              })),
              ...global.workflows.map((workflow) => ({
                value: workflow.name,
                label: `${workflow.name}（全局）`,
              })),
            ],
          }),
        )
        .catch((error: unknown) => warn("工作流列表", error)),
      (async () => {
        const disabled =
          typeof agentService.listAcpAgentDisabledIds === "function"
            ? await agentService.listAcpAgentDisabledIds().catch(() => [] as string[])
            : [];
        const custom =
          typeof agentService.listCustomAcpAgents === "function"
            ? await agentService.listCustomAcpAgents().catch(() => [])
            : [];
        patch({
          acp: [...ACP_AGENT_CATALOG, ...custom]
            .filter((agent) => !disabled.includes(agent.id))
            .map((agent) => ({ value: agent.id, label: agent.displayName })),
        });
      })(),
    ];
    void Promise.allSettled(workloads).then(() => patch({ loading: false }));
    return () => {
      cancelled = true;
    };
  }, [agentService, open, workspacePath]);
  return options;
}

/** CR 配置行：左侧定宽标签 + 选择器 + 右侧补充说明（审查中心与 Git 中心弹窗同一样式）。 */
export function ConfigRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2">
      <span className="w-16 flex-none text-ui-base text-foreground-subtle">{label}</span>
      {children}
      {hint ? (
        <span className="ml-auto flex-none text-ui-xs text-foreground-subtlest">{hint}</span>
      ) : null}
    </div>
  );
}

export const selectClass =
  "h-7 rounded-md border border-border bg-background px-2 text-ui-base text-foreground outline-none";
