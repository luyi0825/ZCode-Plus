// 评审对象选择器（docs/git/code-review-menu-design.md §4.1、§3.2；v7 收敛）。
//
// 「发起代码评审」不直接开跑，先选评审对象：作用域（v7 起会话内发起收敛为仓库级，
// project 作用域随「按项目」视图废止）× 变更来源（跟什么比）× CR 配置区（§3.2：
// 工作流 / 技能 / ACP / 自定义提示词，候选单源 useReviewRunOptions，初值取仓库
// 「编辑 CR」默认，改动只随本次发起生效）。worktree 分支评审（S6）的入口在
// 审查中心 worktree tab，本选择器不覆盖（spec §4b）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CrConfig, GitBranchTargets, ReviewScope } from "@zcode/shared";
// 服务接口经本模块 contract 层收口（ui 层不直接依赖 services 实现）。
import type { IReviewScopeService } from "./contract.js";
import { ConfigRow, selectClass, useReviewRunOptions } from "./crRunOptions.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { CheckIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
// 类型源在 contract 层（ReviewTargetDialog 不再自定义作用域类型）。
import type { ReviewTargetSelection } from "./contract.js";

interface ReviewTargetDialogProps {
  open: boolean;
  /** 兼容既有装配面；v7 只剩 repo 一种取值。 */
  initialScopeKind: "repo";
  /** 当前 workspace 路径；repo 作用域的服务端探测入参（§6.3 要点 1）。 */
  workspacePath: string;
  /** 兼容既有装配面；project 作用域废止后不再消费。 */
  project: { hostId: string; projectId: string; name: string } | null;
  /** 旧 Host / 远端 scope 不提供；缺失时发起 fail-fast。 */
  reviewScopeService: IReviewScopeService | undefined;
  /**
   * 拉取本次发起的 CR 配置初值（§3.2：仓库「编辑 CR」已存默认，未配置返回内置默认）。
   * 缺省（旧 Host / 服务不在场）时直接用内置默认，不阻塞弹窗打开。
   */
  crConfigLoader?: () => Promise<CrConfig>;
  /**
   * 分支差异的基准（当前分支 upstream；宿主从 `GitRepositorySummary.trackingBranchName` 传入）。
   * 缺省 / null = 当前分支没有上游：该来源禁用并写明原因（spec §4「分支差异的基准必须可见」）。
   */
  branchComparisonBaseRef?: string | null;
  /**
   * 基准分支候选（远端 + 本地 + 默认分支 + upstream；宿主按需拉取，spec §4「基准可选」）。
   * null / 缺省 = 候选未就绪或读取失败：退回只显示 upstream 基准、不渲染选择器（不静默给空候选）。
   */
  branchTargets?: GitBranchTargets | null;
  onConfirm: (request: ReviewTargetSelection) => void;
  onOpenChange: (open: boolean) => void;
}

/** 上次选的基准按仓库键存本机偏好（localStorage 不可用时静默跳过，不阻断发起）。 */
const BRANCH_BASE_STORAGE_PREFIX = "zcode.review.branchBase:";

function readRememberedBranchBase(workspacePath: string): string | null {
  try {
    return window.localStorage.getItem(BRANCH_BASE_STORAGE_PREFIX + workspacePath);
  } catch {
    return null;
  }
}

function writeRememberedBranchBase(workspacePath: string, baseRef: string): void {
  try {
    window.localStorage.setItem(BRANCH_BASE_STORAGE_PREFIX + workspacePath, baseRef);
  } catch {
    // 偏好写不进去不影响本次发起；下次回到默认基准。
  }
}

const REVIEW_SOURCE_OPTIONS = [
  { sourceId: "unstaged", labelId: "git.actionMenu.review.source.unstaged" },
  { sourceId: "staged", labelId: "git.actionMenu.review.source.staged" },
  { sourceId: "branch-comparison", labelId: "git.actionMenu.review.source.branch" },
] as const;

/** 内置默认 CR 配置（§8.3：无仓库配置时的兜底；workflow 必填）。 */
const BUILTIN_CR_CONFIG: CrConfig = { workflow: "review" };

