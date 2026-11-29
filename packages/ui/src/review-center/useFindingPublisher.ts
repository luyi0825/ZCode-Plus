// 发现项发布 MR 评论（§8.5 确认后发表 + §9.2 行级锚定）：从 useReviewCenter 抽出，
// 该文件逼近 800 行上限；锚构造与降级策略的说明集中在此。
import { useCallback } from "react";
import type { CommentAnchor, ReviewFinding, ReviewRecord } from "./contract.js";
import { logger } from "@/logger.js";

/** 评审记录 → MR 发布定位（ref / repo / workspacePath）；null = 记录没有关联 MR。 */
type LocationResolver = (record: ReviewRecord) => {
  ref: import("./contract.js").PullRequestRef;
  repo?: import("./contract.js").PullRequestRepoIdentity;
  workspacePath?: string;
} | null;

interface UseFindingPublisherDeps {
  /** 旧 Host / 远端 scope 不提供 PR 服务；缺失时发布直接失败（fail-fast）。 */
  pullRequestService: import("./contract.js").IPullRequestService | undefined;
  /** 缺失时无法登记发现项状态，发布同样不可用。 */
  historyService: import("./contract.js").IReviewHistoryService | undefined;
  /** Host 会话定位（workspacePath / workspaceIdentity），登记发现项状态用。 */
  target: { workspacePath: string; workspaceIdentity?: string };
  refresh: () => Promise<void>;
  locationForRecord: LocationResolver;
}

/**
 * 发现项 → 行级锚（§9.2）：带行号 → MR diff 新侧单行锚；仅文件无行号 → 文件级。
 * GitLab 的区间 line_range 端点要求 line_code（diff SHA 行代码），实测 {line,type}
 * 形状 400 拒绝（"must be a valid line code"），因此多行发现统一用起始行单行锚
 * （评论正文自带「位置：file:line」完整说明）。
 */
function buildFindingAnchor(finding: ReviewFinding): CommentAnchor | undefined {
  if (!finding.file) {
    return undefined;
  }
  if (finding.startLine !== undefined) {
    return {
      kind: "line",
      path: finding.file,
      line: finding.startLine,
      side: "right",
    };
  }
  return { kind: "file", path: finding.file };
}

export function useFindingPublisher(
  deps: UseFindingPublisherDeps,
): (input: {
  record: ReviewRecord;
  finding: ReviewFinding;
  body: string;
}) => Promise<{ ok: boolean; message?: string }> {
  const { pullRequestService, historyService, target, refresh, locationForRecord } = deps;
  return useCallback(
    async ({ record, finding, body }) => {
      if (!pullRequestService || !historyService) {
        return { ok: false, message: "当前 Host 未提供评审发布服务" };
      }
      const location = locationForRecord(record);
      if (!location) {
        return { ok: false, message: "该评审对象没有关联 MR，不能发布评论" };
      }
      // 平台拒锚（force-push 后行失效、行不在 diff 范围等）时降级重发 PR 级，不丢发布。
      const anchor = buildFindingAnchor(finding);
      const publish = (withAnchor: boolean) =>
        pullRequestService.publishComment({
          ref: location.ref,
          body,
          ...(withAnchor && anchor ? { anchor } : {}),
          ...(location.workspacePath ? { workspacePath: location.workspacePath } : {}),
          ...(location.repo ? { repo: location.repo } : {}),
        });
      try {
        let result;
        try {
          result = await publish(Boolean(anchor));
        } catch (anchorThrown) {
          if (!anchor) throw anchorThrown;
          logger.warn("[review-center] 行级锚定被平台拒绝，降级为 PR 级重发", {
            findingId: finding.findingId,
            file: finding.file,
            startLine: finding.startLine ?? null,
            error: anchorThrown instanceof Error ? anchorThrown.message : String(anchorThrown),
          });
          result = await publish(false);
        }
        // open → published（§10.4）；平台解决态归 Git 评论跟踪（§10.5）。
        await historyService.updateFindingState({
          ...target,
          findingId: finding.findingId,
          state: "published",
        });
        await historyService.updateFindingPatch({
          ...target,
          findingId: finding.findingId,
          ...(result.commentId ? { publishedCommentId: result.commentId } : {}),
          ...(result.url ? { publishedCommentUrl: result.url } : {}),
        });
        await refresh();
        return { ok: true };
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        logger.warn("[review-center] 发现项发布失败", {
          findingId: finding.findingId,
          error: message,
        });
        return { ok: false, message };
      }
    },
    [historyService, locationForRecord, pullRequestService, refresh, target],
  );
}
