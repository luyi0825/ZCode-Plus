// 仓库 tab 左列（docs/git/code-review-menu-design.md §3.1，v7.2）：列表头（计数 + 新建分组
// + 添加仓库「+」）→ 搜索 / 只看标星 → 分组仓库卡（空组也显示，未分组段垫底）+ 外部评审记录。
// 从 ReviewCenterPage 拆出（v7：原文件超行数上限）。过滤与分组纯函数随组件走；数据与动作由页面注入。
import { useState } from "react";
import { FolderInput, FolderPlus, Plus } from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { RepoCard, ReviewNameDialog } from "./ReviewCenterLists.js";
import type { ReviewRecord } from "./contract.js";
import type { ReviewRepoGroup } from "./useReviewCenter.js";

interface ReposSidebarProps {
  repoGroups: ReviewRepoGroup[];
  records: ReviewRecord[];
  starredRepos: Record<string, boolean>;
  repoGroupStore: { groups: string[]; assignment: Record<string, string> };
  repoQuery: string;
  repoStarOnly: boolean;
  collapsedRepoGroups: Record<string, boolean>;
  selectedRepoKey: string | null;
  runningCountForGroup: (group: ReviewRepoGroup) => number;
  onRepoQuery: (value: string) => void;
  onRepoStarOnly: (value: boolean) => void;
  onToggleCollapsedGroup: (name: string) => void;
  onSelectRepo: (key: string) => void;
  onToggleStarRepo: (key: string) => void;
  onSetRepoGroup: (key: string, group: string | null) => void;
  /** v7.2：列表头「新建分组」（组创建入口之一，发现性问题裁决）；建组不归属任何仓库。 */
  onNewGroup: (name: string | null) => void;
  /** v7.2：卡片菜单内「＋新建分组…」——建组并把它归到该组。 */
  onNewGroupFor: (key: string, name: string | null) => void;
  /** v7.2 ADDREPO-01：打开添加仓库弹层（纯加仓库）。 */
  onAddRepo: () => void;
  /** 2026-12-04：打开「从项目导入」弹层（扫描关联目录勾选批量添加）。 */
  onImportRepos: () => void;
  onEditConfig: (group: ReviewRepoGroup) => void;
  onRemoveRepo: (group: ReviewRepoGroup) => void;
  onOpenExternalRecord: (record: ReviewRecord) => void;
}