function ScopeOptionRow({
  selected,
  disabled,
  label,
  detail,
  onSelect,
}: {
  selected: boolean;
  disabled?: boolean;
  label: string;
  /** 右侧补充信息（预留；repo 单选项暂无）。 */
  detail?: React.ReactNode;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-ui-base font-medium transition-colors",
        disabled
          ? "cursor-default text-foreground-subtlest"
          : "cursor-pointer text-foreground hover:bg-menu-hover",
      )}
    >
      <span
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border",
          selected ? "border-primary" : "border-border bg-background",
        )}
      >
        {selected ? <CheckIcon className="size-3 text-primary" /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail ? (
        <span className="shrink-0 text-ui-base font-normal text-foreground-subtle">{detail}</span>
      ) : null}
    </button>
  );
}

export function ReviewTargetDialog({
  open,
  workspacePath,
  reviewScopeService,
  crConfigLoader,
  branchComparisonBaseRef,
  branchTargets,
  onConfirm,
  onOpenChange,
}: ReviewTargetDialogProps) {
  const { intl } = useZCodeIntl();
  const [sourceId, setSourceId] = useState<ReviewTargetSelection["sourceId"]>("unstaged");
  const [config, setConfig] = useState<CrConfig>(BUILTIN_CR_CONFIG);
  /** 用户显式选定的基准；空串 = 还没选（由候选解析默认值）。 */
  const [baseRef, setBaseRef] = useState("");
  /** 上次为这个仓库选的基准（localStorage 按 workspacePath 键；只在本机有效）。 */
  const [rememberedBaseRef, setRememberedBaseRef] = useState<string | null>(null);
  // 配置初值异步补齐的竞态护栏：用户已手动改过任一项时，不再覆盖（初值只补默认，不抢编辑）。
  const configTouchedRef = useRef(false);
  const runOptions = useReviewRunOptions(open, workspacePath);

  useEffect(() => {
    if (!open) {
      return;
    }
    setSourceId("unstaged");
    setBaseRef("");
    setRememberedBaseRef(readRememberedBranchBase(workspacePath));
    configTouchedRef.current = false;
    setConfig(BUILTIN_CR_CONFIG);
    // 仓库默认配置异步补齐：服务缺失 / 读取失败保持内置默认（不阻塞弹窗，不静默发起错误配置）。
    if (!crConfigLoader) {
      return;
    }
    let cancelled = false;
    crConfigLoader()
      .then((stored) => {
        if (!cancelled && !configTouchedRef.current) {
          setConfig(stored);
        }
      })
      .catch((error: unknown) => {
        logger.warn("[review-target] 仓库 CR 默认配置读取失败，按内置默认发起", {
          workspacePath,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [crConfigLoader, open, workspacePath]);

  // 基准候选排序：上次使用 → 仓库默认分支 → 我的上游 → 其他远端 → 本地（spec §4「基准可选」）。
  // 只列本地已有的 ref；上次选的基准若已不存在则丢弃，不让用户选到一个必然空 diff 的 ref。
  const baseOptions = useMemo(() => {
    if (!branchTargets) {
      return [];
    }
    const available = new Set([
      ...branchTargets.remoteBranches,
      ...branchTargets.localBranches,
      ...(branchTargets.defaultBranch ? [branchTargets.defaultBranch] : []),
      ...(branchTargets.upstreamBranch ? [branchTargets.upstreamBranch] : []),
    ]);
    const seen = new Set<string>();
    const options: Array<{ value: string; label: string }> = [];
    const push = (value: string | null | undefined, tagId?: string) => {
      if (!value || seen.has(value)) {
        return;
      }
      seen.add(value);
      const tag = tagId ? intl.formatMessage({ id: tagId }) : null;
      options.push({ value, label: tag ? `${value} · ${tag}` : value });
    };
    push(
      rememberedBaseRef && available.has(rememberedBaseRef) ? rememberedBaseRef : null,
      "git.actionMenu.review.source.baseLastUsed",
    );
    push(branchTargets.defaultBranch, "git.actionMenu.review.source.baseDefault");
    push(branchTargets.upstreamBranch, "git.actionMenu.review.source.baseUpstream");
    for (const name of branchTargets.remoteBranches) {
      push(name);
    }
    for (const name of branchTargets.localBranches) {
      push(name);
    }
    return options;
  }, [branchTargets, intl, rememberedBaseRef]);

  // 候选到达后解析默认基准（排序第一项）；用户已手动选过不覆盖。
  useEffect(() => {
    const [preferred] = baseOptions;
    if (baseRef || !preferred) {
      return;
    }
    setBaseRef(preferred.value);
  }, [baseOptions, baseRef]);

  /** 当前生效的基准：显式选定优先，候选未就绪时退回 upstream（不因新能力失败而丢掉可见性）。 */
  const effectiveBaseRef = baseRef || branchComparisonBaseRef || null;

  const sourceOptions = useMemo(
    () =>
      REVIEW_SOURCE_OPTIONS.map((option) => {
        const label = intl.formatMessage({ id: option.labelId });
        if (option.sourceId !== "branch-comparison") {
          return { ...option, label, detail: undefined, disabled: false };
        }
        // 基准是系统替用户选的事实，必须显示在选项上而不是只存在于数据层。
        return {
          ...option,
          label,
          detail: effectiveBaseRef
            ? intl.formatMessage(
                { id: "git.actionMenu.review.source.branchBase" },
                { base: effectiveBaseRef },
              )
            : intl.formatMessage({ id: "git.actionMenu.review.source.branchNoUpstream" }),
          disabled: !effectiveBaseRef,
        };
      }),
    [effectiveBaseRef, intl],
  );

  // 基准不可用时不让「分支差异」停在选中态：比对会解析出空变更，落到 SCOPE-08「零变更不空跑」被拒——
  // 让用户能选一个必然失败的来源不如回退并说明。
  useEffect(() => {
    if (sourceId === "branch-comparison" && !effectiveBaseRef) {
      setSourceId("unstaged");
    }
  }, [effectiveBaseRef, sourceId]);

  // 用户改动任一配置项后置脏，异步初值不再覆盖。
  const updateConfig = useCallback((next: CrConfig) => {
    configTouchedRef.current = true;
    setConfig(next);
  }, []);

  const handleConfirm = useCallback(() => {
    // repo 作用域只传工作区路径；repoRoot 由服务端按该路径探测（§6.3 要点 1），UI 不猜测仓库根。
    const scope: ReviewScope = { kind: "repo", repoRoot: workspacePath, workspacePath };
    // 只在「分支差异」且用户有显式基准时下发；其余情况不传，由服务端按 upstream 比（spec §4）。
    const explicitBaseRef = sourceId === "branch-comparison" && baseRef ? baseRef : undefined;
    onConfirm({
      scope,
      sourceId,
      ...(explicitBaseRef ? { baseRef: explicitBaseRef } : {}),
      config: { ...config, customPrompt: config.customPrompt?.trim() || undefined },
    });
    if (explicitBaseRef) {
      writeRememberedBranchBase(workspacePath, explicitBaseRef);
    }
    onOpenChange(false);
  }, [baseRef, config, onConfirm, onOpenChange, sourceId, workspacePath]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md gap-0 overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="gap-2 px-6 py-5 pb-0">
          <DialogTitle className="text-lg font-medium text-foreground">
            {intl.formatMessage({ id: "git.actionMenu.review.dialog.title" })}
          </DialogTitle>
          <DialogDescription className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "git.actionMenu.review.dialog.description" })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 px-6 py-5">
          <section>
            <p className="mb-1.5 text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "git.actionMenu.review.dialog.scopeLabel" })}
            </p>
            <div
              role="radiogroup"
              aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.scopeLabel" })}
            >
              <ScopeOptionRow
                selected
                label={intl.formatMessage({ id: "git.actionMenu.review.dialog.scopeRepo" })}
                onSelect={() => undefined}
              />
            </div>
          </section>

          <section>
            <p className="mb-1.5 text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "git.actionMenu.review.dialog.sourceLabel" })}
            </p>
            <div
              role="radiogroup"
              aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.sourceLabel" })}
            >
              {sourceOptions.map((option) => (
                <ScopeOptionRow
                  key={option.sourceId}
                  selected={sourceId === option.sourceId}
                  disabled={option.disabled}
                  label={option.label}
                  detail={option.detail}
                  onSelect={() => setSourceId(option.sourceId)}
                />
              ))}
            </div>
            {/* 基准选择器：选中「分支差异」后才出现（spec §4「基准可选」）；候选未就绪时不渲染。 */}
            {sourceId === "branch-comparison" && baseOptions.length > 0 ? (
              <div className="pl-6 pt-1">
                <ConfigRow
                  label={intl.formatMessage({ id: "git.actionMenu.review.source.baseLabel" })}
                >
                  <select
                    className={selectClass}
                    value={baseRef}
                    onChange={(event) => setBaseRef(event.target.value)}
                    aria-label={intl.formatMessage({
                      id: "git.actionMenu.review.source.baseLabel",
                    })}
                  >
                    {baseOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </ConfigRow>
              </div>
            ) : null}
          </section>

          <section className="space-y-2">
            <p className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "git.actionMenu.review.dialog.configLabel" })}
            </p>
            <ConfigRow
              label={intl.formatMessage({ id: "git.actionMenu.review.dialog.workflow" })}
              hint={
                runOptions.loading
                  ? intl.formatMessage({ id: "git.actionMenu.review.dialog.optionsLoading" })
                  : undefined
              }
            >
              <select
                className={selectClass}
                value={config.workflow}
                onChange={(event) => updateConfig({ ...config, workflow: event.target.value })}
                aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.workflow" })}
              >
                <option value="review">
                  {intl.formatMessage({ id: "git.actionMenu.review.dialog.workflowBuiltin" })}
                </option>
                {runOptions.workflows.map((option) => (
                  <option key={`wf:${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </ConfigRow>
            <ConfigRow
              label={intl.formatMessage({ id: "git.actionMenu.review.dialog.skill" })}
              hint={intl.formatMessage({ id: "git.actionMenu.review.dialog.skillHint" })}
            >
              <select
                className={selectClass}
                value={config.skill ?? ""}
                onChange={(event) =>
                  updateConfig({
                    ...config,
                    ...(event.target.value ? { skill: event.target.value } : { skill: undefined }),
                  })
                }
                aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.skill" })}
              >
                <option value="">
                  {intl.formatMessage({ id: "git.actionMenu.review.dialog.skillNone" })}
                </option>
                {runOptions.skills.map((option) => (
                  <option key={`skill:${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </ConfigRow>
            <ConfigRow
              label={intl.formatMessage({ id: "git.actionMenu.review.dialog.acp" })}
              hint={intl.formatMessage({ id: "git.actionMenu.review.dialog.acpHint" })}
            >
              <select
                className={selectClass}
                value={config.acp ?? ""}
                onChange={(event) =>
                  updateConfig({
                    ...config,
                    ...(event.target.value ? { acp: event.target.value } : { acp: undefined }),
                  })
                }
                aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.acp" })}
              >
                <option value="">
                  {intl.formatMessage({ id: "git.actionMenu.review.dialog.acpBuiltin" })}
                </option>
                {runOptions.acp.map((option) => (
                  <option key={`acp:${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </ConfigRow>
            <div>
              <textarea
                className="min-h-16 w-full rounded-lg border border-border bg-background p-2 text-ui-base text-foreground outline-none"
                placeholder={intl.formatMessage({
                  id: "git.actionMenu.review.dialog.customPromptPlaceholder",
                })}
                value={config.customPrompt ?? ""}
                onChange={(event) => updateConfig({ ...config, customPrompt: event.target.value })}
                aria-label={intl.formatMessage({ id: "git.actionMenu.review.dialog.customPrompt" })}
              />
              <div className="mt-1 text-ui-xs text-foreground-subtlest">
                {intl.formatMessage({ id: "git.actionMenu.review.dialog.configHint" })}
              </div>
            </div>
          </section>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/50 px-6 py-4">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 min-w-0 px-4"
            onClick={() => onOpenChange(false)}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 min-w-0 px-4"
            disabled={!reviewScopeService}
            onClick={handleConfirm}
          >
            {intl.formatMessage({ id: "git.actionMenu.review.dialog.confirm" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
