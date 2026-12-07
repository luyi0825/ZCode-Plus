// PR 评论自动修复编排（docs/git/code-review-menu-design.md §8.7 功能二）。
// 开关打开的 MR 由应用定时检查：拉评论 → 筛选未处理线程 → 派发前检查 → 认领 → 建修复会话；
// 修复停在「待确认」，由人按批确认后提交、推送、回复并 resolve。提交与推送由应用执行，不交给会话。
import { useCallback, useEffect, useRef, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import type {
  CommentAutoFixSwitch,
  CommentAutoFixSwitchSetRequest,
  GitCommentFix,
  GitRepositorySummary,
  PullRequestComment,
} from "./contract.js";
import { ACTIVE_SESSION_STATUSES } from "./useRunningReviews.js";
import type { useReviewFixLauncher } from "./useReviewFixLauncher.js";
import type { PullRequestLocation, useReviewCenter } from "./useReviewCenter.js";

/** 定时检查间隔；只在应用运行期间生效（用户裁决不做无人值守编排）。 */
export const COMMENT_AUTO_FIX_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/** 自动修复会用到的 git 能力：派发前检查工作区，确认时提交与推送。 */
interface CommentAutoFixGitService {
  getRepositorySummary(params: { workspacePath: string }): Promise<GitRepositorySummary>;
  refresh(params: { workspacePath: string }): Promise<{ unstagedChanges: Array<{ path: string }> }>;
  stagePaths(params: { workspacePath: string; paths: string[] }): Promise<void>;
  commit(params: { workspacePath: string; message: string }): Promise<{ commitHash: string }>;
  push(params: { workspacePath: string }): Promise<unknown>;
}

export interface CommentAutoBatch {
  fixSessionId: string;
  fixes: Array<GitCommentFix & { discussionId: string }>;
}

/** 一次检查的结果：blocked = 有新评论但暂不能派发的原因；error = 检查或派发出错。 */
export interface CommentAutoCheckResult {
  blocked?: string;
  error?: string;
}

/** 未完成的自动修复批次：按修复会话聚合，条目已全部修复的批次不再返回。 */
export function pendingCommentAutoBatches(
  commentFixes: Record<string, GitCommentFix>,
): CommentAutoBatch[] {
  const bySession = new Map<string, CommentAutoBatch>();
  for (const [discussionId, fix] of Object.entries(commentFixes)) {
    if (!fix.autoBatch || !fix.fixSessionId || fix.fixState === "fixed") continue;
    const batch = bySession.get(fix.fixSessionId);
    if (batch) {
      batch.fixes.push({ ...fix, discussionId });
    } else {
      bySession.set(fix.fixSessionId, {
        fixSessionId: fix.fixSessionId,
        fixes: [{ ...fix, discussionId }],
      });
    }
  }
  return [...bySession.values()];
}

/** 批次进度文案；修复进行中带修复会话 id，可跳转。 */
export function describeCommentAutoBatch(batch: CommentAutoBatch): {
  text: string;
  sessionId?: string;
} {
  if (batch.fixes.some((fix) => fix.fixState === "fixing")) {
    return {
      text: `自动修复：${batch.fixes.length} 条评论修复进行中`,
      sessionId: batch.fixSessionId,
    };
  }
  const waiting = batch.fixes.filter((fix) => fix.fixState === "recheck").length;
  return batch.fixes.some((fix) => fix.pushedSha)
    ? { text: `自动修复：已推送，${waiting} 条评论待回复` }
    : { text: `自动修复：${waiting} 条评论待确认` };
}

function threadId(comment: PullRequestComment): string {
  return comment.discussionId ?? comment.commentId;
}

export function useCommentAutoFix(params: {
  center: ReturnType<typeof useReviewCenter>;
  fixLauncher: ReturnType<typeof useReviewFixLauncher>;
  gitService?: CommentAutoFixGitService;
}): {
  /** 当前 Host 是否提供自动修复能力（旧 Host 没有开关接口时为 false）。 */
  available: boolean;
  switches: CommentAutoFixSwitch[];
  toggle: (input: CommentAutoFixSwitchSetRequest) => Promise<void>;
  checkNow: (key: string) => Promise<CommentAutoCheckResult>;
  confirmTarget: CommentAutoBatch | null;
  openConfirm: (batch: CommentAutoBatch | null) => void;
  confirmPending: boolean;
  confirmBatch: (
    location: PullRequestLocation,
    batch: CommentAutoBatch,
    message: string,
  ) => Promise<{ ok: boolean; message: string }>;
  reopenBatch: (
    location: PullRequestLocation,
    batch: CommentAutoBatch,
    note: string,
  ) => Promise<void>;
} {
  const { gitService } = params;
  const { reviewHistoryService, pullRequestService } = useServices();
  const available = Boolean(
    reviewHistoryService?.listCommentAutoFixSwitches && pullRequestService && gitService,
  );
  const [switches, setSwitches] = useState<CommentAutoFixSwitch[]>([]);
  const switchesRef = useRef<CommentAutoFixSwitch[]>([]);
  // 编排读取评审中心的最新状态：放进 ref，避免它每次刷新都让定时器重建、再触发下一轮检查。
  const centerRef = useRef(params.center);
  centerRef.current = params.center;
  const launchFixRef = useRef(params.fixLauncher.launchFix);
  launchFixRef.current = params.fixLauncher.launchFix;
  const [confirmTarget, setConfirmTarget] = useState<CommentAutoBatch | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const running = useRef(false);

  const reloadSwitches = useCallback(async () => {
    if (!reviewHistoryService?.listCommentAutoFixSwitches) return;
    try {
      const next = await reviewHistoryService.listCommentAutoFixSwitches();
      switchesRef.current = next;
      setSwitches(next);
    } catch (thrown) {
      logger.warn("[review-center] 读取 PR 评论自动修复开关失败", {
        error: thrown instanceof Error ? thrown.message : String(thrown),
      });
    }
  }, [reviewHistoryService]);

  /** 派发前检查（§8.7）：返回阻塞原因，null 表示可以派发。 */
  const blockedReason = useCallback(
    async (
      switchState: CommentAutoFixSwitch,
      commentFixes: Record<string, GitCommentFix>,
    ): Promise<string | null> => {
      const { workspacePath, headBranch } = switchState;
      if (!gitService) return "当前环境不支持自动修复";
      const summary = await gitService.getRepositorySummary({ workspacePath });
      if (!summary.isGitAvailable || !summary.isRepository) return "本地检出已不可用";
      // 确认时要把工作区的改动整批提交推送，工作区必须干净，改动才全部来自本次修复。
      if (summary.isDirty) return "工作区有未提交改动";
      if (summary.headRefType !== "branch" || summary.branchName !== headBranch) {
        return `当前分支不是 PR 源分支 ${headBranch}`;
      }
      const occupied =
        Object.values(commentFixes).some(
          (fix) => fix.fixState === "fixing" || fix.fixState === "recheck",
        ) ||
        centerRef.current.records.some((record) =>
          record.findings.some(
            (finding) =>
              (finding.state === "fixing" || finding.state === "recheck") &&
              finding.repoRoot === summary.repoRoot,
          ),
        );
      if (occupied) return "工作区有其他修复正在进行或待确认";
      const runtime =
        useZCodeSessionStore.getState().getWorkspaceState(workspacePath).taskRuntimeByTaskId;
      const busy = Object.values(runtime).some(
        (task) => task.status && ACTIVE_SESSION_STATUSES.has(task.status),
      );
      return busy ? "工作区有会话正在运行" : null;
    },
    [gitService],
  );

  const checkSwitch = useCallback(
    async (switchState: CommentAutoFixSwitch): Promise<CommentAutoCheckResult> => {
      const center = centerRef.current;
      const { workspacePath } = switchState;
      if (!reviewHistoryService?.claimCommentAutoFixThreads || !pullRequestService || !gitService) {
        return { error: "当前环境不支持自动修复" };
      }
      try {
        // 每次按编号在开放 MR 里重新定位：确认 MR 仍开放，并用最新的 ref。
        const summary = (
          await pullRequestService.listPullRequests({ workspacePath, state: "open" })
        ).find((candidate) => candidate.ref.number === switchState.number);
        if (!summary) return { blocked: "MR 已关闭或已合并" };
        const location: PullRequestLocation = { ref: summary.ref, workspacePath };
        // 推进已结束的修复会话；认领后没建成会话的占位退回待修复，避免一直显示修复中。
        await center.advanceFixProgress({ location });
        const commentFixes = await center.listCommentFixes(location);
        for (const [discussionId, fix] of Object.entries(commentFixes)) {
          if (fix.autoBatch && fix.fixState === "fixing" && !fix.fixSessionId) {
            const reopened = { ...fix, fixState: "open" as const };
            await center.saveCommentFix(location, reopened);
            commentFixes[discussionId] = reopened;
          }
        }
        // 候选线程：未解决、未失效，且从未处理过或上一轮整批退回。
        const candidates = (await center.loadMrComments(location)).filter((comment) => {
          if (comment.inReplyTo || comment.resolved || comment.outdated) return false;
          const fix = commentFixes[threadId(comment)];
          return !fix || (fix.autoBatch && fix.fixState === "open");
        });
        if (candidates.length === 0) return {};
        const blocked = await blockedReason(switchState, commentFixes);
        if (blocked) return { blocked };
        const claimed = await reviewHistoryService.claimCommentAutoFixThreads({
          key: switchState.key,
          ref: summary.ref,
          discussionIds: candidates.map(threadId),
        });
        if (claimed.length === 0) return {};
        const tasks = candidates
          .filter((comment) => claimed.includes(threadId(comment)))
          .map((comment) => {
            const path =
              comment.anchor && "path" in comment.anchor ? ` ${comment.anchor.path}` : "相关代码";
            const userNote = commentFixes[threadId(comment)]?.userNote;
            return {
              targetId: threadId(comment),
              location:
                comment.anchor && "path" in comment.anchor
                  ? comment.anchor.path
                  : "PR 级",
              title: `${comment.author} 的评论`,
              detail: comment.body,
              fixPlan: `按 ${comment.author} 的意见修改${path}：${comment.body}`,
              ...(userNote ? { userNote } : {}),
            };
          });
        const launched = await launchFixRef.current({
          workspacePath,
          headline: `自动修复 PR 评论（${summary.ref.owner}/${summary.ref.repo} #${summary.ref.number}）`,
          tasks,
          mode: "guarded",
        });
        for (const task of tasks) {
          await center.saveCommentFix(location, {
            discussionId: task.targetId,
            autoBatch: true,
            fixState: launched.ok ? "fixing" : "open",
            fixPlan: task.fixPlan,
            ...(task.userNote ? { userNote: task.userNote } : {}),
            ...(launched.ok ? { fixSessionId: launched.sessionId } : {}),
          });
        }
        return launched.ok ? {} : { error: `修复会话创建失败：${launched.message}` };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] PR 评论自动修复检查失败", {
          key: switchState.key,
          error: message,
        });
        return { error: message };
      }
    },
    [blockedReason, gitService, reviewHistoryService, pullRequestService],
  );

  const runAll = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      // 关闭的开关仍留在列表里（保留当日轮数），定时检查只处理打开的。
      for (const switchState of switchesRef.current) {
        if (switchState.enabled) await checkSwitch(switchState);
      }
    } finally {
      running.current = false;
    }
  }, [checkSwitch]);

  useEffect(() => {
    void reloadSwitches();
  }, [reloadSwitches]);

  useEffect(() => {
    if (!available) return;
    // 打开审查中心后先检查一轮，之后按固定间隔检查；同一时间只跑一轮。
    const first = setTimeout(() => void runAll(), 30_000);
    const timer = setInterval(() => void runAll(), COMMENT_AUTO_FIX_CHECK_INTERVAL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [available, runAll]);

  const toggle = useCallback(
    async (input: CommentAutoFixSwitchSetRequest) => {
      if (!reviewHistoryService?.setCommentAutoFixSwitch) {
        throw new Error("当前 Host 不支持自动修复开关，请升级 Host");
      }
      await reviewHistoryService.setCommentAutoFixSwitch(input);
      await reloadSwitches();
    },
    [reviewHistoryService, reloadSwitches],
  );

  const checkNow = useCallback(
    async (key: string): Promise<CommentAutoCheckResult> => {
      const switchState = switchesRef.current.find((entry) => entry.key === key);
      return switchState ? await checkSwitch(switchState) : {};
    },
    [checkSwitch],
  );

  const confirmBatch = useCallback(
    async (
      location: PullRequestLocation,
      batch: CommentAutoBatch,
      message: string,
    ): Promise<{ ok: boolean; message: string }> => {
      const center = centerRef.current;
      const { workspacePath, ref } = location;
      if (!workspacePath || !gitService || !pullRequestService) {
        return { ok: false, message: "当前环境不支持自动修复" };
      }
      setConfirmPending(true);
      try {
        let pushedSha = batch.fixes.find((fix) => fix.pushedSha)?.pushedSha;
        if (!pushedSha) {
          const { unstagedChanges } = await gitService.refresh({ workspacePath });
          // 修复没有产生改动时不提交，只回复并解决线程。
          if (unstagedChanges.length > 0) {
            await gitService.stagePaths({
              workspacePath,
              paths: unstagedChanges.map((change) => change.path),
            });
            pushedSha = (await gitService.commit({ workspacePath, message })).commitHash;
            await gitService.push({ workspacePath });
            // 先落盘再回复：回复失败后重试时据此跳过提交与推送。
            for (const fix of batch.fixes) {
              await center.saveCommentFix(location, { ...fix, pushedSha });
            }
          }
        }
        let failed = 0;
        for (const fix of batch.fixes) {
          let current = { ...fix, ...(pushedSha ? { pushedSha } : {}) };
          if (!current.replyCommentId) {
            try {
              const reply = await pullRequestService.publishComment({
                ref,
                workspacePath,
                inReplyTo: current.discussionId,
                body: `已修复：${current.fixPlan ?? ""}${pushedSha ? `\n\n提交 ${pushedSha}` : ""}`,
              });
              current = { ...current, replyCommentId: reply.commentId };
              await center.saveCommentFix(location, current);
            } catch {
              failed += 1;
              continue;
            }
          }
          const resolved = await center.setDiscussionResolved(
            location,
            current.discussionId,
            true,
          );
          if (!resolved.ok) {
            failed += 1;
            continue;
          }
          await center.saveCommentFix(location, { ...current, fixState: "fixed" });
        }
        return failed === 0
          ? { ok: true, message: "已提交、推送并回复" }
          : { ok: false, message: `${failed} 条评论回复或标记解决失败，可重试` };
      } catch (thrown) {
        const detail = thrown instanceof Error ? thrown.message : String(thrown);
        return {
          ok: false,
          message: `提交或推送失败：${detail}。推送被拒时请先同步远端再重试`,
        };
      } finally {
        setConfirmPending(false);
      }
    },
    [gitService, pullRequestService],
  );

  const reopenBatch = useCallback(
    async (location: PullRequestLocation, batch: CommentAutoBatch, note: string) => {
      const trimmed = note.trim();
      for (const fix of batch.fixes) {
        await centerRef.current.saveCommentFix(location, {
          discussionId: fix.discussionId,
          fixState: "open",
          autoBatch: true,
          fixPlan: fix.fixPlan,
          ...(trimmed ? { userNote: trimmed } : fix.userNote ? { userNote: fix.userNote } : {}),
        });
      }
    },
    [],
  );

  return {
    available,
    switches,
    toggle,
    checkNow,
    confirmTarget,
    openConfirm: setConfirmTarget,
    confirmPending,
    confirmBatch,
    reopenBatch,
  };
}
