/**
 * review-center 标准调用示例：agent 靠模仿写代码，这里放的就是该模仿的那份。
 */
import type { ReviewRecord } from "./contract.js";

export function exampleReviewCenter(input: {
  records: ReviewRecord[];
  selected: Record<string, boolean>;
}): { reviewId: string; selectedFindingIds: string[] } | null {
  // 1. 审查页选中一条记录后，右侧展示该记录的发现项。
  const record = input.records[0];
  if (!record) return null;
  // 2. 勾选只决定评论草稿的生成范围，不改 Host 侧发现项状态。
  const selectedFindingIds = record.findings
    .filter((finding) => input.selected[finding.findingId])
    .map((finding) => finding.findingId);
  return { reviewId: record.reviewId, selectedFindingIds };
}

// TODO(review-center): 补「发起评审 → 回填 → 写评论 → 发布」的端到端示例。
