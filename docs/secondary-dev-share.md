# ZCode 二次开发功能分享

> 基线：`feat/acp-agent` 分支（2026-12）。

![ZCode 二次开发 · 功能与目标](diagrams/zcode-secondary-dev-overview.png)

## 1. ACP 接入

![ACP 接入 · 功能与目的](diagrams/zcode-acp-access.png)

## 2. 声明式工作流

「工作流plus」页：把多步骤任务写成一张清单——每步做什么、用哪个 Agent、哪些步骤并行——保存后反复使用。

```yaml
description: 代码审查流水线
steps:
  - name: 审查
    prompt: 审查当前 git 改动，输出问题清单。
    backend: acp
    skills: [open-code-review]
    acp: { backendId: codex, modelId: gpt-5.2-codex }
  - name: 修复
    prompt: 根据上一步的问题清单逐项修复。
```

## 3. Worktree 代码合并

![worktree 合并 · 从痛点到解法](diagrams/zcode-worktree-merge.png)

- 删除 worktree 前会自动检查有没有任务还在使用，不会误删正在工作的现场。

## 4. 审查

![审查中心 · 功能与目的](diagrams/zcode-review-center.png)

- 在哪个入口发起，评审记录就归到哪个 tab；所有评审记录可回溯。
- 每条发现标注严重程度：P0 阻断 / P1 严重 / P2 一般。

## 5. 任务列表

- 任务状态页：按项目和状态筛选，标记关注的任务，查看每个任务的 token 消耗，直接做受理、归档等状态流转。
- 运行中的任务实时显示当前状态，不会再误报「待确认 / 待审核」。
