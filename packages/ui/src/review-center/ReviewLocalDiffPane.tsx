// 本地对象「代码变更」页签（docs/git/code-review-menu-design.md §8.1）：直接复用 Git 面板——
// 来源切换（未暂存 / 已暂存 / 分支差异）+ 文件清单 + 逐文件行级 diff 卡片。
// 不自绘整段 diff 文本：文本视图无法按文件定位 / 折叠，且与 Git 面板（DiffViewer / LightweightDiffPreview）视觉分叉。
import { useState } from "react";
import type { GitChangeSourceId } from "@zcode/shared";
import { GitPane } from "@/GitPane.js";
import { useGitRepository } from "@/hooks/useGitRepository.js";

const noop = () => {};

export function ReviewLocalDiffPane({ workspacePath }: { workspacePath: string }) {
  const [selectedSourceId, setSelectedSourceId] = useState<GitChangeSourceId>("unstaged");
  // 刷新语义与 App 的 Git 面板一致：bump refreshToken 触发重拉，不另建缓存。
  const [refreshToken, setRefreshToken] = useState(0);
  const gitState = useGitRepository({
    workspacePath,
    activeTaskId: null,
    includeExtendedData: true,
    refreshToken,
  });

  return (
    <GitPane
      workspacePath={workspacePath}
      gitState={gitState}
      selectedSourceId={selectedSourceId}
      fileChangeFindActiveIndex={0}
      fileChangeFindNavigationRequestId={0}
      fileChangeFindQuery=""
      onFileChangeFindMatchCountChange={noop}
      onSelectSource={setSelectedSourceId}
      onClose={noop}
      onRefresh={() => setRefreshToken((value) => value + 1)}
    />
  );
}
