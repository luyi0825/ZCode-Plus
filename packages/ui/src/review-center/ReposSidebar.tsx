// 仓库 tab 左列（docs/git/code-review-menu-design.md §3.1，v7）：搜索 / 只看标星 /
// 手动分组折叠 + 外部评审记录。从 ReviewCenterPage 拆出（v7：原文件超行数上限）。
// 过滤与分组纯函数随组件走；数据与动作由页面注入。
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { RepoCard } from "./ReviewCenterLists.js";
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
  onEditConfig,
  onRemoveRepo,
  onOpenExternalRecord,
}: ReposSidebarProps) {
  const { intl } = useZCodeIntl();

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
   * v7 §3.1：仓库左列按手动分组折叠渲染——自定义组在前（store.groups 顺序），
   * 未分组段垫底不折叠；搜索 / 只看标星跨组命中（作用于全量后归组）。
   */
  function groupedRepoSections(): Array<{ name: string | null; items: ReviewRepoGroup[] }> {
    const list = reposList();
    const sections: Array<{ name: string | null; items: ReviewRepoGroup[] }> = [];
    for (const name of repoGroupStore.groups) {
      const items = list.filter((group) => repoGroupStore.assignment[group.key] === name);
      if (items.length > 0) {
        sections.push({ name, items });
      }
    }
    const ungrouped = list.filter((group) => repoGroupStore.assignment[group.key] === undefined);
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
      {reposList().length === 0 ? (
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
                    onStar={() => onToggleStarRepo(group.key)}
                    onSelect={() => onSelectRepo(group.key)}
                    onEditConfig={() => onEditConfig(group)}
                    onRemoveRepo={
                      group.kind === "remote" && group.identity ? () => onRemoveRepo(group) : undefined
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
    </>
  );
}
