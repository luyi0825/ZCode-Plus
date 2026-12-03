// 发起 CR / 编辑 CR 配置弹窗（docs/git/code-review-menu-design.md §8.3、CFG-01/02）。
// 双模式：start = 发起评审（处理方式 + 变更范围 + 六项配置，临时修改不落盘）；
// config = 仓库 / 项目「编辑 CR」（保存为该作用域默认配置）。
// 六项配置里 acp / model / thinking 目前落 runConfig 快照与配置存储（展示与下次默认），
// 注入会话执行端待会话创建编排支持（§14 切片 5/6，见 useReviewSessionLauncher shortcut）。
// 工作流 / 技能 / ACP 三个选择器的候选项全部来自 ZCode 真实数据（已保存工作流、
// workspace 技能目录、ACP 注册表），不用原型词表；打开时拉取一次。
import { useEffect, useMemo, useState } from "react";
import { ACP_AGENT_CATALOG } from "@zcode/shared";
import type { CrConfig } from "./contract.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { useServices } from "@/hooks/useServices.js";
import { useModelSelectionView } from "@/hooks/useModelSelectionView.js";
import { useAcpAgentModels } from "@/acp-composer-model/index.js";
import { logger } from "@/logger.js";
import { cn } from "@/components/lib/utils.js";

