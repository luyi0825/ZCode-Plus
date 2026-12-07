// CR 自动修复编排（docs/git/code-review-menu-design.md §8.7 功能一）。
// 应用运行期间由会话运行时状态事件驱动（零轮询）：评审会话结束 → 回填发现项 → 筛选 →
// 工作区占用检查 → 认领 → 建修复会话；修复会话结束 → 推进到「待确认」。
// 编排状态持久化在记录的 autoFix 字段，重启后按它恢复；派发经 Host 认领，多窗口只建一个修复会话。
import { useCallback, useEffect, useRef } from "react";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import { logger } from "@/logger.js";
import type { GitRepositorySummary, ReviewRecord } from "./contract.js";
import { defaultFixPlan } from "./reviewCenterModel.js";
import { markFindingsFixing, type useReviewFixLauncher } from "./useReviewFixLauncher.js";
import { ACTIVE_SESSION_STATUSES, readSessionOutcome } from "./useRunningReviews.js";
import type { useReviewCenter } from "./useReviewCenter.js";

/** 自动修复缺省门槛：P0+P1（§8.7）。 */
const DEFAULT_AUTO_FIX_PRIORITY = 1;

interface GitSummaryService {
  getRepositorySummary(params: { workspacePath: string }): Promise<GitRepositorySummary>;
}

/** 详情面板的自动修复进度文案；带 sessionId 时可跳转到对应会话。 */
export function describeAutoFix(
  record: ReviewRecord,
  reviewRunning: boolean,
): { text: string; sessionId?: string } | null {
  const autoFix = record.autoFix;
  if (!autoFix) return null;
  switch (autoFix.status) {
    case "pending": {
      if (autoFix.reason) return { text: `自动修复：等待中（${autoFix.reason}）` };
      return {
        text: reviewRunning ? "自动修复：等待评审完成" : "自动修复：等待派发",
      };
    }
    case "dispatched":
      return autoFix.fixSessionId
        ? { text: "自动修复：修复进行中", sessionId: autoFix.fixSessionId }
        : { text: "自动修复：等待派发" };
    case "done": {
      const waiting = record.findings.filter((finding) => finding.state === "recheck").length;
      return { text: waiting > 0 ? `自动修复：已完成，${waiting} 项待确认` : "自动修复：已完成" };
    }
    case "failed":
      return {
        text: autoFix.reason ? `自动修复：未完成（${autoFix.reason}）` : "自动修复：未完成",
      };
  }
}

