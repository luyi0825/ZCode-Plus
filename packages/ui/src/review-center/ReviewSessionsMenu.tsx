import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/components/lib/utils.js";
import type { ReviewRecord } from "./contract.js";

/**
 * 左列顶部「CR 会话」总览（§3.1 SESSLIST-01）：评审中 n / 共 m，点开列出全部 CR 会话并可直接跳转。
 * 清单 = 评审记录（一条记录 = 一次 CR 会话）；运行态沿用 runningSessionIds 同一事实源，不新增状态。
 */
export function ReviewSessionsMenu({
  records,
  runningSessionIds,
  onJumpSession,
}: {
  records: ReviewRecord[];
  runningSessionIds: ReadonlySet<string>;
  onJumpSession: (sessionId: string) => void;
}) {
  const runningCount = useMemo(
    () => records.filter((record) => runningSessionIds.has(record.sessionId)).length,
    [records, runningSessionIds],
  );
  // 运行中的排前面，组内按发起时间倒序。
  const sessions = useMemo(
    () =>
      [...records].sort(
        (a, b) =>
          Number(runningSessionIds.has(b.sessionId)) - Number(runningSessionIds.has(a.sessionId)) ||
          b.createdAt - a.createdAt,
      ),
    [records, runningSessionIds],
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-between"
          data-testid="review-center-sessions-menu"
        >
          <span>CR 会话</span>
          <span className="flex items-center gap-1 text-ui-xs text-foreground-subtle">
            评审中 {runningCount} / 共 {records.length}
            <ChevronDown className="size-3.5" />
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        {sessions.length === 0 ? (
          <p className="px-2 py-1.5 text-ui-xs text-foreground-subtle">还没有 CR 会话</p>
        ) : (
          sessions.map((record) => {
            const running = runningSessionIds.has(record.sessionId);
            return (
              <DropdownMenuItem
                key={record.reviewId}
                className="flex-col items-start gap-0.5"
                onSelect={() => onJumpSession(record.sessionId)}
              >
                <span className="flex w-full items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={record.title}>
                    {record.title ?? "评审记录"}
                  </span>
                  <span
                    className={cn(
                      "flex-none text-ui-xs",
                      running ? "text-blue-500" : "text-foreground-subtlest",
                    )}
                  >
                    {running ? "评审中" : "已结束"} ↗
                  </span>
                </span>
                <span className="w-full truncate text-ui-xs text-foreground-subtlest">
                  {record.subtitle ? `${record.subtitle} · ` : ""}
                  {new Date(record.createdAt).toLocaleString()}
                </span>
              </DropdownMenuItem>
            );
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