/** 下拉候选项：value 落 CrConfig，label 为展示名。 */
interface ReviewRunOption {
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
 * 导出供批量 CR 弹窗复用同一候选事实源（BATCHCR-03 配置区同一口径）。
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

export type ReviewHandlingMode = "fix" | "pub";
export type ReviewDiffSourceId = "unstaged" | "staged" | "branch-comparison";

export interface ReviewStartDialogResult {
  handlingMode: ReviewHandlingMode;
  sourceId: ReviewDiffSourceId;
  publishMode: "confirm" | "auto";
  config: CrConfig;
  /** v7 §3.1b：worktree 发起时用户改定的 base（合并目标分支）；非 worktree 对象不带。 */
  worktreeBaseRef?: string;
  /** v7.2：发起时选择的「会话项目」名（新会话归属项目；SESSPROJ-01 必选）。 */
  sessionProject: string;
}

export interface ReviewStartDialogProps {
  open: boolean;
  mode: "start" | "config";
  /** 目标展示名（MR 标题 / 仓库名 / worktree 名）。 */
  targetLabel: string;
  /** 目标副标题（owner/repo #n 等）。 */
  targetSubtitle?: string;
  /** MR 对象可选「MR评论」路径；本地 diff 与 worktree 只有本地修复。 */
  hasMr: boolean;
  /** 免 clone 外部对象没有可写工作区，不能直接本地修复（§8.3）。 */
  canFix: boolean;
  /**
   * §7.4 第 2 步：无本地克隆时可克隆编排（Desktop + PR 服务在场）——「自己处理」可点，
   * 确认后先克隆（仓库+MR 隔离落点）再走本地路径；false 时维持禁用 + 过渡指引。
   */
  canClone?: boolean;
  /** 技能 / 工作流扫描目录：评审中心所在工作区（候选是 ZCode 侧资产，与目标仓库无关）。 */
  workspacePath: string;
  /**
   * v7 §3.1b：worktree 对象在场时显示 base 编辑（缺省合并目标，可改；WT-02 防漂移：
   * base 发起时快照进记录，此后主 checkout 切分支不影响本记录口径）。
   */
  worktree?: { branch?: string; baseRef: string };
  /** 会话策略提示行（SESS-01）。 */
  sessionHint?: string;
  /**
   * v7.2 会话项目（SESSPROJ-01）：本地项目候选（发起弹窗下拉）与缺省归属（按目标仓库
   * 推导的项目名）；候选不含「其他」，回退值由弹窗内常量提供。仅 start 模式显示。
   */
  sessionProjects?: Array<{ name: string }>;
  defaultSessionProject?: string;
  initialConfig: CrConfig;
  initialHandlingMode?: ReviewHandlingMode;
  pending?: boolean;
  onConfirm: (result: ReviewStartDialogResult) => void;
  onOpenChange: (open: boolean) => void;
}

// 内置 Agent 的思考档位（THINK-01）：v1 只有「默认思考」单档；ACP 后端的档位来自探测
// （thought_level configOption 或启动 effort 取值），与新建任务同一事实源。
const THINKING_OPTIONS = [{ value: "", label: "默认思考" }] as const;

/**
 * 模型 / 思考档位候选（与新建任务同一事实源：ACP 后端走探测，内置走 model-selection 目录）。
 * 导出供批量 CR 弹窗复用；思考候选跟随所选模型/后端动态刷新（THINK-01）。
 */
export function useReviewModelOptions(workspacePath: string, acp?: string): {
  modelOptions: ReviewRunOption[];
  thoughtOptions: ReviewRunOption[];
  modelHint: string;
} {
  const services = useServices();
  const acpModels = useAcpAgentModels(workspacePath, undefined, acp || undefined, services.zcodeAgentService);
  const modelSelection = useModelSelectionView(acp ? null : workspacePath);
  const modelOptions = useMemo(() => {
    if (acp) {
      return acpModels.models.map((model) => ({
        value: model.modelId,
        label: model.name || model.modelId,
      }));
    }
    if (modelSelection.state.status !== "ready") {
      return [];
    }
    // model-selection view 只包含可用于创建的 provider/模型目录，直接展平。
    return modelSelection.state.view.providers.flatMap((provider) =>
      provider.models.map((model) => ({
        value: `${provider.providerId}/${model.modelId}`,
        label: `${provider.providerName ?? provider.providerId} / ${model.modelId}`,
      })),
    );
  }, [acpModels.models, acp, modelSelection.state]);
  const modelHint = acp
    ? acpModels.loading
      ? "清单加载中…"
      : acpModels.error
        ? "探测失败，可用后端默认"
        : "随所选 ACP 后端"
    : modelSelection.state.status === "ready" && modelOptions.length === 0
      ? "未配置可用 Provider"
      : modelSelection.state.status === "error"
        ? "目录读取失败，可用默认模型"
        : "随内置 Provider";
  // ACP 思考档位：thought_level configOption 优先，登记 agent 用启动 effort 取值（§18/§19）。
  const thoughtOptions = useMemo(() => {
    if (!acp) {
      return [...THINKING_OPTIONS];
    }
    const thoughtLevel = acpModels.configOptions.find((option) => option.id === "thought_level");
    if (thoughtLevel?.options?.length) {
      return thoughtLevel.options.map((option) => ({ value: option.value, label: option.name }));
    }
    if (acpModels.effortLevels.length > 0) {
      return acpModels.effortLevels.map((level) => ({ value: level, label: level }));
    }
    return [...THINKING_OPTIONS];
  }, [acpModels.configOptions, acpModels.effortLevels, acp]);
  return { modelOptions, thoughtOptions, modelHint };
}

function ConfigRow({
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

const selectClass =
  "h-7 rounded-md border border-border bg-background px-2 text-ui-base text-foreground outline-none";

function RadioRow({
  checked,
  disabled,
  label,
  onSelect,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-ui-base",
        disabled
          ? "cursor-default text-foreground-subtlest"
          : "cursor-pointer text-foreground hover:bg-menu-hover",
      )}
    >
      <span
        className={cn(
          "flex size-4 flex-none items-center justify-center rounded-full border",
          checked ? "border-primary" : "border-border bg-background",
        )}
      >
        {checked ? <span className="size-2 rounded-full bg-primary" /> : null}
      </span>
      {label}
    </button>
  );
}

export function ReviewStartDialog({
  open,
  mode,
  targetLabel,
  targetSubtitle,
  hasMr,
  canFix,
  canClone = false,
  workspacePath,
  worktree,
  sessionHint,
  sessionProjects,
  defaultSessionProject,
  initialConfig,
  initialHandlingMode,
  pending = false,
  onConfirm,
  onOpenChange,
}: ReviewStartDialogProps) {
  const runOptions = useReviewRunOptions(open, workspacePath);
  const [handlingMode, setHandlingMode] = useState<ReviewHandlingMode>("fix");
  const [sourceId, setSourceId] = useState<ReviewDiffSourceId>("unstaged");
  const [autoPublish, setAutoPublish] = useState(false);
  const [config, setConfig] = useState<CrConfig>(initialConfig);
  // v7.2 会话项目（SESSPROJ-01）：新会话归属的项目；无候选时回退「其他」。
  const SESSION_PROJECT_FALLBACK = "其他";
  const sessionProjectNames = useMemo(
    () => (sessionProjects ?? []).map((project) => project.name),
    [sessionProjects],
  );
  const [sessionProject, setSessionProject] = useState(
    defaultSessionProject ?? SESSION_PROJECT_FALLBACK,
  );
  // 模型候选与新建任务同一事实源（ACP 探测 / model-selection 目录）；候选为空时仍可选默认模型发起。
  const { modelOptions, thoughtOptions, modelHint } = useReviewModelOptions(
    workspacePath,
    config.acp || undefined,
  );

  // v7 §3.1b：worktree base 编辑态（对象快照为初值，用户可改）。
  const [worktreeBase, setWorktreeBase] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setConfig(initialConfig);
    setAutoPublish(false);
    setSourceId("unstaged");
    setWorktreeBase(worktree ? worktree.baseRef : null);
    // 会话项目每次打开重置为按目标推导的缺省（发起弹窗值不跨对象残留）。
    setSessionProject(
      (sessionProjectNames as string[]).includes(defaultSessionProject ?? "")
        ? (defaultSessionProject as string)
        : SESSION_PROJECT_FALLBACK,
    );
    // 默认处理路径（§8.3）：MR 默认发评论，本地 / worktree 默认本地修复；不可用选项回退。
    // §7.4：canClone 时「自己处理」可点（先克隆再修），默认路径与可修对象同一规则。
    const fixable = canFix || canClone;
    const preferred = initialHandlingMode ?? (hasMr && !fixable ? "pub" : "fix");
    const allowed: ReviewHandlingMode = !fixable ? "pub" : hasMr ? preferred : "fix";
    setHandlingMode(allowed);
  }, [
    canClone,
    canFix,
    defaultSessionProject,
    hasMr,
    initialConfig,
    initialHandlingMode,
    open,
    sessionProjectNames,
    worktree,
  ]);

  const isConfig = mode === "config";

  const handleConfirm = () => {
    onConfirm({
      handlingMode,
      sourceId,
      publishMode: autoPublish && handlingMode === "pub" ? "auto" : "confirm",
      config: { ...config, customPrompt: config.customPrompt?.trim() || undefined },
      ...(worktree && worktreeBase !== null
        ? { worktreeBaseRef: worktreeBase.trim() || worktree.baseRef }
        : {}),
      // SESSPROJ-01：会话项目必选——候选缺省 + 「其他」回退，value 恒有值。
      sessionProject: (sessionProjectNames as string[]).includes(sessionProject)
        ? sessionProject
        : SESSION_PROJECT_FALLBACK,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg gap-0 overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="gap-1.5 px-6 pt-5">
          <DialogTitle className="text-lg font-medium text-foreground">
            {isConfig ? "编辑 CR 配置" : "发起代码评审"}
          </DialogTitle>
          <DialogDescription className="text-ui-base text-foreground-subtle">
            {isConfig
              ? `${targetLabel} · 保存后作为其下发起 CR 的默认`
              : `${targetLabel}${targetSubtitle ? ` · ${targetSubtitle}` : ""}`}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2.5 px-6 py-4">
          {!isConfig ? (
            <div className="flex flex-col gap-1 rounded-xl border border-border/60 p-3">
              <div className="text-ui-xs text-foreground-subtle">处理方式</div>
              <RadioRow
                checked={handlingMode === "fix"}
                disabled={!canFix && !canClone}
                label={
                  canFix
                    ? "自己处理（CR 后本地修复）"
                    : canClone
                      ? "自己处理（克隆仓库后修复）"
                      : "自己处理（需本地可写工作区）"
                }
                onSelect={() => setHandlingMode("fix")}
              />
              {canFix ? null : canClone ? (
                <div className="pl-6 text-ui-xs text-foreground-subtlest">
                  将在评审目录按仓库+MR 隔离克隆并检出该 MR（依赖本机 git 凭据，失败会如实提示）。
                </div>
              ) : (
                // 克隆编排不可用（Web 端 / 无 PR 服务）：如实指向手动克隆路径，不引导用户找不存在的按钮。
                <div className="pl-6 text-ui-xs text-foreground-subtlest">
                  当前环境不支持自动克隆：可自行克隆该仓库并添加为本地工作区，再从该仓库发起。
                </div>
              )}
              <RadioRow
                checked={handlingMode === "pub"}
                disabled={!hasMr}
                label={hasMr ? "MR评论（发给作者 / 他人修）" : "MR评论（仅 MR 对象可选）"}
                onSelect={() => setHandlingMode("pub")}
              />
              {handlingMode === "pub" ? (
                <label className="mt-1 flex cursor-pointer items-center gap-2 pl-6 text-ui-xs text-foreground-subtle">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-[var(--primary)]"
                    checked={autoPublish}
                    onChange={(event) => setAutoPublish(event.target.checked)}
                  />
                  评审完成后自动发表（仅 AI 发现项；默认仍需确认）
                </label>
              ) : null}
              {sessionHint ? (
                <div className="mt-2 border-t border-border/60 pt-2 text-ui-xs text-foreground-subtlest">
                  会话：{sessionHint}
                </div>
              ) : null}
            </div>
          ) : null}

          {!isConfig && worktree ? (
            <div className="flex flex-col gap-1 rounded-xl border border-border/60 p-3">
              <div className="text-ui-xs text-foreground-subtle">变更范围（worktree 分支 CR）</div>
              <div className="text-ui-base text-foreground">
                {worktree.branch ? `${worktree.branch} → ` : ""}
                {worktreeBase ?? worktree.baseRef}
                <span className="ml-2 text-ui-xs text-foreground-subtlest">
                  （分支 vs 合并目标的全部改动）
                </span>
              </div>
              <label className="mt-1 flex items-center gap-2 text-ui-xs text-foreground-subtle">
                <span className="flex-none">合并目标（base）：</span>
                <input
                  className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-ui-base text-foreground outline-none"
                  value={worktreeBase ?? worktree.baseRef}
                  onChange={(event) => setWorktreeBase(event.target.value)}
                  aria-label="worktree 合并目标分支"
                />
              </label>
              <div className="mt-1 text-ui-xs text-foreground-subtlest">
                缺省取合并目标分支；发起时快照进记录，此后主检出切分支不影响本次口径。问题清零后再合并。
              </div>
            </div>
          ) : null}

          {!isConfig ? (
            // v7.2 SESSPROJ-01：新会话归属项目（任务列表按项目归组的依据；记录落 sessionProject）。
            <ConfigRow label="会话项目" hint="新建评审会话归属的项目">
              <select
                className={selectClass}
                value={
                  (sessionProjectNames as string[]).includes(sessionProject)
                    ? sessionProject
                    : SESSION_PROJECT_FALLBACK
                }
                onChange={(event) => setSessionProject(event.target.value)}
                aria-label="会话项目"
              >
                {(sessionProjectNames as string[]).map((name) => (
                  <option key={`proj:${name}`} value={name}>
                    {name}
                  </option>
                ))}
                <option value={SESSION_PROJECT_FALLBACK}>其他</option>
              </select>
            </ConfigRow>
          ) : null}

          <ConfigRow label="工作流" hint={runOptions.loading ? "候选加载中…" : undefined}>
            <select
              className={selectClass}
              value={config.workflow}
              onChange={(event) => setConfig({ ...config, workflow: event.target.value })}
              aria-label="评审工作流"
            >
              <option value="review">内置默认（review）</option>
              {runOptions.workflows.map((option) => (
                <option key={`wf:${option.value}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </ConfigRow>
          <ConfigRow label="技能" hint={runOptions.loading ? "候选加载中…" : "并入评审首条输入"}>
            <select
              className={selectClass}
              value={config.skill ?? ""}
              onChange={(event) =>
                setConfig({
                  ...config,
                  ...(event.target.value ? { skill: event.target.value } : { skill: undefined }),
                })
              }
              aria-label="评审技能"
            >
              <option value="">不使用</option>
              {runOptions.skills.map((option) => (
                <option key={`skill:${option.value}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </ConfigRow>
          <ConfigRow label="ACP" hint={runOptions.loading ? "候选加载中…" : "会话执行端"}>
            <select
              className={selectClass}
              value={config.acp ?? ""}
              onChange={(event) =>
                // 切换执行端后模型 / 思考档位跨后端无效，一并清空重选。
                setConfig({
                  ...config,
                  ...(event.target.value ? { acp: event.target.value } : { acp: undefined }),
                  model: undefined,
                  thinking: undefined,
                })
              }
              aria-label="ACP 后端"
            >
              <option value="">内置 Agent</option>
              {runOptions.acp.map((option) => (
                <option key={`acp:${option.value}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </ConfigRow>
          <ConfigRow label="模型" hint={modelHint}>
            <select
              className={selectClass}
              value={config.model ?? ""}
              onChange={(event) =>
                setConfig({
                  ...config,
                  ...(event.target.value ? { model: event.target.value } : { model: undefined }),
                })
              }
              aria-label="会话模型"
            >
              <option value="">{config.acp ? "Agent 默认模型" : "默认模型"}</option>
              {modelOptions.map((option) => (
                <option key={`model:${option.value}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </ConfigRow>
          <ConfigRow label="思考程度" hint="跟随所选模型">
            <select
              className={selectClass}
              value={config.thinking ?? ""}
              onChange={(event) =>
                setConfig({
                  ...config,
                  ...(event.target.value
                    ? { thinking: event.target.value }
                    : { thinking: undefined }),
                })
              }
              aria-label="思考程度"
            >
              {thoughtOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </ConfigRow>
          <div>
            <textarea
              className="min-h-16 w-full rounded-lg border border-border bg-background p-2 text-ui-base text-foreground outline-none"
              placeholder="自定义提示词（可选）：重点看并发与鉴权；忽略命名 nit…"
              value={config.customPrompt ?? ""}
              onChange={(event) => setConfig({ ...config, customPrompt: event.target.value })}
              aria-label="自定义提示词"
            />
            <div className="mt-1 text-ui-xs text-foreground-subtlest">
              {isConfig
                ? "保存到本机，按仓库继承生效。"
                : "这里的修改只对本次评审生效，不会保存；要改默认配置请用仓库卡的「编辑 CR」。"}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/50 px-6 py-4">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={handleConfirm}
          >
            {isConfig ? "保存配置" : "开始评审"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
