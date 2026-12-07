// 会话 tab 的单记录详情（docs/git/code-review-menu-design.md §3.1c，v7）。
// origin=session 的记录不进对象聚合（分账）：从记录 target 重建渲染对象，
// 动作（修复 / 忽略 / 状态）与对象详情同构。从 ReviewCenterPage 拆出（v7：原文件超行数上限）。
import { Button } from "@/components/ui/button.js";
import { ReviewObjectDetail } from "./ReviewObjectDetail.js";
import type { PullRequestComment, ReviewFinding, ReviewRecord } from "./contract.js";
import type { ReviewObject } from "./reviewCenterModel.js";

/** 会话 tab 记录 → 详情渲染对象（§3.1c：从 target 重建，repo/worktree 直接映射）。 */
export function sessionRecordObject(record: ReviewRecord): ReviewObject {
  const scope = record.target.scope;
  if (scope.kind === "worktree") {
    return {
      kind: "worktree",
      worktreePath: scope.worktreePath,
      baseRef: scope.baseRef,
      name: record.title ?? scope.worktreePath,
    };
  }
  const workspacePath = scope.kind === "repo" ? scope.workspacePath : "";
  return {
    kind: "local",
    repoRoot: scope.kind === "repo" ? scope.repoRoot : scope.repoRoot,
    workspacePath,
    name: record.title ?? "本地变更",
  };
}

interface SessionRecordDetailProps {
  record: ReviewRecord;
  selectedFindings: Record<string, boolean>;
  commentDrafts: Record<string, string>;
  onFixFindings: (findingIds: string[]) => void;
  onToggleFinding: (findingId: string) => void;
  onIssueFinding: (finding: ReviewFinding | null) => void;
  onIgnoreFinding: (findingId: string) => void;
  onToggleDisposition: (finding: ReviewFinding) => void;
  onOpenPlanFinding: (finding: ReviewFinding) => void;
  onCommentDraftChange: (findingId: string, text: string) => void;
  /** v7.2 SESSJUMP-01：跳到发起这次评审的宿主会话。 */
  onJumpOriginSession?: (sessionId: string) => void;
  /** 删除这条记录（2026-12-07：此前无删除入口）；页面负责二次确认。 */
  onDeleteRecord?: () => void;
  onBack: () => void;
}

export function SessionRecordDetail({
  record,
  selectedFindings,
  commentDrafts,
  onFixFindings,
  onToggleFinding,
  onIssueFinding,
  onIgnoreFinding,
  onToggleDisposition,
  onOpenPlanFinding,
  onCommentDraftChange,
  onJumpOriginSession,
  onDeleteRecord,
  onBack,
}: SessionRecordDetailProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" key={record.reviewId}>
      <div className="flex flex-none items-center gap-2 px-2 pt-2">
        <Button type="button" variant="ghost" size="sm" aria-label="返回" onClick={onBack}>
          ← 返回
        </Button>
        {record.originSessionId && onJumpOriginSession ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onJumpOriginSession(record.originSessionId as string)}
          >
            ↗ 跳转原会话
          </Button>
        ) : null}
        {record.sessionProject ? (
          <span className="text-ui-xs text-foreground-subtlest">
            会话项目：{record.sessionProject}
          </span>
        ) : null}
        {onDeleteRecord ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-destructive hover:text-destructive"
            onClick={onDeleteRecord}
          >
            删除记录
          </Button>
        ) : null}
      </div>
      <ReviewObjectDetail
        obj={sessionRecordObject(record)}
        records={[record]}
        findings={record.findings}
        comments={[] as PullRequestComment[]}
        commentFixes={{}}
        mrFiles={null}
        loadingRemote={false}
        canFix={Boolean(
          record.repos[0]?.workspacePath && record.target.scope.kind !== "external-repo",
        )}
        commentDrafts={commentDrafts}
        selectedFindings={selectedFindings}
        selectedComments={{}}
        onToggleFinding={onToggleFinding}
        onToggleComment={() => undefined}
        onOpenIssue={onIssueFinding}
        onFixFindings={onFixFindings}
        onPublishFindings={() => undefined}
        onIgnoreFinding={onIgnoreFinding}
        onToggleDisposition={onToggleDisposition}
        onOpenPlanFinding={onOpenPlanFinding}
        onOpenPlanComment={() => undefined}
        onFixComment={() => undefined}
        onFixComments={() => undefined}
        onReplyComment={() => undefined}
        onResolveComment={() => undefined}
        onCommentDraftChange={onCommentDraftChange}
      />
    </div>
  );
}
