# 创建 MR / PR

## 意图

让用户在 ZCode 内把当前分支发出去评审，不必切到 GitLab / GitHub 网页。评审闭环（读 MR、看 diff、发评论、解决讨论）已在产品内，创建是缺的最后一步。

## 入口

会话状态行「文件变更」胶囊（Git 胶囊）浮层里新增一行「创建 MR」，与「发起代码评审」并列。

胶囊显示条件扩展：当前分支可建 MR 时，即使工作区干净也显示（现在只在有未提交改动时出现，而提交干净正是要建 MR 的时候）。干净态的显示内容换成「分支名 · 可建 MR」——现在的「N 个文件 + 增删行数」在干净时没有意义。

## 可用条件

- **硬前提是源分支在远端存在**，即推送过；本地提交不是前提（MR 只看远端内容）。
- 当前分支已有关联 MR → 入口变「查看 MR」（复用 `getCurrentPullRequest`），不重复创建。
- 平台 CLI（gh / glab）不可用 → 禁用并写明原因（复用 `getProviderState`，不静默失败）。
- 源分支不在远端 → 提供「推送并创建 MR」：由 UI 编排先调 `IGitService.push` 再创建（`pull-request` 模块不做 git 写操作，见其 CONTRACT）。

## 弹窗

标题（可 AI 生成，复用提交消息生成链路）、描述、目标分支（`listBranchTargets` 候选，默认仓库默认分支）、草稿。**源分支 = 当前分支，不让用户选**。

本地有未提交改动时提示「有 N 个未提交改动不在本次 MR 里」，避免误以为已包含。

## 服务能力

`IPullRequestService.createPullRequest(workspacePath, headBranch, baseBranch, title, description?, draft?) → PullRequestSummary`

- 平台差异收敛在 provider：GitLab 走 `glab api -X POST projects/:id/merge_requests`，GitHub 走 `gh api -X POST repos/:owner/:repo/pulls`。
- 创建前先查当前分支是否已有 MR，已有则抛错——写操作不做重复创建。
- 凭据不过本模块（只 spawn CLI），与既有 provider 调用同一口径；自建实例注入 `GITLAB_HOST` / `GH_HOST`。

## 边界

- **发布由人触发**（PUB-01）：AI 不代建 MR，只准备分支与文案。
- 创建失败如实报错（CLI stderr），不静默。
- 成功后提示并可跳到审查中心该 MR。

## 不做（首期）

- fork（源分支与目标分支跨仓库）——否则弹窗要加远程选择。
- 远程工作区（SSH / WSL）——远端 host 上 gh / glab 登录态不可控。
- reviewer / label / assignee / milestone。
