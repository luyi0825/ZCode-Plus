// 弹窗总装（docs/git/code-review-menu-design.md §3.1，v7.2）：发起 CR / 添加仓库 /
// 批量 CR / 合并冲突四类弹层的 JSX 集中在此（页面超行数上限拆出）。
// 弹层状态都在各 flow hook（useReviewStartFlow / useReviewBatch）里，容器只做 props 装配。
import { BatchReviewDialog } from "./BatchReviewDialog.js";
import { AddRepoDialog } from "./ReviewCenterLists.js";
import { ImportReposDialog } from "./ImportReposDialog.js";
import { ReviewStartDialog } from "./ReviewStartDialog.js";
import { WorktreeMergeConflictDialog } from "./WorktreePanel.js";
import type { useReviewBatch } from "./useReviewBatch.js";
import type { useRepoImport } from "./useRepoImport.js";
import type { useReviewStartFlow } from "./useReviewStartFlow.js";
import type { ReviewRecord } from "./contract.js";
import type { ReviewWorktreeItem } from "./useReviewWorktrees.js";

type StartFlowShape = ReturnType<typeof useReviewStartFlow>;
type BatchShape = ReturnType<typeof useReviewBatch>;
type ImportShape = ReturnType<typeof useRepoImport>;

/** 合并冲突弹层的现场信息（页面持有状态，容器只渲染）。 */
export interface MergeConflictState {
  item: ReviewWorktreeItem;
  branchName: string;
  targetBranch: string;
  conflictFiles?: string[];
}

interface ReviewCenterDialogsProps {
  startFlow: StartFlowShape;
  /** 发起 / 修复会话创建进行中（弹窗 pending，防重复发起）。 */
  launchPending: boolean;
  workspacePath: string;
  sessionProjectOptions: Array<{ name: string }>;
  /** 发起弹窗的缺省会话项目（按目标对象推导）；批量弹窗另有缺省。 */
  defaultStartSessionProject: string;
  /** 批量弹窗的缺省会话项目（按当前仓库推导）。 */
  defaultBatchSessionProject: string;
  batch: BatchShape;
  /** 2026-12-04：从项目导入仓库弹层（扫描勾选批量添加）。 */
  repoImport: ImportShape;
  batchRecords: ReviewRecord[];
  batchRunningSessionIds: ReadonlySet<string>;
  mergeConflict: MergeConflictState | null;
  mergePendingPath: string | null;
  onMergeAbort: () => void;
  onMergeAi: (prompt: string) => void;
  onMergeClose: () => void;
}

export function ReviewCenterDialogs({
  startFlow,
  launchPending,
  workspacePath,
  sessionProjectOptions,
  defaultStartSessionProject,
  defaultBatchSessionProject,
  batch,
  repoImport,
  batchRecords,
  batchRunningSessionIds,
  mergeConflict,
  mergePendingPath,
  onMergeAbort,
  onMergeAi,
  onMergeClose,
}: ReviewCenterDialogsProps) {
  const dialog = startFlow.startDialog;
  const startObj = dialog?.obj ?? null;
  return (
    <>
      {dialog?.open ? (
        <ReviewStartDialog
          open
          mode={dialog.mode}
          targetLabel={dialog.targetLabel}
          {...(dialog.targetSubtitle !== undefined ? { targetSubtitle: dialog.targetSubtitle } : {})}
          hasMr={dialog.hasMr}
          canFix={dialog.canFix}
          {...(dialog.canClone ? { canClone: true } : {})}
          workspacePath={workspacePath}
          {...(dialog.worktreeBaseRef !== undefined && startObj?.kind === "worktree"
            ? {
                worktree: {
                  ...(startObj.branch ? { branch: startObj.branch } : {}),
                  baseRef: dialog.worktreeBaseRef,
                },
              }
            : {})}
          sessionHint={startFlow.sessionHintRef.current}
          sessionProjects={sessionProjectOptions}
          defaultSessionProject={defaultStartSessionProject}
          initialConfig={startFlow.initialConfigRef.current}
          {...(dialog.defaultHandling ? { initialHandlingMode: dialog.defaultHandling } : {})}
          // §7.4：克隆编排进行中弹窗保持 pending（禁确认按钮，防重复发起）。
          pending={launchPending || startFlow.clonePending}
          onConfirm={(result) => void startFlow.handleStartConfirm(result)}
          onOpenChange={(open) => (!open ? startFlow.setStartDialog(null) : undefined)}
        />
      ) : null}
      {startFlow.linkOpen ? (
        // v7.2 ADDREPO-01：纯添加仓库（无任何评审发起动作）。
        <AddRepoDialog
          value={startFlow.linkValue}
          target={startFlow.linkTarget}
          onValue={startFlow.setLinkValue}
          onClose={() => startFlow.setLinkOpen(false)}
          onAddRepo={() => void startFlow.handleAddRepoConfirm()}
        />
      ) : null}
      {repoImport.importOpen ? (
        // 2026-12-04：从项目导入（扫描关联目录勾选批量加入注册表）。
        <ImportReposDialog
          projects={repoImport.projects}
          selectedProject={repoImport.selectedProject}
          scanning={repoImport.scanning}
          scanError={repoImport.scanError}
          candidates={repoImport.candidates}
          addedKeys={repoImport.addedKeys}
          sameNameKeys={repoImport.sameNameKeys}
          checkedKeys={repoImport.checkedKeys}
          allSelected={repoImport.allSelected}
          importing={repoImport.importing}
          unavailable={repoImport.unavailable}
          onSelectProject={repoImport.selectProject}
          onToggle={repoImport.toggleChecked}
          onToggleAll={repoImport.toggleAll}
          onConfirm={() => void repoImport.confirmImport()}
          onClose={repoImport.closeImport}
        />
      ) : null}
      {batch.batchOpen ? (
        <BatchReviewDialog
          open
          groups={batch.batchGroups}
          records={batchRecords}
          runningSessionIds={batchRunningSessionIds}
          sessionProjects={sessionProjectOptions}
          defaultSessionProject={defaultBatchSessionProject}
          workspacePath={workspacePath}
          pending={batch.batchPending || launchPending}
          onConfirm={(result) => void batch.handleBatchConfirm(result)}
          onClose={() => (batch.batchPending ? undefined : batch.setBatchOpen(false))}
          onLoadRepoMrs={batch.loadBatchRepoMrs}
        />
      ) : null}
      {mergeConflict ? (
        <WorktreeMergeConflictDialog
          branchName={mergeConflict.branchName}
          targetBranch={mergeConflict.targetBranch}
          {...(mergeConflict.conflictFiles?.length
            ? { conflictFiles: mergeConflict.conflictFiles }
            : {})}
          pending={mergePendingPath === mergeConflict.item.path}
          onAbort={onMergeAbort}
          onAiMerge={onMergeAi}
          onClose={onMergeClose}
        />
      ) : null}
    </>
  );
}
