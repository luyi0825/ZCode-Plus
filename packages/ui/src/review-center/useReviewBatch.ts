// 批量 CR 编排（docs/git/code-review-menu-design.md §3.1，v7.2 BATCHCR-01~03）。
// 弹窗开关、逐 MR 独立发起循环、失败逐条汇总都在这里；页面只拿状态渲染弹层。
// scope 判定复用 useReviewStartFlow 的 buildMrLaunchRequest（单发起与批量同一映射）。
import { useCallback, useState } from "react";
import { toast } from "@/components/ui/toast.js";
import { mrObjectOf } from "./reviewCenterModel.js";
import { buildMrLaunchRequest } from "./useReviewStartFlow.js";
import type { BatchMrGroup } from "./BatchReviewDialog.js";
import type { UseReviewSessionLauncherShape } from "./useReviewStartFlow.js";
import type { CrConfig } from "./contract.js";
import type { ReviewRepoGroup } from "./useReviewCenter.js";

/** 批量确认结果（与 BatchReviewDialog 的输出同一形状）。 */
export interface BatchConfirmInput {
  picks: Array<{ repoKey: string; ref: { number: number } }>;
  config?: CrConfig;
  sessionProject: string;
}

export function useReviewBatch(params: {
  /** 仓库集合（含按需加载的 MR 列表），弹窗分组投影与逐 MR 定位的数据源。 */
  repoGroups: ReviewRepoGroup[];
  refresh: () => Promise<void>;
  reviewLauncher: UseReviewSessionLauncherShape;
  workspacePath: string;
  toastLaunched: string;
  setNotice: (message: string) => void;
  /** 未加载仓库的按需加载动作（LAZY-01：不自动批量拉取）。 */
  ensureRepoData: (repoKey: string) => Promise<void>;
}) {
  const { repoGroups, refresh, reviewLauncher, workspacePath, toastLaunched, setNotice, ensureRepoData } =
    params;
  const [batchOpen, setBatchOpen] = useState(false);
  // 逐 MR 发起进行中：弹窗 pending + 入口按钮禁用（防并发批量）。
  const [batchPending, setBatchPending] = useState(false);

  /** 弹窗分组投影：全部仓库都在场（未加载的给 [加载] 按钮），空列表仓库不占行（同原型）。 */
  const batchGroups: BatchMrGroup[] = repoGroups.map((group) => ({
    repoKey: group.key,
    repoName: group.name,
    mrs: group.prs,
    loaded: Boolean(group.prsLoaded),
    ...(group.prsLoading ? { loading: true } : {}),
  }));

  // 批量确认：逐 MR 独立发起（每个 MR 一条记录一个会话，结果写回各自 MR）；
  // 统一 MR评论 路径 + 弹窗配置 + 会话项目；失败的 MR 逐条报错不中断其余。
  const handleBatchConfirm = useCallback(
    async (result: BatchConfirmInput) => {
      setBatchPending(true);
      try {
        const failures: string[] = [];
        for (const pick of result.picks) {
          const group = repoGroups.find((candidate) => candidate.key === pick.repoKey);
          const summary = group?.prs.find((mr) => mr.ref.number === pick.ref.number);
          if (!group || !summary) {
            failures.push(`${pick.repoKey} #${pick.ref.number}: MR 数据已变化，跳过`);
            continue;
          }
          const request = buildMrLaunchRequest(mrObjectOf(group, summary), {
            workspacePath,
            handlingMode: "pub",
            ...(result.config ? { config: result.config } : {}),
            sessionProject: result.sessionProject,
          });
          const launched = await reviewLauncher.launch(request);
          if (!launched.ok) {
            failures.push(`${group.name} #${summary.ref.number}: ${launched.message ?? launched.code}`);
          }
        }
        if (failures.length > 0) {
          setNotice(`批量 CR 部分失败（其余已发起）：${failures.join("；")}`);
        } else {
          toast(toastLaunched);
        }
        await refresh();
        setBatchOpen(false);
      } finally {
        setBatchPending(false);
      }
    },
    [refresh, repoGroups, reviewLauncher, setNotice, toastLaunched, workspacePath],
  );

  return {
    batchOpen,
    setBatchOpen,
    batchPending,
    batchGroups,
    handleBatchConfirm,
    loadBatchRepoMrs: (repoKey: string) => void ensureRepoData(repoKey),
  };
}
