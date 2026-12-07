// 发起 CR / 编辑 CR 配置弹窗（docs/git/code-review-menu-design.md §8.3、CFG-01/02）。
// 双模式：start = 发起评审（处理方式 + 变更范围 + 六项配置，临时修改不落盘）；
// config = 仓库 / 项目「编辑 CR」（保存为该作用域默认配置）。
// 六项配置的落点：工作流 / 技能 / 自定义提示词并入评审首条输入；acp / model / thinking 随
// createSession config 注入会话执行端（ACP 走 agentBackend*，内置 Agent 走 modelSelection +
// reasoningLevel，见 useReviewSessionLauncher），同时落 runConfig 快照与配置存储（展示与下次默认）。
// 工作流 / 技能 / ACP 候选单源于 git-action-menu 模块（crRunOptions.tsx，2026-12-03 下沉：
// Git 中心评审对象选择器复用同一事实源），本文件只保留模型 / 思考档位与配置区版式。
import { useEffect, useMemo, useState } from "react";
import type { CrConfig, ReviewFinding } from "./contract.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useServices } from "@/hooks/useServices.js";
import { useModelSelectionView } from "@/hooks/useModelSelectionView.js";
import { useAcpAgentModels } from "@/acp-composer-model/index.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { resolveModelThoughtOption } from "@/lib/modelThoughtOption.js";
import { thoughtLevelLabelId } from "@/chat-input-toolbar/thoughtLevelLabels.js";
import { cn } from "@/components/lib/utils.js";
import { useReviewRunOptions, type ReviewRunOption } from "@/git-action-menu/index.js";

export type ReviewHandlingMode = "fix" | "pub";
export type ReviewDiffSourceId = "unstaged" | "staged" | "branch-comparison";

export interface ReviewStartDialogResult {
  handlingMode: ReviewHandlingMode;
  sourceId: ReviewDiffSourceId;
  publishMode: "confirm" | "auto";
  /** v7.3（§8.7）：评审完成后自动修复发现项；仅 handlingMode=fix 时为 true。 */
  autoFix: boolean;
  /** 自动修复纳入的最低优先级门槛，优先级不高于它的发现项才修。 */
  autoFixPriority: ReviewFinding["priority"];
  config: CrConfig;
  /** v7 §3.1b：worktree 发起时用户改定的 base（合并目标分支）；非 worktree 对象不带。 */
  worktreeBaseRef?: string;
  /** v7.2：发起时选择的「会话项目」名（新会话归属项目；SESSPROJ-01 必选）。 */
  sessionProject: string;
}

/** 自动修复范围（§8.7）：下拉值 = 纳入修复的最低优先级门槛。 */
const AUTO_FIX_PRIORITY_OPTIONS: ReadonlyArray<ReviewRunOption> = [
  { value: "1", label: "仅 P0+P1" },
  { value: "0", label: "仅 P0" },
  { value: "2", label: "全部" },
];
const DEFAULT_AUTO_FIX_PRIORITY = 1;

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

// 兜底档位（THINK-01）：未选模型（走默认模型）、模型 / 后端不提供推理档位时只有「默认思考」。
const DEFAULT_THOUGHT_OPTION: ReviewRunOption = { value: "", label: "默认思考" };

/**
 * 模型 / 思考档位候选（与新建任务同一事实源：ACP 后端走探测，内置走 model-selection 目录）。
 * 导出供批量 CR 弹窗复用；思考候选跟随所选模型/后端动态刷新（THINK-01）。
 * 2026-12-05 修复：内置 Agent 原先写死单档「默认思考」（下拉永远只有一项、选不了），改为按
 * 所选模型目录解析推理档位（resolveModelThoughtOption，与输入框同一口径）。
 */
export function useReviewModelOptions(
  workspacePath: string,
  acp?: string,
  /** 内置 Agent 当前选中的模型（`providerId/modelId`）；思考档位按它解析。 */
  model?: string,
): {
  modelOptions: ReviewRunOption[];
  thoughtOptions: ReviewRunOption[];
  modelHint: string;
} {
  const services = useServices();
  const { intl } = useZCodeIntl();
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
  // 内置 Agent：按所选模型目录的推理档位（optionSpecs.reasoningLevel）解析，未选模型时只有默认思考。
  const thoughtOptions = useMemo(() => {
    if (acp) {
      const thoughtLevel = acpModels.configOptions.find((option) => option.id === "thought_level");
      if (thoughtLevel?.options?.length) {
        return thoughtLevel.options.map((option) => ({ value: option.value, label: option.name }));
      }
      if (acpModels.effortLevels.length > 0) {
        return acpModels.effortLevels.map((level) => ({ value: level, label: level }));
      }
      return [DEFAULT_THOUGHT_OPTION];
    }
    const view = modelSelection.state.status === "ready" ? modelSelection.state.view : null;
    const separator = model?.indexOf("/") ?? -1;
    const thoughtOption =
      view && model && separator > 0
        ? resolveModelThoughtOption({
            modelSelectionView: view,
            providerId: model.slice(0, separator),
            modelId: model.slice(separator + 1),
            formatLevelName: (level) => {
              const labelId = thoughtLevelLabelId(level);
              return labelId ? intl.formatMessage({ id: labelId }) : level;
            },
          })
        : null;
    return [
      DEFAULT_THOUGHT_OPTION,
      ...(thoughtOption?.options?.map((entry) => ({ value: entry.value, label: entry.name })) ??
        []),
    ];
  }, [acpModels.configOptions, acpModels.effortLevels, acp, intl, model, modelSelection.state]);
  return { modelOptions, thoughtOptions, modelHint };
}

