// 会话 tab（docs/git/code-review-menu-design.md §3.1c，v7.2 项目优先导航）。
// 只收录 origin=session 的记录（会话内 Git 中心发起）；左列按「会话项目」归组（项目卡），
// 点项目右列显示该项目的记录卡列表（宿主会话标题 + 跳转原会话 + 评审中跳转）。
// 纯展示组件：数据与选中动作由页面注入（分组函数纯函数随组件走）。
import { cn } from "@/components/lib/utils.js";
import { countFindings } from "./reviewCenterModel.js";
import type { ReviewRecord } from "./contract.js";

/** 项目候选形状（页面从 projectService.readProjects 投影，避免本层碰服务）。 */
export interface SessionProjectCandidate {
  name: string;
  rootPaths: string[];
}

/** SESSPROJ-01 回退段名：记录没有 sessionProject 且仓库推导不出时的归组。 */
export const SESSION_PROJECT_FALLBACK = "其他";

/**
 * 记录的会话项目：发起时显式选择（sessionProject）优先；旧记录回退按仓库归属项目推导
 * （记录首个仓库 workspacePath 命中项目 root），推导不出归「其他」。不猜相近项目。
 */
export function sessionProjectOf(
  record: ReviewRecord,
  projects: SessionProjectCandidate[],
): string {
  if (record.sessionProject) {
    return record.sessionProject;
  }
  const workspacePath = record.repos[0]?.workspacePath;
  if (workspacePath) {
    const normalize = (value: string) => value.replace(/[\\/]+$/, "").toLowerCase();
    const target = normalize(workspacePath);
    const hit = projects.find((project) =>
      project.rootPaths.some((rootPath) => normalize(rootPath) === target),
    );
    if (hit) {
      return hit.name;
    }
  }
  return SESSION_PROJECT_FALLBACK;
}

/** 会话发起的记录按会话项目分组（组内按创建时间倒序；组间按最新记录时间倒序）。 */
export interface SessionRecordProjectGroup {
  project: string;
  records: ReviewRecord[];
}

export function groupSessionRecordsByProject(
  records: ReviewRecord[],
  projects: SessionProjectCandidate[],
): SessionRecordProjectGroup[] {
  const groups = new Map<string, ReviewRecord[]>();
  for (const record of records) {
    if (record.origin !== "session" || !record.originSessionId) continue;
    const project = sessionProjectOf(record, projects);
    const existing = groups.get(project);
    if (existing) {
      existing.push(record);
    } else {
      groups.set(project, [record]);
    }
  }
  return [...groups.entries()]
    .map(([project, list]) => ({
      project,
      records: [...list].sort((a, b) => b.createdAt - a.createdAt),
    }))
    .sort((a, b) => (b.records[0]?.createdAt ?? 0) - (a.records[0]?.createdAt ?? 0));
}

/** 左列（PROJNAV-02）：只放项目卡；点项目由页面切右列记录列表。 */
export function SessionProjectSidebar({
  groups,
  selectedProject,
  onSelectProject,
}: {
  groups: SessionRecordProjectGroup[];
  selectedProject: string | null;
  onSelectProject: (project: string) => void;
}) {
  if (groups.length === 0) {
    return (
      <div className="px-2 py-3">
        <p className="text-ui-base text-foreground-subtle">暂无会话发起的评审</p>
        <p className="mt-1 text-ui-xs text-foreground-subtlest">
          会话里发起的 CR 会归到这里；从审查中心菜单发起的评审挂在仓库 / worktree 下。
        </p>
      </div>
    );
  }
  return (
    <>
      <div className="mb-2 px-1 text-ui-xs text-foreground-subtlest">项目 · {groups.length}</div>
      {groups.map((group) => (
        <button
          key={group.project}
          type="button"
          className={cn(
            // 列表行卡片与左列仓库卡同一形态（rounded-xl；选中用 bg-selected）。
            "mb-1 flex w-full items-center gap-1.5 rounded-xl border px-2.5 py-2 text-left",
            selectedProject === group.project
              ? "border-border bg-selected"
              : "border-transparent hover:bg-hover",
          )}
          onClick={() => onSelectProject(group.project)}
        >
          <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
            {group.project}
          </span>
          <span className="flex-none text-ui-xs text-foreground-subtlest">
            {group.records.length} 次评审
          </span>
        </button>
      ))}
    </>
  );
}

/** 右列项目内容页（PROJNAV-02）：该项目的会话记录卡（跳转原会话 + 评审中跳转 + 删除）。 */
export function SessionProjectRecordList({
  project,
  records,
  runningSessionIds,
  onSelectRecord,
  onJumpSession,
  onDeleteRecord,
}: {
  project: string;
  records: ReviewRecord[];
  runningSessionIds?: ReadonlySet<string>;
  onSelectRecord: (record: ReviewRecord) => void;
  onJumpSession: (sessionId: string) => void;
  /** 删除这条记录（2026-12-07：此前会话记录没有任何删除入口）；页面负责二次确认。 */
  onDeleteRecord?: (record: ReviewRecord) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="text-ui-lg font-medium text-foreground">{project}</h2>
        <span className="rounded bg-background-secondary px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
          自动归集
        </span>
      </div>
      <div className="mb-3 text-ui-xs text-foreground-subtlest">
        会话内 Git 中心发起的 CR 自动归到宿主会话所属项目，无需添加链接。
      </div>
      {records.map((record) => {
        const counts = countFindings(record.findings);
        const running = runningSessionIds?.has(record.sessionId) ?? false;
        return (
          <div
            key={record.reviewId}
            role="button"
            tabIndex={0}
            className="mb-1.5 cursor-pointer rounded-xl border border-border px-3 py-2 hover:bg-hover"
            onClick={() => onSelectRecord(record)}
            onKeyDown={(event) => {
              if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                onSelectRecord(record);
              }
            }}
          >
            <div className="flex items-center gap-2">
              <span
                className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground"
                title={record.subtitle ?? record.title ?? undefined}
              >
                {record.subtitle ?? record.title ?? "会话评审"}
              </span>
              {running ? (
                <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-blue-500">
                  评审中
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 truncate text-ui-xs text-foreground-subtle" title={record.title}>
              {record.title ?? "评审记录"}
            </div>
            <div className="mt-1 flex items-center gap-2 text-ui-xs text-foreground-subtlest">
              <span>
                问题 {counts.total}（未解决 {counts.unresolved}）·{" "}
                {new Date(record.createdAt).toLocaleString()}
              </span>
              <span className="flex-1" />
              {/* SESSJUMP-01：跳回发起这次评审的宿主会话（记录的 originSessionId）。 */}
              {record.originSessionId ? (
                <button
                  type="button"
                  className="flex-none rounded border border-border px-1.5 py-0.5 text-ui-xs text-foreground-subtle hover:text-foreground"
                  title="切换到发起这次评审的宿主会话"
                  onClick={(event) => {
                    event.stopPropagation();
                    onJumpSession(record.originSessionId as string);
                  }}
                >
                  ↗ 跳转原会话
                </button>
              ) : null}
              {onDeleteRecord ? (
                <button
                  type="button"
                  className="flex-none rounded border border-border px-1.5 py-0.5 text-ui-xs text-foreground-subtle hover:border-destructive/50 hover:text-destructive"
                  title="删除这条评审记录（不可恢复）"
                  aria-label="删除记录"
                  onClick={(event) => {
                    event.stopPropagation();
                    onDeleteRecord(record);
                  }}
                >
                  删除
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
