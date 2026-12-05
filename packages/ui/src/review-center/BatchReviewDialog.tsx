// 批量 CR 弹窗（docs/git/code-review-menu-design.md §3.1，v7.2 BATCHCR-01~03）。
// 跨仓库多选：按仓库分组展示所有仓库的开放 MR，组头折叠 + 实时计数 + 组内全选，
// 搜索命中组自动展开、无命中组隐藏；勾选状态在搜索 / 收起时保留。
// 配置区 = 会话项目（必选）+ 工作流 / 技能 / ACP / 模型 + 思考程度（同一候选事实源）。
// 确认后由页面逐 MR 独立发起（每个 MR 一条记录一个会话，结果写回各自 MR）。
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import type { PullRequestSummary, ReviewRecord } from "./contract.js";
import { useReviewModelOptions } from "./ReviewStartDialog.js";
// 候选事实源 2026-12-03 下沉到 git-action-menu（Git 中心评审弹窗同源，§3.2）。
import { useReviewRunOptions } from "@/git-action-menu/index.js";
import type { CrConfig } from "./contract.js";

/** 弹窗可选择的 MR（按仓库分组的投影；未加载的仓库 MR 列表为空 + loaded=false）。 */
export interface BatchMrGroup {
  repoKey: string;
  repoName: string;
  mrs: PullRequestSummary[];
  /** MR 列表是否已加载（LAZY-01：未加载不自动拉取，行内给 [加载] 按钮由页面触发）。 */
  loaded: boolean;
  loading?: boolean;
}

export interface BatchReviewConfirmResult {
  /** 选中 MR：repoKey + ref（逐 MR 独立发起的输入）。 */
  picks: Array<{ repoKey: string; ref: PullRequestSummary["ref"] }>;
  config: CrConfig;
  sessionProject: string;
}

const selectClass =
  "h-7 rounded-md border border-border bg-background px-2 text-ui-base text-foreground outline-none";

