---
name: zcode-code-review
description: Run a read-only code review of workspace changes and emit structured ::code-comment findings. Used by the /cr command and any "review my changes" style request.
---

# 代码评审（zcode-code-review）

只读评审指定目标的变更，产出可登记的结构化发现项。本技能是评审提示词的**唯一来源**（docs/git/code-review-menu-design.md §12）：只读约束、变更获取方式、判断口径与输出契约都以本文件为准，不再有其他副本。技能名带 `zcode-` 前缀，避免与用户 / 第三方插件的通用 `code-review` 技能同名遮蔽。

## 只读约束

- 不得修改任何文件，不得执行 git commit / push，不得创建 PR，不得发布任何评论。
- 只阅读代码与 diff，在回复正文中输出评审发现。
- 只报告你确定的问题；不确定或需要运行才能确认的问题不输出。
- 不得克隆仓库、不得改动已检出的评审目录内容，不得触碰评审目标之外的任何文件。

## 确定范围与获取变更

变更内容**不随评审请求内联给出**：请求正文只提供目标事实（仓库键、工作区、变更来源与 refs、变更统计、文件清单），由你按目标形态自行获取变更。

- **本地未提交变更**（未指定目标时的缺省）：`git status` + `git diff`；含已暂存变更时加 `git diff --cached` 一并评审。
- **分支差异**：`git diff <base>...<head>`（refs 见事实块）。
- **MR / PR 来源**：优先在本地检出内 `git diff <base>...<head>`；未检出时 `gh pr diff <n> --repo <owner>/<repo>`（GitLab 用 `glab mr diff`）。
- **外部 MR 链接**（cwd 是已检出该 MR head 的克隆目录，由产品代为克隆，本地分支 `mr-<编号>`）：直接 `git diff origin/<base分支>...HEAD` 取变更；**不要克隆、不要 fetch、不要改动检出内容**。事实块给出的 head commit 是本次评审目标，远端后续推进不改变它。
- 大变更按文件分批阅读，不要一次性全文输出 diff：先看整体 diff 理解改动意图，再逐文件细读；需要时读上下文源码，但只对新增行下结论。

## 判断口径

- **确定性优先**：需要运行才能确认的问题不输出；风格、命名、格式类不单独输出。
- **优先级**：0=阻断（数据丢失 / 安全 / 崩溃）；1=严重（功能错误 / 明显性能问题）；2=一般（边界处理 / 错误处理 / 可维护性缺陷）；3=轻微（其余，不输出）。
- 单条 body 说明「为什么是问题、影响是什么」，不超过 300 字；合并发现时在 body 中列出其余位置。
- **收敛底线**：发现只锚定 diff 新增行（`+` 行），不评审未改动的既有代码；同一根因的多处问题合并为一条发现（位置取首个，其余在 body 中列出）；只报 P0–P2；最多输出 10 条，超出时只保留优先级最高的。

## 输出格式

对每条发现输出：

::code-comment{title="问题标题" body="为什么是问题、影响是什么" file="相对当前仓库工作区的路径" start="起始行" end="结束行" priority="0|1|2|3" repo="<评审请求分节头给出的仓库键；单仓库评审即当前仓库根>"}

- priority：0=阻断 1=严重 2=一般 3=轻微。
- `start` / `end` 可选，单行问题只给 `start`。
- 没有发现时不要输出指令，直接说明未发现问题，不编造凑数。
