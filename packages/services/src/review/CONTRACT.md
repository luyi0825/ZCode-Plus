# review

评审作用域解析（评审菜单 §5.1-§5.3、§6.3）：把「这次评审覆盖哪些仓库、每个仓库取哪份 diff」
解析成一份 ReviewPlan，作为评审会话的唯一输入；preview 供选择器在确认前展示范围计数。

不变量：

- 纯编排：本模块不新增 git 命令语义，仓库探测复用 `IGitService.getRepositorySummary` /
  `getWorkspaceRepositoryInfo`，diff 复用 `getDiffText`。
- 非仓库 root 进 `skippedRoots` 留痕，不计入仓库数，不报错（SCOPE-03）。
- 按 `repoRoot` 去重，同仓库保留 position 最小的 root 作为工作区；linked worktree 的 repoRoot
  是独立路径，天然不与 main-tree 合并（§5.1 规则 2/3、SCOPE-04/05）。
- 单仓库取 diff 失败只标 `status: "failed"` 并带 error，不中断整批（SCOPE-10）。
- diff 文本不做任何截断：体量的软/硬阈值由评审计划上层控制（§5.3 不静默截断）。
- 解析结果不落库：每次评审现算，项目 roots 变了下次评审就变（§7 Host 派生态）。

与其它模块的交集：

- git（services 根）：经 `IGitService` 窄化端口（deps 注入）探测与取 diff。
- project-storage：不直接依赖；项目 roots 经 `ProjectRootsPort` 窄端口注入（Host 装配层接）。
- shared：`ReviewScope` / `ReviewPlan` / `ReviewRepoPlan` 数据形状。