/** 配置行：定宽标签 + 控件 + 右侧说明；整组包在一张卡片里用分隔线区分，不再每行一个边框盒。 */
function ConfigField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <span className="w-20 flex-none text-ui-sm text-foreground-subtle">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
      {hint ? <span className="flex-none text-ui-xs text-foreground-subtlest">{hint}</span> : null}
    </div>
  );
}

// Radix Select 把空字符串当占位符（不能作为选项值），空值统一映射到哨兵值再还原。
const EMPTY_OPTION_VALUE = "__empty__";

/** 配置下拉：统一用共享 Select（弹层与菜单同一套样式），不用原生 select。 */
function OptionSelect({
  value,
  options,
  ariaLabel,
  onChange,
}: {
  value: string;
  options: ReadonlyArray<ReviewRunOption>;
  ariaLabel: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value === "" ? EMPTY_OPTION_VALUE : value}
      onValueChange={(next) => onChange(next === EMPTY_OPTION_VALUE ? "" : next)}
    >
      <SelectTrigger className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {options.map((option) => {
          const itemValue = option.value === "" ? EMPTY_OPTION_VALUE : option.value;
          return (
            <SelectItem key={itemValue} value={itemValue}>
              {option.label}
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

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
  const [autoFix, setAutoFix] = useState(false);
  const [autoFixPriority, setAutoFixPriority] = useState<ReviewFinding["priority"]>(
    DEFAULT_AUTO_FIX_PRIORITY,
  );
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
    config.model,
  );

  // THINK-01：切模型 / 切后端后原档位可能不被支持，回退默认思考（不留无效值）。
  useEffect(() => {
    if (config.thinking && !thoughtOptions.some((option) => option.value === config.thinking)) {
      setConfig((current) => ({ ...current, thinking: undefined }));
    }
  }, [config.thinking, thoughtOptions]);

  // 只有一档时不放下拉：单选下拉点开选不了，如实写成静态值 + 说明。
  const thoughtSelectable = thoughtOptions.length > 1;
  const thoughtHint = thoughtSelectable
    ? config.acp
      ? "跟随所选 ACP 后端"
      : "跟随所选模型"
    : config.acp
      ? "该后端不提供思考档位"
      : config.model
        ? "该模型不支持档位调整"
        : "先选模型才能调档位";

  // v7 §3.1b：worktree base 编辑态（对象快照为初值，用户可改）。
  const [worktreeBase, setWorktreeBase] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setConfig(initialConfig);
    setAutoPublish(false);
    setAutoFix(false);
    setAutoFixPriority(DEFAULT_AUTO_FIX_PRIORITY);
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
      autoFix: autoFix && handlingMode === "fix",
      autoFixPriority,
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
          <DialogTitle className="text-ui-lg font-medium text-foreground">
            {isConfig ? "编辑 CR 配置" : "发起代码评审"}
          </DialogTitle>
          <DialogDescription className="text-ui-sm text-foreground-subtle">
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
                <label
                  htmlFor="review-start-auto-publish"
                  className="mt-1 flex cursor-pointer items-center gap-2 pl-6 text-ui-xs text-foreground-subtle"
                >
                  <Checkbox
                    id="review-start-auto-publish"
                    checked={autoPublish}
                    onCheckedChange={(checked) => setAutoPublish(checked === true)}
                  />
                  评审完成后自动发表（仅 AI 发现项；默认仍需确认）
                </label>
              ) : null}
              {handlingMode === "fix" ? (
                <div className="mt-1 flex flex-col gap-1.5 pl-6 text-ui-xs text-foreground-subtle">
                  <label
                    htmlFor="review-start-auto-fix"
                    className="flex cursor-pointer items-center gap-2"
                  >
                    <Checkbox
                      id="review-start-auto-fix"
                      checked={autoFix}
                      onCheckedChange={(checked) => setAutoFix(checked === true)}
                    />
                    评审完成后自动修复
                  </label>
                  {autoFix ? (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="flex-none">自动修复范围</span>
                        <OptionSelect
                          ariaLabel="自动修复范围"
                          value={String(autoFixPriority)}
                          options={AUTO_FIX_PRIORITY_OPTIONS}
                          onChange={(value) =>
                            setAutoFixPriority(Number(value) as ReviewFinding["priority"])
                          }
                        />
                      </div>
                      <div className="text-foreground-subtlest">
                        修复只改本地工作区，修完停在「待确认」由你确认；不会提交或推送。
                      </div>
                    </>
                  ) : null}
                </div>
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
                <Input
                  className="min-w-0 flex-1 font-mono"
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

          <div className="divide-y divide-border/50 rounded-xl border border-border/60">
            {!isConfig ? (
              // v7.2 SESSPROJ-01：新会话归属项目（任务列表按项目归组的依据；记录落 sessionProject）。
              <ConfigField label="会话项目" hint="新建评审会话归属的项目">
                <OptionSelect
                  ariaLabel="会话项目"
                  value={
                    (sessionProjectNames as string[]).includes(sessionProject)
                      ? sessionProject
                      : SESSION_PROJECT_FALLBACK
                  }
                  options={[
                    ...(sessionProjectNames as string[]).map((name) => ({
                      value: name,
                      label: name,
                    })),
                    { value: SESSION_PROJECT_FALLBACK, label: "其他" },
                  ]}
                  onChange={setSessionProject}
                />
              </ConfigField>
            ) : null}

            <ConfigField label="工作流" hint={runOptions.loading ? "候选加载中…" : undefined}>
              <OptionSelect
                ariaLabel="评审工作流"
                value={config.workflow}
                options={[
                  { value: "review", label: "内置默认（review）" },
                  ...runOptions.workflows,
                ]}
                onChange={(value) => setConfig({ ...config, workflow: value })}
              />
            </ConfigField>
            <ConfigField
              label="技能"
              hint={runOptions.loading ? "候选加载中…" : "并入评审首条输入"}
            >
              <OptionSelect
                ariaLabel="评审技能"
                value={config.skill ?? ""}
                options={[{ value: "", label: "不使用" }, ...runOptions.skills]}
                onChange={(value) =>
                  setConfig({ ...config, ...(value ? { skill: value } : { skill: undefined }) })
                }
              />
            </ConfigField>
            <ConfigField label="ACP" hint={runOptions.loading ? "候选加载中…" : "会话执行端"}>
              <OptionSelect
                ariaLabel="ACP 后端"
                value={config.acp ?? ""}
                options={[{ value: "", label: "内置 Agent" }, ...runOptions.acp]}
                onChange={(value) =>
                  // 切换执行端后模型 / 思考档位跨后端无效，一并清空重选。
                  setConfig({
                    ...config,
                    ...(value ? { acp: value } : { acp: undefined }),
                    model: undefined,
                    thinking: undefined,
                  })
                }
              />
            </ConfigField>
            <ConfigField label="模型" hint={modelHint}>
              <OptionSelect
                ariaLabel="会话模型"
                value={config.model ?? ""}
                options={[
                  { value: "", label: config.acp ? "Agent 默认模型" : "默认模型" },
                  ...modelOptions,
                ]}
                onChange={(value) =>
                  setConfig({ ...config, ...(value ? { model: value } : { model: undefined }) })
                }
              />
            </ConfigField>
            <ConfigField label="思考程度" hint={thoughtHint}>
              {thoughtSelectable ? (
                <OptionSelect
                  ariaLabel="思考程度"
                  value={config.thinking ?? ""}
                  options={thoughtOptions}
                  onChange={(value) =>
                    setConfig({
                      ...config,
                      ...(value ? { thinking: value } : { thinking: undefined }),
                    })
                  }
                />
              ) : (
                <span className="text-ui-base text-foreground-subtlest">默认思考</span>
              )}
            </ConfigField>
            <div className="flex flex-col gap-1.5 px-3 py-2">
              <Textarea
                placeholder="自定义提示词（可选）：重点看并发与鉴权；忽略命名 nit…"
                value={config.customPrompt ?? ""}
                onChange={(event) => setConfig({ ...config, customPrompt: event.target.value })}
                aria-label="自定义提示词"
              />
              <div className="text-ui-xs text-foreground-subtlest">
                {isConfig
                  ? "保存到本机，按仓库继承生效。"
                  : "这里的修改只对本次评审生效，不会保存；要改默认配置请用仓库卡的「编辑 CR」。"}
              </div>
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