export function ReposSidebar({
  repoGroups,
  records,
  starredRepos,
  repoGroupStore,
  repoQuery,
  repoStarOnly,
  collapsedRepoGroups,
  selectedRepoKey,
  runningCountForGroup,
  onRepoQuery,
  onRepoStarOnly,
  onToggleCollapsedGroup,
  onSelectRepo,
  onToggleStarRepo,
  onSetRepoGroup,
  onNewGroup,
  onNewGroupFor,
  onAddRepo,
  onImportRepos,
  onEditConfig,
  onRemoveRepo,
  onOpenExternalRecord,
}: ReposSidebarProps) {
  const { intl } = useZCodeIntl();

  // 新建分组输入弹窗（替代 window.prompt：Electron renderer 禁用 prompt，调用即失败
  // 表现为点击无反应）。mode=create 建空组归列表头；mode=assign 建组并把仓库归进去。
  const [groupDialog, setGroupDialog] = useState<{
    mode: "create" | "assign";
    repoKey?: string;
  } | null>(null);

  function submitGroupDialog(name: string | null) {
    if (name && groupDialog) {
      if (groupDialog.mode === "create") {
        onNewGroup(name);
      } else if (groupDialog.repoKey) {
        onNewGroupFor(groupDialog.repoKey, name);
      }
    }
    setGroupDialog(null);
  }

  function reposList(): ReviewRepoGroup[] {
    const query = repoQuery.trim().toLowerCase();
    const list = repoGroups.filter(
      (group) =>
        (!query ||
          group.name.toLowerCase().includes(query) ||
          group.path.toLowerCase().includes(query)) &&
        (!repoStarOnly || starredRepos[group.key]),
    );
    return [...list].sort(
      (a, b) => Number(Boolean(starredRepos[b.key])) - Number(Boolean(starredRepos[a.key])),
    );
  }

  /**
   * v7.2 §3.1：仓库左列按手动分组折叠渲染——自定义组在前（store.groups 顺序，**空组也显示**
   * 组头 + 计数 0，分组创建后不静默消失），未分组段垫底（assignment 缺失或显式「未分组」都算）；
   * 搜索 / 只看标星跨组命中（作用于全量后归组）。
   */
  function groupedRepoSections(): Array<{ name: string | null; items: ReviewRepoGroup[] }> {
    const list = reposList();
    const groupOf = (group: ReviewRepoGroup) => repoGroupStore.assignment[group.key];
    const sections: Array<{ name: string | null; items: ReviewRepoGroup[] }> = repoGroupStore.groups.map(
      (name) => ({ name, items: list.filter((group) => groupOf(group) === name) }),
    );
    const ungrouped = list.filter((group) => (groupOf(group) ?? "未分组") === "未分组");
    if (ungrouped.length > 0) {
      sections.push({ name: null, items: ungrouped });
    }
    return sections;
  }

  function externalRecords(): ReviewRecord[] {
    return records.filter((record) => record.target.scope.kind === "external-repo");
  }

  return (
    <>
      <div className="mb-2 flex items-center gap-1 px-1">
        <span className="min-w-0 flex-1 truncate text-ui-xs text-foreground-subtle">
          仓库 · {repoGroups.length}
        </span>
        <button
          type="button"
          aria-label="新建分组"
          title="新建分组"
          className="flex h-6 w-6 flex-none items-center justify-center rounded text-foreground-subtlest hover:bg-hover hover:text-foreground"
          onClick={() => setGroupDialog({ mode: "create" })}
        >
          <FolderPlus className="size-4" />
        </button>
        <button
          type="button"
          aria-label="从项目导入"
          title="从项目导入（扫描关联目录批量添加）"
          data-testid="review-center-import-repos"
          className="flex h-6 w-6 flex-none items-center justify-center rounded text-foreground-subtlest hover:bg-hover hover:text-foreground"
          onClick={onImportRepos}
        >
          <FolderInput className="size-4" />
        </button>
        <button
          type="button"
          aria-label="添加仓库"
          title="添加仓库（粘贴仓库地址）"
          data-testid="review-center-add-repo"
          className="flex h-6 w-6 flex-none items-center justify-center rounded text-foreground-subtlest hover:bg-hover hover:text-foreground"
          onClick={onAddRepo}
        >
          <Plus className="size-4" />
        </button>
      </div>
      <input
        className="mb-2 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
        placeholder="搜索仓库名 / 路径…"
        value={repoQuery}
        onChange={(event) => onRepoQuery(event.target.value)}
        aria-label="搜索仓库"
      />
      <label className="mb-2 flex cursor-pointer items-center gap-2 px-2 text-ui-xs text-foreground-subtle">
        <input
          type="checkbox"
          className="size-3.5"
          checked={repoStarOnly}
          onChange={(event) => onRepoStarOnly(event.target.checked)}
        />
        只看标星
      </label>
      {reposList().length === 0 && repoGroupStore.groups.length === 0 ? (
        <p className="px-2 py-3 text-xs text-foreground-subtle">
          {intl.formatMessage({ id: "reviewCenter.emptyRepos" })}
        </p>
      ) : (
        groupedRepoSections().map((section) => (
          <div key={section.name ?? "__ungrouped__"} className="mb-1">
            {section.name ? (
              <button
                type="button"
                className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-left hover:bg-hover"
                aria-expanded={!collapsedRepoGroups[section.name]}
                onClick={() => onToggleCollapsedGroup(section.name!)}
              >
                <span className="flex-none text-ui-xs text-foreground-subtle">
                  {collapsedRepoGroups[section.name] ? "▸" : "▾"}
                </span>
                <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-foreground-subtle">
                  {section.name}
                </span>
                <span className="flex-none text-[10px] text-foreground-subtlest">
                  {section.items.length}
                </span>
              </button>
            ) : null}
            {collapsedRepoGroups[section.name ?? ""] ? null : (
              <div className={section.name ? "pl-1" : undefined}>
                {section.items.map((group) => (
                  <RepoCard
                    key={group.key}
                    group={group}
                    selected={group.key === selectedRepoKey}
                    starred={Boolean(starredRepos[group.key])}
                    runningCount={runningCountForGroup(group)}
                    groups={repoGroupStore.groups}
                    currentGroup={repoGroupStore.assignment[group.key] ?? null}
                    onSetGroup={(next) => onSetRepoGroup(group.key, next)}
                    onNewGroup={() => setGroupDialog({ mode: "assign", repoKey: group.key })}
                    onStar={() => onToggleStarRepo(group.key)}
                    onSelect={() => onSelectRepo(group.key)}
                    onEditConfig={() => onEditConfig(group)}
                    onRemoveRepo={
                      // 修复：合并卡（本地克隆 + 注册表条目同身份，§7.4）此前无删除入口——
                      // 纯远程卡必来自注册表，可直接移除；本地卡只有注册表条目并入在场
                      // （remotePath 徽章有值）才可移除，纯本地探测仓库没有注册条目可删。
                      group.identity && (group.kind === "remote" || group.remotePath)
                        ? () => onRemoveRepo(group)
                        : undefined
                    }
                  />
                ))}
              </div>
            )}
          </div>
        ))
      )}
      {externalRecords().length > 0 ? (
        <>
          <div className="mt-3 px-2 text-ui-xs text-foreground-subtlest">外部评审（链接）</div>
          {externalRecords().map((record) => (
            <button
              key={record.reviewId}
              type="button"
              className="mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-hover"
              onClick={() => onOpenExternalRecord(record)}
            >
              <span className="w-full truncate text-xs font-medium text-foreground">
                {record.title ?? "外部评审"}
              </span>
              <span className="w-full truncate text-ui-xs text-foreground-subtle">
                {record.subtitle ?? "外部链接只读评审"} · 问题 {record.findings.length}
              </span>
            </button>
          ))}
        </>
      ) : null}
      <ReviewNameDialog
        open={Boolean(groupDialog)}
        title={groupDialog?.mode === "assign" ? "新建分组并移入" : "新建分组"}
        placeholder="分组名（如：前端 / 服务 / 基础设施）"
        confirmText="创建"
        onSubmit={submitGroupDialog}
        onClose={() => setGroupDialog(null)}
      />
    </>
  );
}
