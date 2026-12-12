// 详情里的状态占位块：远端内容三态 + 发现项空态三分。
// 从 ReviewObjectDetail 拆出（架构门禁 max-file-lines），行为不变。
import { Button } from "@/components/ui/button.js";

const blockClass = "px-2 py-10 text-center text-ui-base text-foreground-subtle";

/** 远端内容三态：加载中 / 拉取失败（可重试）/ 无内容——失败与空不共用一句话。 */
export function RemoteStateBlock({
  loading,
  error,
  loadingText,
  errorText,
  emptyText,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  loadingText: string;
  errorText: string;
  emptyText: string;
  onRetry?: () => void;
}) {
  if (loading) {
    return <div className={blockClass}>{loadingText}</div>;
  }
  if (error) {
    return (
      <div className={blockClass}>
        {errorText}：{error}
        {onRetry ? (
          <div className="mt-2">
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              重试
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  return <div className={blockClass}>{emptyText}</div>;
}

/** 发现项空态三分：评审中（可跳评审会话）/ 评审已结束未产出 / 尚未评审（可发起）。 */
export function FindingsEmptyState({
  hasRecords,
  reviewRunning,
  runningSessionId,
  onJumpSession,
  onStartReview,
  startDisabledReason,
}: {
  hasRecords: boolean;
  reviewRunning: boolean;
  runningSessionId: string | null;
  onJumpSession?: (sessionId: string) => void;
  onStartReview?: () => void;
  startDisabledReason: string | null;
}) {
  return (
    <div className={blockClass}>
      {reviewRunning ? (
        <>
          评审进行中，完成后这里会出现发现项。
          {runningSessionId && onJumpSession ? (
            <div className="mt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onJumpSession(runningSessionId)}
              >
                跳转评审会话 ↗
              </Button>
            </div>
          ) : null}
        </>
      ) : hasRecords ? (
        "本次评审未产出发现项。"
      ) : (
        <>
          尚未评审。
          {onStartReview ? (
            <div className="mt-2">
              <Button
                type="button"
                size="sm"
                disabled={Boolean(startDisabledReason)}
                title={startDisabledReason ?? undefined}
                onClick={onStartReview}
              >
                发起 CR
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