export function useReviewAutoFix(params: {
  center: ReturnType<typeof useReviewCenter>;
  fixLauncher: ReturnType<typeof useReviewFixLauncher>;
  workspacePath: string;
  workspaceIdentity?: string;
  /** §7.4 守卫：命中克隆的远程 MR 派发前取实时 git 状态；缺失（旧 Host）时跳过该守卫。 */
  gitService?: GitSummaryService;
}): void {
  const { center, fixLauncher, workspacePath, workspaceIdentity, gitService } = params;
  const {
    records,
    backfillFindings,
    advanceFixProgress,
    refresh,
    updateReviewAutoFix,
    claimReviewAutoFix,
    updateFindingPatch,
    updateFindingState,
  } = center;
  const { launchFix } = fixLauncher;
  // 触发源只有运行态变化（事件驱动）；任务列表缓存到位后补跑一次——重启恢复要靠持久化状态。
  const taskRuntimeByTaskId = useZCodeSessionStore(
    (state) => state.getWorkspaceState(workspacePath, workspaceIdentity).taskRuntimeByTaskId,
  );
  const taskListCache = useZCodeSessionStore(
    (state) => state.getWorkspaceState(workspacePath, workspaceIdentity).taskListCache,
  );
  const inFlight = useRef(new Set<string>());

  /** 派发前检查（§8.7）：返回阻塞原因，null 表示可以派发。 */
  const blockedReason = useCallback(
    async (record: ReviewRecord): Promise<string | null> => {
      const repoRoot = record.repos[0]?.repoRoot;
      // 同一工作区同时只允许一个修复会话改文件：已有修复中 / 待确认的改动时等待。
      const occupied = records.some((other) =>
        other.findings.some(
          (finding) =>
            (finding.state === "fixing" || finding.state === "recheck") &&
            finding.repoRoot === repoRoot,
        ),
      );
      if (occupied) return "工作区有其他修复正在进行或待确认";
      const runtime = useZCodeSessionStore.getState()
        .getWorkspaceState(workspacePath, workspaceIdentity).taskRuntimeByTaskId;
      if (
        Object.values(runtime).some(
          (task) => task.status && ACTIVE_SESSION_STATUSES.has(task.status),
        )
      ) {
        return "工作区有会话正在运行";
      }
      // §7.4 守卫：命中克隆的远程 MR，检出脏或不在 MR 源分支时不派发。
      const { scope, source } = record.target;
      if (scope.kind !== "external-repo" || !gitService || source.kind !== "pull-request") {
        return null;
      }
      const summary = await gitService
        .getRepositorySummary({ workspacePath: scope.workspacePath })
        .catch(() => null);
      if (!summary?.isGitAvailable || !summary.isRepository) return "克隆目录已不可用";
      if (summary.isDirty) return "克隆目录有未提交改动";
      const currentBranch = summary.headRefType === "branch" ? summary.branchName : null;
      return currentBranch && currentBranch !== source.ref.headBranch
        ? `当前检出分支不是 MR 源分支 ${source.ref.headBranch}`
        : null;
    },
    [gitService, records, workspaceIdentity, workspacePath],
  );

  const dispatch = useCallback(
    async (record: ReviewRecord) => {
      const latest = await backfillFindings(record);
      const threshold = latest.autoFixPriority ?? DEFAULT_AUTO_FIX_PRIORITY;
      const candidates = latest.findings.filter(
        (finding) =>
          finding.state === "open" &&
          finding.disposition !== "pub" &&
          finding.priority <= threshold,
      );
      const updatedAt = Date.now();
      if (candidates.length === 0) {
        await updateReviewAutoFix(record.sessionId, {
          status: "done",
          reason: "没有需要自动修复的发现项",
          updatedAt,
        });
        await refresh();
        return;
      }
      const block = await blockedReason(latest);
      if (block) {
        // 原因没变时不重复写盘，避免每轮扫描都触发刷新。
        if (record.autoFix?.reason !== block) {
          await updateReviewAutoFix(record.sessionId, {
            status: "pending",
            reason: block,
            updatedAt,
          });
          await refresh();
        }
        return;
      }
      // 先认领再建会话：多个窗口同时触发时，没认领到的不建会话，不会出现第二个修复会话。
      if (!(await claimReviewAutoFix(record.sessionId))) return;
      const launched = await launchFix({
        workspacePath: latest.repos[0]?.workspacePath ?? workspacePath,
        headline: `自动修复 CR 发现项（${latest.title ?? "代码评审"}）`,
        tasks: candidates.map((finding) => ({
          targetId: finding.findingId,
          location: `${finding.file}${finding.startLine ? `:${finding.startLine}` : ""}`,
          title: finding.title,
          detail: finding.detail,
          fixPlan: defaultFixPlan(finding),
        })),
        mode: "guarded",
      });
      if (!launched.ok) {
        await updateReviewAutoFix(record.sessionId, {
          status: "failed",
          reason: `修复会话创建失败：${launched.message}`,
          updatedAt,
        });
        await refresh();
        return;
      }
      await markFindingsFixing(
        { updateFindingPatch, updateFindingState },
        candidates.map((finding) => ({
          findingId: finding.findingId,
          state: finding.state,
          fixPlan: defaultFixPlan(finding),
        })),
        launched.sessionId,
      );
      await updateReviewAutoFix(record.sessionId, {
        status: "dispatched",
        fixSessionId: launched.sessionId,
        updatedAt,
      });
      await refresh();
    },
    [
      backfillFindings,
      blockedReason,
      claimReviewAutoFix,
      launchFix,
      refresh,
      updateFindingPatch,
      updateFindingState,
      updateReviewAutoFix,
      workspacePath,
    ],
  );

  /** 自动修复状态机的单条推进（§8.7）：pending 看评审会话结果，dispatched 看修复会话结果。 */
  const reconcileAutoFix = useCallback(
    async (record: ReviewRecord) => {
      const autoFix = record.autoFix;
      if (!autoFix) return;
      const updatedAt = Date.now();
      if (autoFix.status === "dispatched") {
        // 认领后没能建成会话（如中途退出）：回到 pending 重新派发。
        if (!autoFix.fixSessionId) {
          await updateReviewAutoFix(record.sessionId, { status: "pending", updatedAt });
          await refresh();
          return;
        }
        const outcome = readSessionOutcome(workspacePath, workspaceIdentity, autoFix.fixSessionId);
        if (outcome === null) return;
        await updateReviewAutoFix(
          record.sessionId,
          outcome === "completed"
            ? { status: "done", updatedAt }
            : { status: "failed", reason: "修复会话失败，发现项已退回待修复", updatedAt },
        );
        await refresh();
        return;
      }
      if (autoFix.status !== "pending") return;
      const outcome = readSessionOutcome(workspacePath, workspaceIdentity, record.sessionId);
      if (outcome === "failed") {
        await updateReviewAutoFix(record.sessionId, {
          status: "failed",
          reason: "评审会话失败",
          updatedAt,
        });
        await refresh();
        return;
      }
      if (outcome === "completed") await dispatch(record);
    },
    [dispatch, refresh, updateReviewAutoFix, workspaceIdentity, workspacePath],
  );

  const reconcile = useCallback(async () => {
    // 外部作用域没有工作区，也没有可修复的记录。
    if (!workspacePath.trim()) return;
    // 手动修复的推进与自动修复共用同一入口：先推进所有已结束的修复会话，再处理自动修复状态机。
    await advanceFixProgress();
    for (const record of records) {
      if (!record.autoFix || inFlight.current.has(record.reviewId)) continue;
      inFlight.current.add(record.reviewId);
      try {
        await reconcileAutoFix(record);
      } catch (thrown) {
        logger.warn("[review-center] 自动修复编排失败", {
          reviewId: record.reviewId,
          error: thrown instanceof Error ? thrown.message : String(thrown),
        });
      } finally {
        inFlight.current.delete(record.reviewId);
      }
    }
  }, [advanceFixProgress, records, reconcileAutoFix, workspacePath]);

  useEffect(() => {
    void reconcile();
  }, [reconcile, taskListCache, taskRuntimeByTaskId]);
}
