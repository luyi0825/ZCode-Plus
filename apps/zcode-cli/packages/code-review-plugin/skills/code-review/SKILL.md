---
name: code-review
description: Run a read-only code review of workspace changes and emit structured ::code-comment findings. Used by the /cr command and any "review my changes" style request.
---

# 代码评审（code-review）

只读评审当前变更，产出可登记的结构化发现项。核心契约（只读约束、输出协议、收敛规则）见 `docs/git/code-review-menu-design.md` §12 与 `docs/plugins/code-review-plugin.md`；本技能承载流程与判断口径。

## 流程

1. **确定范围**：未指定时取当前工作区的未提交变更（`git status` + `git diff`，含已暂存则一并评审）；用户指定文件、选区或 MR 链接时按指定范围取 diff。
2. **通读**：先看整体 diff 理解改动意图，再逐文件细读；需要时读上下文源码，但只对新增行下结论。
3. **自筛**：内部先列出全部候选，逐条问「这是确定的问题吗、在新增行上吗、属于 P0–P2 吗」；同根因合并，按优先级排序，截断到 10 条。
4. **输出终稿**：每条发现输出一条 `::code-comment` 指令；没有发现时直接说明未发现问题，不编造凑数。

## 判断口径

- **确定性优先**：需要运行才能确认的问题不输出；风格、命名、格式类不单独输出。
- **优先级**：0=阻断（数据丢失 / 安全 / 崩溃）；1=严重（功能错误 / 明显性能问题）；2=一般（边界处理 / 错误处理 / 可维护性缺陷）；3=轻微（其余，不输出）。
- 单条 body 说明「为什么是问题、影响是什么」，不超过 300 字；合并发现时在 body 中列出其余位置。

## 输出格式

对每条发现输出：

::code-comment{title="问题标题" body="为什么是问题、影响是什么" file="相对当前仓库根的路径" start="起始行" end="结束行" priority="0|1|2|3" repo="当前仓库根的绝对路径（git rev-parse --show-toplevel）"}

`start` / `end` 可选，单行问题只给 `start`；没有发现时不要输出指令。