export function BatchReviewDialog({
  open,
  groups,
  records,
  runningSessionIds,
  sessionProjects,
  defaultSessionProject,
  workspacePath,
  pending,
  loadingMrRepoKey,
  onConfirm,
  onClose,
  onLoadRepoMrs,
}: {
  open: boolean;
  groups: BatchMrGroup[];
  records: ReviewRecord[];
  /** 运行中的评审会话 id（RUN-01：命中 MR 禁选 + 标「评审中」）。 */
  runningSessionIds?: ReadonlySet<string>;
  /** v7.2 SESSPROJ-01：会话项目候选（本地项目名）与缺省归属。 */
  sessionProjects: Array<{ name: string }>;
  defaultSessionProject: string;
  workspacePath: string;
  /** 逐 MR 发起进行中：确认按钮 pending（防重复发起）。 */
  pending: boolean;
  /** 页面正在按需加载的仓库 key（组头转圈）。 */
  loadingMrRepoKey?: string | null;
  onConfirm: (result: BatchReviewConfirmResult) => void;
  onClose: () => void;
  /** 未加载仓库的 [加载]（点谁加载谁，不自动批量拉取）。 */
  onLoadRepoMrs: (repoKey: string) => void;
}) {
  const runOptions = useReviewRunOptions(open, workspacePath);
  const [config, setConfig] = useState<CrConfig>({ workflow: "review" });
  const [query, setQuery] = useState("");
  // 折叠状态（组名 → bool）；收起不清空勾选（BATCHCR-02）。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // 勾选状态：`${repoKey}#${number}` → bool；搜索/收起重渲染不丢。
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const SESSION_PROJECT_FALLBACK = "其他";
  const sessionProjectNames = useMemo(
    () => sessionProjects.map((project) => project.name),
    [sessionProjects],
  );
  const [sessionProject, setSessionProject] = useState(defaultSessionProject);
  const { modelOptions, thoughtOptions, modelHint } = useReviewModelOptions(
    workspacePath,
    config.acp || undefined,
  );
  // 重开时重置选择与查询（弹层关闭期间状态不残留；勾选/折叠/配置均回到初始）。
  useEffect(() => {
    if (!open) {
      return;
    }
    setQuery("");
    setChecked({});
    setCollapsed({});
    setConfig({ workflow: "review" });
    setSessionProject(defaultSessionProject);
  }, [open, defaultSessionProject]);
  if (!open) {
    return null;
  }

  const mrKey = (repoKey: string, ref: PullRequestSummary["ref"]) =>
    `${repoKey}#${ref.number}`;

  /** MR 运行中判断（跨归属不取首条：该 MR 任一记录会话在跑都算，RUN-01）。 */
  const runningSessionOfMr = (ref: PullRequestSummary["ref"]): string | null => {
    const hit = records.find(
      (record) =>
        record.target.source.kind === "pull-request" &&
        record.target.source.ref.owner === ref.owner &&
        record.target.source.ref.repo === ref.repo &&
        record.target.source.ref.number === ref.number &&
        runningSessionIds?.has(record.sessionId),
    );
    return hit?.sessionId ?? null;
  };

  const checkedCount = Object.values(checked).filter(Boolean).length;

  const toggleMr = (key: string) => {
    setChecked((current) => ({ ...current, [key]: !current[key] }));
  };

  const toggleGroupCollapse = (repoKey: string) => {
    setCollapsed((current) => ({ ...current, [repoKey]: !current[repoKey] }));
  };

  /** 组内全选/全不选（跳过运行中禁选项）；已在选 = 全不选语义（与原型一致）。 */
  const toggleGroupAll = (group: BatchMrGroup) => {
    const selectable = group.mrs.filter((mr) => !runningSessionOfMr(mr.ref));
    const keys = selectable.map((mr) => mrKey(group.repoKey, mr.ref));
    const allChecked = keys.length > 0 && keys.every((key) => checked[key]);
    setChecked((current) => {
      const next = { ...current };
      for (const key of keys) {
        next[key] = !allChecked;
      }
      return next;
    });
  };

  const handleConfirm = () => {
    const picks = groups
      .flatMap((group) =>
        group.mrs.map((mr) => ({ group, mr, key: mrKey(group.repoKey, mr.ref) })),
      )
      .filter(({ key }) => checked[key])
      .map(({ group, mr }) => ({ repoKey: group.repoKey, ref: mr.ref }));
    onConfirm({
      picks,
      config: { ...config, customPrompt: config.customPrompt?.trim() || undefined },
      sessionProject: (sessionProjectNames as string[]).includes(sessionProject)
        ? sessionProject
        : SESSION_PROJECT_FALLBACK,
    });
  };

  const q = query.trim().toLowerCase();

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-border bg-background p-5">
        <h2 className="flex-none text-lg font-medium text-foreground">批量 CR</h2>
        <div className="mt-1 flex-none text-ui-base text-foreground-subtle">
          勾选要一起评审的 MR（跨仓库）· 确认后每个 MR 独立开评审会话，结果写回各自 MR
        </div>

        <input
          className="mt-3 h-8 w-full flex-none rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
          placeholder="搜索仓库名 / MR 标题 / 编号…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="搜索批量 CR 的 MR"
        />

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-xl border border-border/60 p-2">
          {groups.map((group) => {
            const repoMatch = Boolean(q) && group.repoName.toLowerCase().includes(q);
            const rows = group.mrs
              .map((mr) => ({
                mr,
                key: mrKey(group.repoKey, mr.ref),
                runningSessionId: runningSessionOfMr(mr.ref),
              }))
              .filter(({ mr }) => !q || repoMatch || mr.title.toLowerCase().includes(q) || String(mr.ref.number).includes(q));
            // 搜索无命中的组整组隐藏；未搜索时折叠状态生效（BATCHCR-02）。
            const groupHidden = Boolean(q) && rows.length === 0;
            if (groupHidden) {
              return null;
            }
            const expanded = Boolean(q) || !collapsed[group.repoKey];
            const selectedInGroup = rows.filter(({ key }) => checked[key]).length;
            return (
              <div key={group.repoKey} className="mb-2">
                <div className="flex items-center gap-2 rounded-md bg-background-secondary px-2 py-1.5">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={`收起或展开 ${group.repoName}`}
                    className="flex-none text-ui-xs text-foreground-subtle hover:text-foreground"
                    onClick={() => toggleGroupCollapse(group.repoKey)}
                  >
                    {expanded ? "▾" : "▸"}
                  </button>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={group.repoName}>
                    {group.repoName}
                  </span>
                  <span className="flex-none text-[10px] text-foreground-subtlest">
                    {selectedInGroup > 0
                      ? `已选 ${selectedInGroup}/${rows.length}`
                      : `${group.mrs.length} 个 MR`}
                  </span>
                  {group.loaded ? (
                    <button
                      type="button"
                      className="flex-none rounded border border-border px-1.5 text-[10px] text-foreground-subtle hover:text-foreground"
                      onClick={() => toggleGroupAll(group)}
                    >
                      {rows.length > 0 &&
                      rows.every(({ key }) => checked[key]) &&
                      rows.some(({ mr }) => !runningSessionOfMr(mr.ref))
                        ? "全不选"
                        : "全选"}
                    </button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 flex-none px-1.5 text-[10px]"
                      disabled={Boolean(loadingMrRepoKey)}
                      onClick={() => onLoadRepoMrs(group.repoKey)}
                    >
                      {group.loading || loadingMrRepoKey === group.repoKey ? "加载中…" : "加载 MR"}
                    </Button>
                  )}
                </div>
                {expanded ? (
                  <div className="pl-4 pt-1">
                    {group.loaded && rows.length === 0 ? (
                      <p className="py-1 text-ui-xs text-foreground-subtlest">无匹配 MR</p>
                    ) : null}
                    {!group.loaded && !group.loading ? (
                      <p className="py-1 text-ui-xs text-foreground-subtlest">
                        MR 列表未加载 · 点「加载 MR」后可选择（LAZY-01：不自动批量拉取）
                      </p>
                    ) : null}
                    {rows.map(({ mr, key, runningSessionId }) => (
                      <label
                        key={key}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-ui-base text-foreground hover:bg-menu-hover",
                          runningSessionId && "cursor-default opacity-60",
                        )}
                      >
                        <input
                          type="checkbox"
                          className="size-3.5"
                          disabled={Boolean(runningSessionId)}
                          checked={Boolean(checked[key])}
                          onChange={() => toggleMr(key)}
                          aria-label={`选择 ${group.repoName} #${mr.ref.number}`}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          <span className="font-mono text-ui-xs text-foreground-subtle">
                            #{mr.ref.number}
                          </span>{" "}
                          {mr.title}
                          {runningSessionId ? (
                            <span className="ml-1.5 rounded bg-background-secondary px-1 text-[10px] text-blue-500">
                              评审中
                            </span>
                          ) : null}
                        </span>
                        <span className="flex-none text-[10px] text-foreground-subtlest">
                          {mr.additions > 0 ? `+${mr.additions}` : ""}{" "}
                          {mr.deletions > 0 ? `−${mr.deletions}` : ""}
                        </span>
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          {groups.every((group) => group.mrs.length === 0 && group.loaded) ? (
            <p className="px-2 py-4 text-center text-ui-xs text-foreground-subtle">
              所有仓库都没有开放 MR。
            </p>
          ) : null}
        </div>

        <div className="mt-3 flex-none">
          <div className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2">
            <span className="w-16 flex-none text-ui-base text-foreground-subtle">会话项目</span>
            <select
              className={selectClass}
              value={
                (sessionProjectNames as string[]).includes(sessionProject)
                  ? sessionProject
                  : SESSION_PROJECT_FALLBACK
              }
              onChange={(event) => setSessionProject(event.target.value)}
              aria-label="批量会话项目"
            >
              {(sessionProjectNames as string[]).map((name) => (
                <option key={`batch-proj:${name}`} value={name}>
                  {name}
                </option>
              ))}
              <option value={SESSION_PROJECT_FALLBACK}>其他</option>
            </select>
            <span className="ml-auto flex-none text-ui-xs text-foreground-subtlest">
              新会话归属的项目
            </span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-2">
              <span className="w-16 flex-none text-ui-base text-foreground-subtle">工作流</span>
              <select
                className={cn(selectClass, "min-w-0 flex-1")}
                value={config.workflow}
                onChange={(event) => setConfig({ ...config, workflow: event.target.value })}
                aria-label="批量评审工作流"
              >
                <option value="review">内置默认（review）</option>
                {runOptions.workflows.map((option) => (
                  <option key={`batch-wf:${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-2">
              <span className="w-16 flex-none text-ui-base text-foreground-subtle">技能</span>
              <select
                className={cn(selectClass, "min-w-0 flex-1")}
                value={config.skill ?? ""}
                onChange={(event) =>
                  setConfig({
                    ...config,
                    ...(event.target.value ? { skill: event.target.value } : { skill: undefined }),
                  })
                }
                aria-label="批量评审技能"
              >
                <option value="">不使用</option>
                {runOptions.skills.map((option) => (
                  <option key={`batch-skill:${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-2">
              <span className="w-16 flex-none text-ui-base text-foreground-subtle">ACP</span>
              <select
                className={cn(selectClass, "min-w-0 flex-1")}
                value={config.acp ?? ""}
                onChange={(event) =>
                  setConfig({
                    ...config,
                    ...(event.target.value ? { acp: event.target.value } : { acp: undefined }),
                    model: undefined,
                    thinking: undefined,
                  })
                }
                aria-label="批量 ACP 后端"
              >
                <option value="">内置 Agent</option>
                {runOptions.acp.map((option) => (
                  <option key={`batch-acp:${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-2">
              <span className="w-16 flex-none text-ui-base text-foreground-subtle">模型</span>
              <select
                className={cn(selectClass, "min-w-0 flex-1")}
                value={config.model ?? ""}
                onChange={(event) =>
                  setConfig({
                    ...config,
                    ...(event.target.value ? { model: event.target.value } : { model: undefined }),
                  })
                }
                aria-label="批量会话模型"
              >
                <option value="">{config.acp ? "Agent 默认模型" : "默认模型"}</option>
                {modelOptions.map((option) => (
                  <option key={`batch-model:${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-2">
              <span className="w-16 flex-none text-ui-base text-foreground-subtle">思考程度</span>
              <select
                className={cn(selectClass, "min-w-0 flex-1")}
                value={config.thinking ?? ""}
                onChange={(event) =>
                  setConfig({
                    ...config,
                    ...(event.target.value
                      ? { thinking: event.target.value }
                      : { thinking: undefined }),
                  })
                }
                aria-label="批量思考程度"
              >
                {thoughtOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center px-3 text-ui-xs text-foreground-subtlest">
              {modelHint} · 已选 {checkedCount} 个 MR
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-none items-center justify-end gap-2">
          <span className="flex-1 text-ui-xs text-foreground-subtlest">
            已选 {checkedCount} 个 MR
          </span>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            disabled={pending || checkedCount === 0}
            title={checkedCount === 0 ? "请先勾选 MR" : undefined}
            onClick={handleConfirm}
          >
            开始批量 CR（{checkedCount}）
          </Button>
        </div>
      </div>
    </div>
  );
}
