// 会话 tab 的左列（docs/git/code-review-menu-design.md §3.1c，v7）。
// 只收录 origin=session 的记录（会话内 Git 中心发起）；按宿主会话分组。
// 纯展示组件：数据与选中动作由页面注入。
import { cn } from "@/components/lib/utils.js";
import { countFindings } from "./reviewCenterModel.js";
import type { ReviewRecord } from "./contract.js";

/** 会话发起的记录按宿主会话分组（§3.1c：宿主会话归档 / 删除时记录已被联动清理，
 *  正常情况下宿主都在；找不到宿主信息的记录仍按 id 分组展示，不丢）。 */
export interface SessionRecordGroup {
  originSessionId: string;
  records: ReviewRecord[];
}

export function groupSessionRecords(records: ReviewRecord[]): SessionRecordGroup[] {
  const groups = new Map<string, ReviewRecord[]>();
  for (const record of records) {
    if (record.origin !== "session" || !record.originSessionId) continue;
    const existing = groups.get(record.originSessionId);
    if (existing) {
      existing.push(record);
    } else {
      groups.set(record.originSessionId, [record]);
    }
  }
  return [...groups.entries()]
    .map(([originSessionId, list]) => ({
      originSessionId,
      records: [...list].sort((a, b) => b.createdAt - a.createdAt),
    }))
    .sort((a, b) => (b.records[0]?.createdAt ?? 0) - (a.records[0]?.createdAt ?? 0));
}

export function SessionSidebar({
  groups,
  selectedRecordId,
  runningSessionIds,
  onSelectRecord,
}: {
  groups: SessionRecordGroup[];
  selectedRecordId: string | null;
  runningSessionIds?: ReadonlySet<string>;
  onSelectRecord: (record: ReviewRecord) => void;
}) {
  if (groups.length === 0) {
    return (
      <p className="px-2 py-3 text-xs text-foreground-subtle">
        暂无会话发起的评审。会话状态行的 Git 中心发起的 CR 会归到这里；
        审查中心菜单发起的评审挂在仓库 / worktree 对象下，不进本视图。
      </p>
    );
  }
  return (
    <>
      {groups.map((group) => {
        const running = group.records.some((record) =>
          runningSessionIds?.has(record.sessionId),
        );
        return (
          <div key={group.originSessionId} className="mb-2">
            <div className="flex items-center gap-1 px-2 py-1 text-[10px] text-foreground-subtlest">
              <span className="min-w-0 flex-1 truncate font-mono">
                会话 {group.originSessionId.slice(0, 8)}
              </span>
              <span className="flex-none">
                {group.records.length} 次评审{running ? " · 评审中" : ""}
              </span>
            </div>
            {group.records.map((record) => {
              const counts = countFindings(record.findings);
              const selected = record.reviewId === selectedRecordId;
              return (
                <button
                  key={record.reviewId}
                  type="button"
                  className={cn(
                    "mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left",
                    selected ? "bg-selected" : "hover:bg-hover",
                  )}
                  onClick={() => onSelectRecord(record)}
                >
                  <span className="w-full truncate text-xs font-medium text-foreground">
                    {record.title ?? record.subtitle ?? "评审"}
                  </span>
                  <span className="w-full truncate text-ui-xs text-foreground-subtle">
                    {record.subtitle ?? "本地变更"}
                  </span>
                  <span className="w-full text-ui-xs text-foreground-subtlest">
                    {new Date(record.createdAt).toLocaleString()} · 问题 {counts.total}（未解决{" "}
                    {counts.unresolved} / 已解决 {counts.fixed + counts.closed}）
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
