# Git 评审菜单与远端协作设计

> 状态：草案 v2（2026-11-28），评审意见已合入：锚点类型层级（D3）、只读强制机制（§6.4）、findingId 生命周期与复查匹配（§6.7）、发布资格按来源限定（§6.6）。待评审后进入实现。
> 关联文档：[Git UI 开发现状](./ui-shell.md)、[Git 架构设计](./architecture.md)、[Git 需求](./requirements.md)。
> 配套 UI 稿：[git-menu-ui-mockup.html](./git-menu-ui-mockup.html)。

## 1. 背景

用户在 ZCode 里让 agent 改完代码后，评审与交付仍然要跳到 GitHub / GitLab：看 PR、读评论、回复评论、补修复。当前 Git 能力止步于「本地仓库的读 + 提交 + 推送」，远端 PR 是一个完全空白的产品面。

### 1.1 现状核对（2026-11-28 源码核实）

| 能力 | 现状 | 位置 |
| --- | --- | --- |
| 提交 / 推送 / 建分支 | **已实现**（真实 `IGitService` 调用） | `packages/ui/src/GitActionMenu.tsx`（1404 行，挂在 `v4/ConversationStatusPanel.tsx:1555`） |
| 变更列表 + inline diff | 已实现（来源：未暂存 / 已暂存 / 分支差异） | `packages/ui/src/GitPane.tsx` |
| 提交图 / 分支切换 | 已实现 | `packages/ui/src/git-graph/`、`git-branch-switcher/` |
| 暂存 / 取消暂存 / 丢弃 | 服务层已实现，**产品内没有独立入口**（只在提交流程里被顺带调用） | `packages/services/src/git/git.ts:33-52` |
| 模型行级评论 → 只读展示 | **已实现**（结构化指令 → 锚点 → 侧栏 tab） | `packages/ui/src/lib/assistantCodeComment.ts:50` → `AssistantCodeCommentCards.tsx` → `previewPaneCodeReview.ts` |
| 用户在 diff 上写评论 | 不存在（`selection-comment/` 是对话正文选区注释，只发模型、不外发） | `packages/ui/src/selection-comment/CONTRACT.md` |
| 发布评论到 PR | **不存在**（无 GitHub/GitLab API 客户端，无预置 MCP server） | — |
| 一键发起 Code Review | **不存在**（仓库里只有 superpowers 插件的 review 技能提示词，不是产品功能） | `apps/zcode-cli/packages/superpowers-plugin/skills/` |
| PR / MR 数据模型 | **不存在**（`IGitService` 无任何远端概念） | `packages/services/src/git/git.ts` |

### 1.2 需要产品化的七条用户路径

1. **一键 CR**：对当前变更或某个 PR 跑一次 AI 代码评审，拿到结构化问题清单。
2. **修复 CR 问题**：把评审发现转成 agent 修复任务，修完可复查。
3. **看代码变更**：在 ZCode 内看本地变更 **和** 远端 PR 的变更。
4. **发布评论**：把评论发到 PR 上，不用来回切平台。分 PR 级、文件级、行级三级（见 D4）。
5. **评审不在项目里的代码**：同事甩来一个 PR 链接或一个陌生仓库，没加进项目也要能 CR（见 §9）。
6. **agent 自主修复**：不逐条勾选，agent 按强度自己改、自己复查、不过再修（见 §10）。
7. **按仓库 CR，也能按项目 CR**：一个项目下可能挂着好几个仓库，用户要能只 CR 当前这一个仓库，也能一次 CR 整个项目（见 §5.1、§8.5）。

## 2. 目标与非目标

### 2.1 目标

- 在现有 Git 入口上扩展出「Git 中心」菜单，覆盖本地变更、评审、远端协作三组动作。
- 评审复用现有 agent 运行时与权限体系，不新增模型调用通道。
- 评论锚点模型与已有「模型行级评论」链路共用，不做第二套。
- 评论发布默认**不接管用户凭据**，并且**始终由人触发**。
- 评论分三级发布（PR 级 / 文件级 / 行级），GitHub 与 GitLab 都覆盖；行级靠落位校验保证不挂错行。
- 评论草稿先落本地数据目录，发布成功后清除。
- 评审作用域可切到「当前仓库」或「当前项目」；项目级评审把项目下所有仓库的变更聚合成一次评审。

### 2.2 非目标（v1 明确不做）

- 不做完整 Git 客户端（rebase / cherry-pick / stash / submodule 仍不在范围内）。
- 不做 Webhook 服务端、不做仓库托管、不做 PR 审批流。
- **不做行级锚点的猜测式降级**：目标行不在 PR diff 内时必须明确退回文件级并告知用户，不允许把评论挂到猜出来的行上（见 §6.6）。
- **不做远程工作区评审**：v1 只在本地工作区执行评审，SSH / WSL / Docker / 独立 Server 场景不纳入（远程链路本身仍有未关闭的 open issue，不在其上叠加新语义）。
- **不做跨设备同步**：评论草稿、评审历史、发现项标注状态全部是本机状态，不跨设备同步。
- **不做修复预算体系**：轮次上限、token 上限、成本封顶都不在 v1 设计范围内。
- **不做内置的自动修复循环**：自主修复后续通过技能（skill）或声明式工作流承载，产品侧不新增 `code_review` 工作流 kind（见 §10）。
- 不接管用户的 GitHub / GitLab Token 存储（除非 §12 的未决问题改变结论）。

## 3. 关键决策

### D1 · 远端访问层走 `gh` / `glab` CLI，不自建 API 客户端

| 方案 | 实现成本 | 凭据处理 | 覆盖 | 结论 |
| --- | --- | --- | --- | --- |
| A. 自建 GitHub/GitLab REST 客户端 | 高：鉴权、分页、限流、多平台差异、Token 托管 | ZCode 自己存 Token（新增安全面） | 完整 | 延后 |
| B. 调用 `gh` / `glab` CLI | 低：进程调用 + JSON 解析 | **CLI 自己的登录态，ZCode 不接触凭据** | 依赖用户已装并登录 | **v1 采用** |
| C. 走 MCP server | 极低 | 用户自配 | 依赖用户配置 | 逃生口 |

采用 B 的理由：

1. 与仓库既有约定一致——`docs/zcode-mr-cli-auth.md` 明确「helper 不读取环境 Token、凭据文件或自行发送 HTTP 请求」，凭据由 `glab` 自己管理。
2. 与 CLI 既有权限策略一致——`apps/zcode-cli/packages/core/tests/bash-permission.test.ts:177-225` 已经对 `gh pr view` / `gh api` / `gh run list` 做了只读自动放行特判。
3. 凭据留在用户机器上——`gh` / `glab` 在本机执行，ZCode 不需要把 Token 拿过来再保管一遍。
4. 避免在 v1 引入「ZCode 保管 GitHub Token」这个新的安全面。

降级要求：未检测到 `gh` / `glab` 或未登录时，菜单项**禁用并给出明确指引**（安装命令 / 登录命令），不允许静默失败。

### D2 · 评审不是一个新的模型通道，而是一个受限的 agent 任务

评审 = 在指定 workspace 上新建一个会话，system prompt 带评审指令，输入是被评审的 diff 或 PR 元信息，输出用结构化格式产出发现项。

这样做的收益：权限审批、工具调用、事件流、session 持久化、后台运行全部复用现有机制；评审过程对用户完全可见（可进入会话），与「模型行级评论」既有链路一致。

不允许评审任务自行执行写操作（`git commit` / `git push` / 建 PR）——评审是只读任务。只读靠**机制强制**而不是 prompt 自觉：工具面 denylist + Bash 只读策略，落地见 §6.4。

### D3 · 发现项锚点复用既有链路，事实模型下沉 shared

`packages/ui/src/lib/assistantCodeComment.ts` 已经在解析模型输出的 `code-comment` 结构化指令，并投影成 `CodeReviewAnchor`（`packages/ui/src/lib/codeViewer.ts`：文件 + 行区间 + 正文 + priority）。新功能不定义第二套锚点，但**层级方向必须摆正**：

- **事实模型定义在 shared**：`ReviewFinding`（§5）自带锚点字段（file / startLine / endLine / title / body），**不 extends `CodeReviewAnchor`**——后者是 UI 包内部类型，`packages/shared` 不能反向 import `packages/ui`（依赖方向是 ui → shared）。
- **UI 侧保留投影**：`CodeReviewAnchor` 继续作为渲染投影，新增一个纯映射函数（shared 发现项 → `CodeReviewAnchor`）衔接；渲染路径（`previewPaneCodeReview.ts` / `code-viewer.ts` 的 code-review tab）不变。
- **severity 不新增枚举**：指令通道与既有 UI 统一用 `priority: 0-3`（P0 最高），映射写死：`0→blocker、1→major、2→minor、3→nit`；`ReviewFinding.severity` 只是展示标签，存储与传输一律用 priority。
- **指令参数是开放记录**（`assistantDirectiveParser.ts` 的 `parameters: Readonly<Record<string, string>>`）：新增可选参数（`repo` / `resolves`，见 §6.4、§6.7）解析器零改动、既有消费方忽略未知参数，向后兼容。
- 用户评论 = 同一条锚点模型，只是作者从「模型」变成「用户」。

### D4 · 评论发布分三级，v1 三级全做

> 已裁决（2026-11-28）：行级评论**提到 v1**，GitHub / GitLab 两平台都做。

| 级别 | 能力 | GitHub | GitLab |
| --- | --- | --- | --- |
| PR 级 | 挂在整条 PR 上 | `gh pr comment` | `glab mr note create` |
| 文件级 | 挂在某个文件上 | `gh api POST repos/{owner}/{repo}/pulls/{n}/comments`，`subject_type=file` | `glab mr note create --file <path>` |
| 行级 | 挂在某一行上 | `gh api POST repos/{owner}/{repo}/pulls/{n}/comments`，带 `path` + `line` + `side` + `commit_id` | `glab mr note create --file <path> --line <n>`（旧侧用 `--old-line`；多行用 `--line 10:15`） |

**两家的锚点语义一致**：GitHub 的 `line` 与 GitLab 的 `new_line` 都是**文件新侧的行号**，`side` / `old_line` 区分左右侧。这与既有 `CodeReviewAnchor` 存的「文件 + 行区间」**同一坐标系**，所以行级发布**不需要任何行号重算**——不需要把本地行号映射到 diff 行号。

真正要做的只有两件事：

1. **校验目标行可锚定**：GitHub 对不在 diff 内的行直接返回 422；GitLab 同理。校验依据是平台侧 PR files 的 `patch`（hunk 头 `@@ -a,b +c,d @@`），据此算出该文件新侧哪些行落在 hunk 内。
2. **校验 commit 对得上**：GitHub 的 `commit_id` 要用 PR 的 head SHA。若本地评审的 commit 与 PR head 不一致，行号会漂移，评论会挂错行（见 §6.6）。

**GitHub 的文件级与行级共用同一个端点**，靠 `subject_type` 区分（`line` / `file`）——所以 GitHub 侧只需要一个 API 调用形态；GitLab 侧 CLI 原生支持三档，不需要手搓 REST 载荷。**平台差异比原先估计的小**：只有 GitHub 需要 `gh api` 裸调用，GitLab 用 `glab` 一级命令即可。

**GitHub 的 `position` 参数不要用**：它正在废弃，语义是「从该文件第一个 `@@` hunk 头往下数的行数」，与文件行号不是一回事。老代码里如果出现 `position`，要迁到 `line` + `side`。

**已知边界**：PR files 接口对**二进制文件与超大文件**返回 `patch: null`（无锚点行），这类文件只能发到文件级；`gh api` 拉 files **必须分页**（默认 30 条/页，上限 3000 个文件）。

仓库里已有行级评论的用法先例：`apps/zcode-cli/packages/superpowers-plugin/skills/receiving-code-review/SKILL.md:205` 用 `gh api .../pulls/{pr}/comments/{id}/replies` 处理行级线程回复。

### D5 · 评审目标与「项目」解耦

评审对象不必是用户项目里的东西。外部 PR 用 URL 标识，外部仓库用 URL + ref 标识；只读评审不克隆、不落盘，需要动手才克隆到「评审工作区」——它不是项目，`project_id` 留空，用户可一键转正。详见 §9。

### D6 · 自主修复不在 v1 实现，后续由技能或工作流承载

「agent 自己修、自己复查、不过再修」这条链后续通过**技能（skill）或声明式工作流**实现，产品侧不新增内置的 `code_review` 工作流 kind。

已有地基（后续可直接用，v1 不改动）：

- `WorkflowDefinition` 已是通用契约，`critic` 行为与 `reopen_node` 回环机制在 `/expert` 里已跑通（`apps/zcode-cli/docs/design/v2/expert-workflow.md:245-276`）：critic 返回 `{verdict, reasoning, blockers}`，`verdict=fail` 触发 `reopen_node` 重开终态节点，下一轮 actor 带着 blockers 重跑；事件 `critic_started` / `critic_failed` / `node_reopened` / `critic_iteration_limit_reached` 齐备。
- 用户当前分支在做的声明式工作流（`docs/declarative-workflows.md`）可以表达同一件事。

因此 v1 的「修复」保持为**人工发起的一次 agent 修复任务**：人勾选发现 → 点「修复选中」→ 新建会话 → agent 自主完成修改。自动循环留给后续的 skill / workflow。

v1 只需要为后续留两个接口，不实现它们：

1. 评审发现项能被技能或工作流读取——发现项已带稳定的 `findingId`、文件、行区间与正文，足够作为技能输入。
2. 修复结果能被复查——发现项的 `state`（§6.7 状态机）是 Host 侧本地标注，后续复查流程只需回写这个字段。

### D7 · 评审可跨仓库聚合，修复按仓库拆分

> 已裁决（2026-11-28）：项目级 CR 用**一次聚合会话**，不按仓库拆会话。

项目级评审时，一个评审会话可以同时覆盖项目下多个仓库的变更——评审是**只读**的，跨仓库聚合不会扩大写操作面，发现项靠 `repoRoot` 归属就能分清来源。

但**修复必须按仓库拆开**：agent 的写操作发生在具体工作区里，一个会话同时改多个仓库会让「改了什么、在哪个仓库、能不能单独提交」全部失去边界。

| 环节 | 粒度 | 理由 |
| --- | --- | --- |
| 评审（产发现项） | 一个会话覆盖 N 个仓库 | 只读；聚合出一次整体风险视图 |
| 发现项归属 | 每条带 `repoRoot` | 定位与分组的事实依据 |
| 修复 | 每个仓库一个会话 | 写操作边界清楚，产物可单独提交 |
| 复查 | 每个仓库一次 | 复查范围与修复范围一致 |

**聚合会话的代价要认下来**：一个会话要装下 N 个仓库的 diff，所以 diff 体量上限这条不再是可选项——见 §12 未决问题 5。聚合会让「一次 CR 整个项目」在仓库多、变更大时变慢或超上下文，这是**已知且被接受的代价**，不靠截断掩盖。

## 4. 信息架构

在现有 `GitActionMenu` 上扩展，不新增入口：

```text
WorkspaceHeader / ConversationStatusPanel
└─ Git 入口（现有胶囊：Git 图标 + +/- 统计）
   ├─ 主按钮：打开 / 关闭 Git pane（保持现状）
   └─ 下拉（新增「Git 中心」菜单）
      ├─ 变更
      │   ├─ 查看工作区变更
      │   ├─ 暂存所选 / 取消暂存 / 丢弃所选     ← 产品内首次放出
      │   └─ 查看分支差异
      ├─ 评审
      │   ├─ 发起代码评审（当前变更）
      │   ├─ 评审整个项目…                   ← 按项目 CR（跨仓库聚合）
      │   ├─ 评审当前 PR / MR
      │   ├─ 评审其他 PR / 仓库…             ← 外部代码，不必加进项目
      │   ├─ 修复选中问题                    ← 人工发起，agent 自主完成修改
      │   └─ 评审历史（本机）
      ├─ 协作
      │   ├─ 发布评论到 PR
      │   ├─ 创建 PR / MR
      │   └─ 在浏览器打开 PR
      └─ 仓库
          ├─ 推送当前分支
          └─ 分类管理…                            ← 见 project-catalog-design.md
```

菜单项按状态启用/禁用：

- 非 Git 仓库 → 整组禁用。
- 未检测到 `gh` / `glab` → 「评审 / 协作」组禁用并提示。
- 无本地变更 → 「发起代码评审」禁用。
- 无 PR 上下文 → 「发布评论」「创建 PR」禁用。
- Review 侧栏没有选中的发现项 → 「修复选中问题」禁用（勾选动作在侧栏完成，菜单项只是入口，无选中时说明「先在 Review 侧栏勾选」）。
- 当前工作区不属于任何项目 → 「评审整个项目…」禁用（可改用「当前仓库」）。

**「评审历史」的落点**：评审历史在 Review 侧栏内切换查看（当前评审 / 历史列表），不新开面板。历史发现项锚点跳转复用同一渲染路径，`state` 标注仍可改（§6.7）。侧栏当前由 `AssistantCodeCommentCards` 渲染**当前会话**的模型评论，「当前 / 历史」切换是该容器要新增的扩展点——这是 UI 实现工作量，不是纯菜单项。

**双端范围（v1）**：菜单、评审发起、发现列表、评论发布在桌面与手机 Web 都可用（复用既有响应式容器与 i18n）。行级锚点的**选择**交互（在 diff 上圈行）在窄屏不提供：手机上隐藏行级发布入口，发现项只读展示。这是有意收窄，不作为后续补齐的承诺写进验收。

### 4.1 评审对象选择器：作用域 × 变更来源

「发起代码评审」不直接开跑，先选**评审对象**。菜单里的「发起代码评审」与「评审整个项目…」是**同一个选择器的两个入口**：前者默认落在「当前仓库」，后者默认落在「当前项目」。

评审对象由两个正交维度决定：

| 维度 | 取值 | 决定什么 |
| --- | --- | --- |
| **作用域**（覆盖哪些仓库） | 当前仓库 / 当前项目 / 指定仓库 | 这次评审扫几个仓库 |
| **变更来源**（跟什么比） | 未暂存 / 已暂存 / 分支差异 / 当前 PR | 每个仓库取哪份 diff |

两个维度必须分开选，因为它们会冲突：项目级评审 + 「当前 PR」没有意义——一个项目下的每个仓库各有各的 PR，没有「项目的 PR」。所以**来源在项目级作用域下收敛为「未暂存 / 已暂存 / 分支差异」**。

选择器的形态：

```text
发起代码评审
├─ 作用域
│   ├─ 当前仓库        zcode-core（主工作树）
│   ├─ 当前项目        zcode（3 个仓库 · 2 个有变更）   ← 命中数 / 总数
│   └─ 指定仓库…       从项目下其余仓库里挑
└─ 变更来源
    ├─ 未暂存变更
    ├─ 已暂存变更
    ├─ 分支差异
    └─ 当前 PR          ← 仅仓库级可选
```

**范围计数必须在确认前可见**：项目级选项右侧的「3 个仓库 · 2 个有变更」是用户判断这次评审范围的唯一依据，不能等跑完才知道扫了多大。没有变更的仓库不计入命中数，但仍计入总数——分母是「项目里有几个仓库」，用户需要知道自己项目是什么规模。

### 4.2 实现状态：UI 切片 v0（2026-11-28）

第一批 UI 已落地，覆盖「入口出现 + 发起评审跑通」，其余仍是设计稿：

| 已实现 | 位置 |
| --- | --- |
| Git 胶囊新增「Git 中心」下拉（变更 / 评审 / 仓库三组） | `packages/ui/src/GitActionMenu.tsx`，主按钮行为保持不变 |
| 评审对象选择器（作用域 × 变更来源 + 项目范围计数预览） | `packages/ui/src/git-action-menu/ReviewTargetDialog.tsx` |
| 发起编排：resolve 计划 → 组装输入 → `createSession(firstInput)` 后台会话 | `packages/ui/src/git-action-menu/useReviewSessionLauncher.ts` |
| `reviewScopeService` 暴露到 renderer（仅桌面 base attachment） | `packages/services/src/accessor.ts`、`packages/client/src/remoteServiceAccess.ts` |

与设计的已知偏差（后续切片收回）：

- **菜单只放已实现能力的项**：协作组（发布评论 / 创建 PR / 打开 PR）与「评审当前 PR / 评审其他 PR / 修复选中问题 / 评审历史」未进菜单，待 PR 上下文检测、Review 侧栏与评论发布落地后按 §4 补齐；「暂存所选 / 丢弃所选」等文件级动作待文件选中上下文。
- **只读强制只有 prompt 一道防线**（shortcut）：v4 `createSession` 命令 payload 不支持 `toolDenylist`，Bash 只读策略也需会话创建编排层下发；`REVIEW_SYSTEM_PROMPT` 已并入评审输入首条消息，工具面收口等 §6.4 编排层落地。
- **评审会话 cwd 固定为发起时的活动 workspace**：项目级多仓库评审的发现项路径归一（§6.4）依赖 Host 编排，本轮输入自包含各仓库 diff 文本与工作区路径。

## 5. 数据模型

新增 `packages/shared/src/pull-request/`（index.ts，与 `git.ts` 平级目录；按架构门禁登记为受管模块 `pull-request-shared`）：

```ts
export type PullRequestHost = "github" | "gitlab";

export interface PullRequestRef {
  host: PullRequestHost;
  owner: string;
  repo: string;
  number: number;
  headSha: string;
  baseBranch: string;
  headBranch: string;
}

export interface PullRequestSummary {
  ref: PullRequestRef;
  title: string;
  state: "open" | "closed" | "merged";
  author: string;
  isDraft: boolean;
  updatedAt: number;
  additions: number;
  deletions: number;
  changedFiles: number;
}

/**
 * 发现项事实模型。定义在 shared，不引用 packages/ui 的 CodeReviewAnchor（层级见 D3）。
 * 锚点字段与 UI 侧 CodeReviewAnchor（codeViewer.ts）同形，渲染时经纯映射函数投影。
 */
export interface ReviewFinding {
  findingId: string;          // Host 解析指令时生成并持久化，生命周期与复查匹配见 §6.7
  repoRoot: string;           // 该发现所属的 git 仓库根（跨仓库评审时用来定位）
  file: string;               // 相对 repoRoot 的路径，已按 workspaceInRepoPath 归一（§6.4）
  startLine?: number;         // 与 CodeReviewAnchor 同形
  endLine?: number;
  priority: 0 | 1 | 2 | 3;    // 唯一的严重度通道；展示映射 0→blocker / 1→major / 2→minor / 3→nit
  title: string;
  detail: string;
  suggestion?: string;
  state: ReviewFindingState;
}

/** 仅展示用标签，与 priority 一一对应（D3），不进指令通道。 */
export type ReviewSeverity = "blocker" | "major" | "minor" | "nit";

export type ReviewFindingState =
  | "open"                    // 已产出，未处理
  | "fixing"                  // 修复会话运行中
  | "recheck"                 // 修复会话完成，待复查
  | "fixed"                   // 复查通过
  | "ignored"                 // 人标记不处理
  | "dismissed";              // 人标记误报
```

`findingId` 由 **Host 在解析指令时生成、随评审历史持久化**（§6.7），修复任务、复查、评论发布都以它为键。它不要求内容派生，只要求「生成后不再变」——内容会改、锚点会漂移，只有 Host 持久化的记录是稳定的键。

### 5.1 评审作用域：仓库级 / 项目级

一个 ZCode 项目可以包含多个 roots，而**每个 root 可能是不同的 git 仓库**（也可能根本不是仓库）。所以「评审对象」必须拆成两个正交维度：

```ts
/** 评审覆盖哪些仓库 */
export type ReviewScope =
  | { kind: "repo"; repoRoot: string; workspacePath: string }   // 单个仓库
  | { kind: "project"; hostId: string; projectId: string };    // 项目下全部仓库

/** 跟什么比 */
export type ReviewSource =
  | { kind: "diff"; sourceId: "unstaged" | "staged" | "branch-comparison" }
  | { kind: "pull-request"; ref: PullRequestRef };
```

组合起来就是评审目标：

```ts
export type ReviewTarget =
  | { scope: ReviewScope; source: ReviewSource }
  | { scope: { kind: "external-repo"; repoRoot: string; workspacePath: string }; source: ReviewSource };
```

**作用域解析规则**：

| 作用域 | 解析出的仓库集合 |
| --- | --- |
| 当前仓库 | 当前 workspace 所属的 repo（`repoRoot`） |
| 当前项目 | 项目所有 roots → 逐个 `getWorkspaceRepositoryInfo` → 取 `repoRoot` → **按 repoRoot 去重** |
| 指定仓库 | 用户挑的那个 repo |

三条必须遵守的解析规则：

1. **跳过非仓库 root**：`GitWorkspaceRepositoryKind = "not-repository"` 的 root（例如纯文档目录）不参与评审，也不算进「N 个仓库」计数。
2. **按 repoRoot 去重**：`SaveProjectInput` 支持 `reuseExistingRoot`，同一个 root 可以被多个项目引用；同一 repo 也可能被项目的多个 root 覆盖。去重按 `repoRoot`，不按 root 路径。
3. **linked worktree 单独识别**：`kind = "linked-worktree"` 说明这个 root 是 agent 工作树，它的变更属于该工作树自己的仓库实例，不应与主工作树的同名仓库混算。

### 5.2 评审计划：一次评审覆盖哪些仓库

作用域解析的结果固化成一份「评审计划」，它是这次评审的唯一输入：

```ts
export interface ReviewRepoPlan {
  repoRoot: string;                          // 仓库根，作为归属键
  workspacePath: string;                     // 该仓库在本地的工作区（agent 的 cwd）
  workspaceInRepoPath: string;               // 工作区相对仓库根的位置
  repoKind: GitWorkspaceRepositoryKind;      // main-tree / linked-worktree
  source: ReviewSource;
  diffText: string;
  files: string[];
  additions: number;
  deletions: number;
  status: "pending" | "reviewed" | "failed";
  error?: string;
}

export interface ReviewPlan {
  target: ReviewTarget;
  repos: ReviewRepoPlan[];                   // 已按 repoRoot 去重
  skippedRoots: Array<{ rootPath: string; reason: "not-repository" | "missing" }>;
  createdAt: number;
}
```

**跳过要留痕**：非仓库 root 不进 `repos`，进 `skippedRoots`，UI 上以一行灰字写「跳过 1 个非仓库目录」，而不是静默消失——用户需要知道自己没评到东西。

**发现项的仓库归属**：每条 `ReviewFinding` 带 `repoRoot` + 仓库相对路径（§5 已定义）。UI 打开发现项时，用 `repoRoot` 找到对应的 `ReviewRepoPlan`，取它的 `workspacePath` 去定位文件行——跨仓库项目里同名文件很常见，只靠文件名定位会跳到错的仓库。

**修复按仓库拆分**：勾选了跨仓库的发现项点「修复选中」时，先按 `repoRoot` 分组，每组生成一个修复会话（各自 cwd = 该仓库的 `workspacePath`）。这与 D7 一致。

### 5.3 聚合会话的输入体量

一次聚合会话要装下 N 个仓库的 diff（D7 已裁决为一次会话），所以体量规则必须写死，不能靠截断蒙混：

| 情形 | 行为 |
| --- | --- |
| 正常 | 直接创建会话 |
| 超过软阈值 | 创建前提示「本次评审包含 N 个仓库、M 行变更，可能较慢且成本较高」，用户确认后继续 |
| 超过硬阈值（放不进模型上下文） | **拒绝创建**，提示「按仓库拆开评」，并直接给出按仓库拆分的入口 |

**不静默截断**：绝不做「只取前 X 行 diff」这类截断。被截掉的代码会变成评审盲区，而用户以为整个仓库都评过了——这是比「评不动」严重得多的失败模式。

软阈值 / 硬阈值的具体数值待定（见 §12 未决问题 5），需要结合实际模型的上下文窗口与真实 diff 体量分布来定，不能拍脑袋。

## 6. 接口

### 6.1 新增服务 `IPullRequestService`

放在 `packages/services/src/pull-request/`，与 `git/` 平级，走同一套 RPC 服务链路（`docs/git/architecture.md` 已确立的原则）。

```ts
interface IPullRequestService {
  getProviderState(params: { workspacePath: string }): Promise<{
    host: PullRequestHost | null;      // 由 origin 推断
    available: boolean;                 // CLI 是否存在且已登录
    reason?: string;                    // 不可用原因
  }>;

  listPullRequests(params: {
    workspacePath: string;
    state?: "open" | "closed" | "merged" | "all";
  }): Promise<PullRequestSummary[]>;

  getCurrentPullRequest(params: {
    workspacePath: string;
  }): Promise<PullRequestSummary | null>;

  /** 平台侧 PR 文件清单与 patch（hunk 头），行级锚点校验的唯一依据。 */
  getPullRequestFiles(params: {
    workspacePath: string;
    ref: PullRequestRef;
  }): Promise<PullRequestFileSnapshot[]>;

  publishComment(params: {
    workspacePath: string;
    ref: PullRequestRef;
    body: string;
    anchor?: CommentAnchor;              // 缺省 = PR 级评论
    inReplyTo?: string;                  // 回复既有评论
  }): Promise<{ commentId: string; url: string }>;
}

/** 评论锚点：三级评论的差异全在这里，provider 层负责翻译成平台载荷。 */
export type CommentAnchor =
  | { kind: "file"; path: string }                     // 文件级
  | { kind: "line"; path: string; line: number; side: "left" | "right" }
  | { kind: "range"; path: string; startLine: number; endLine: number; side: "left" | "right" };
```

实现层 `PullRequestCliProvider` 负责调用 `gh` / `glab` 并解析 JSON 输出；两个 CLI 的差异收敛在这一层，UI 与 service 契约不感知。三级评论的落地方式见 D4。

**PR files 快照的数据形状**：

```ts
export interface PullRequestFileSnapshot {
  path: string;                         // 仓库相对路径
  status: "added" | "modified" | "removed" | "renamed" | "copied" | "changed";
  patch?: string | null;                // null = 二进制或超大文件，无可锚定行
  /** 由 patch 的 hunk 头解析出的可锚定行集合（新侧 / 旧侧） */
  anchorableLines?: { right: number[]; left: number[] };
}
```

`anchorableLines` 由 provider 解析 `patch` 的 `@@ -a,b +c,d @@` 得到：按 hunk 头给新侧行号播种，对上下文行（空格）与新增行（`+`）推进行号，跳过删除行（`-`）。**这是纯计算，不涉及任何行号重算**——GitHub 的 `line` 与 GitLab 的 `new_line` 就是文件新侧行号，与既有 `CodeReviewAnchor` 同坐标系（D4）。

### 6.2 Git 服务补齐写操作

`IGitService` 已有 `stagePaths` / `unstagePaths` / `discardPaths`，本设计只是**在 UI 放出入口**，不需要改服务契约。唯一需要补的是 `getDiff` 的批量形态：一次评审需要拿到一个范围内的完整 diff 文本，项目级评审一次要拿多个仓库的。

```ts
// 新增
getDiffText(params: {
  workspacePath: string;            // 仓库所在的工作区
  sourceId: "unstaged" | "staged" | "branch-comparison";
  baseRef?: string;
  headRef?: string;
}): Promise<{ text: string; files: string[]; additions: number; deletions: number }>;

getDiffTextBatch(params: {
  items: Array<{ workspacePath: string }>;
  sourceId: "unstaged" | "staged" | "branch-comparison";
}): Promise<Array<{
  workspacePath: string;
  text: string; files: string[]; additions: number; deletions: number;
  error?: string;
}>>;
```

批量只是单仓库方法的编排，不新增 git 命令语义；`getDiffTextBatch` 里单项失败只回 `error`，不中断整批。

### 6.3 评审作用域解析

作用域解析靠两个**既有**接口组合，不新造轮子：

| 能力 | 既有接口 | 用途 |
| --- | --- | --- |
| 仓库归属 | `IGitService.getRepositorySummary` → `repoRoot` / `isRepository` | 把一个 root 归到具体仓库 |
| 仓库种类 | `IGitService.getWorkspaceRepositoryInfo` → `kind` | 区分主工作树 / linked worktree / 非仓库 |

两者**都已在 `IGitService` 上**（`packages/services/src/git/git.ts:33-34`），v1 不新增 Git 侧方法。新增的只是一个纯编排服务：

```ts
interface IReviewScopeService {
  resolve(params: {
    scope: ReviewScope;                                     // PR 来源只允许仓库级作用域
    sourceId: "unstaged" | "staged" | "branch-comparison";
    baseRef?: string;                                       // 分支差异时用
    headRef?: string;
  }): Promise<ReviewPlan>;

  /** 范围计数预览（§4.1「范围计数必须在确认前可见」）：只探测归属与 isDirty，不拉 diff 全文。 */
  preview(params: { scope: ReviewScope }): Promise<{
    repoCount: number;      // 不含非仓库 root
    withChanges: number;
    skippedCount: number;
  }>;
}
```

实现要点：

1. 取 scope 对应的 root 列表：仓库级 → 当前 workspace 一个 root；项目级 → `VirtualProject.roots`（`packages/services/src/project-storage/repository-contract.ts:6-23`）。
2. 逐个 root 调 `getRepositorySummary` + `getWorkspaceRepositoryInfo`。
3. `isRepository === false` 或 `kind === "not-repository"` → 进 `skippedRoots`，不报错。
4. 按 `repoRoot` 去重；同一仓库再次出现时保留 `position` 最小的 root 作为工作区。
5. `kind === "linked-worktree"` 不与 `main-tree` 的同名仓库合并，单独成一个 plan 项。
6. 逐个 plan 项取 diff，单项失败只标记该 plan 项 `status: "failed"`，其余仓库照常评审。

**实现落点（2026-11-28）**：本节三个服务均已落地为 RPC 服务并注册进 Host：

- `packages/services/src/pull-request/`（模块 `pull-request`，频道 `pull-request`）：`IPullRequestService` + gh / glab provider；`anchorableLines` 纯解析带单测。
- `packages/services/src/review/`（模块 `review`，频道 `review-scope` / `review-history`）：`IReviewScopeService`（resolve + preview）与 `IReviewHistoryService`（评审历史登记 / findingId / 状态机 / 评论草稿）。
- `IGitService` 补 `getDiffText` / `getDiffTextBatch`（整仓 diff 文本，上限 8MB 报错不截断）。
- 评审会话创建编排（system prompt + `toolDenylist` + ReviewPlan 输入下发到会话）由 `reviewPrompt.ts` 提供格式化与常量，创建链路接入 session-control 是后续工作。

### 6.4 评审任务

评审不新增 service 方法，由会话体系承载：

- 创建会话：`session-control` 的 `CreateSession` + 评审专用 system prompt + 结构化输入。
- 输入即 §5.2 的 `ReviewPlan`（按仓库分节），一个会话覆盖 N 个仓库；分节头带仓库键（`repoRoot`），模型输出的每条发现须带 `repo` 参数指明归属。
- 产出：会话内通过既有结构化评论指令通道写回发现项，指令新增两个**可选**参数（指令参数是开放记录，解析器零改动，见 D3）：
  - `repo`：发现所属仓库键，取评审输入分节头里的 `repoRoot`。
  - `resolves`：复查时引用被解决的旧发现 `findingId`（见 §6.7），普通评审不带。
- **归属校验与降级**：Host 解析 `repo` 后必须校验它命中评审计划里的某个 `repoRoot`。不命中、或多仓库评审缺失该参数时：单仓库计划直接归属唯一仓库；多仓库计划标「归属不明」，UI 上由人指定——**不允许按文件名猜测**（跨仓库同名文件太常见）。
- **路径归一**：模型输出的 `file` 是相对会话 cwd（`workspacePath`）的路径。Host 按 §5.2 的 `workspaceInRepoPath` 归一成 repo 相对路径：cwd ≠ repoRoot 时先按 cwd 解析，文件不存在再按 repoRoot 解析；两者都失败走归属降级，不猜。
- 状态：发现项的 `state` 由 **Host 侧本地存储**维护（§6.7 状态机），不写回远端。

**只读强制（D2 的落地机制）**，三层组合，全部复用既有能力：

1. **工具面收口**：评审会话创建时带 `toolDenylist`，拒掉一切写类工具（本仓库的写类工具为 Edit / Write / ApplyPatch）。协议已支持——`createSession` 与 `resume` 都有 `toolAllowlist` / `toolDenylist`，且 resume 必须沿用 create 的工具面约束（否则冷恢复绕过 allow/deny）。
2. **Bash 只读策略**：评审会话的 Bash 走权限层只读判定——读命令自动放行，写命令**直接拒绝并说明「评审为只读」**，不弹审批挂起（评审是后台会话，挂起等审批等于评审卡死）。判定机制与既有只读特判（工具 `readOnly` 元数据、bash-permission 放行）同源。**2026-11-28 实现核查**：既有判定表（`bash-readonly-policy-git-subcommands-*`、`bash-readonly-policy-multiword-gh`）已覆盖评审所需的读命令集——`git diff / grep / log / show / status / rev-parse / rev-list / blame / ls-files` 与 `gh pr view / diff / list / checks`，无需新增条目。
3. **Prompt 约束**：评审 system prompt 声明只读边界（`packages/services/src/review/reviewPrompt.ts` 的 `REVIEW_SYSTEM_PROMPT`），但它是第三道而非唯一一道——前两层才是强制。

### 6.5 评论草稿存储

评论先落本地、再发布、发布后清除，因此需要一个草稿存储：

- 位置：`<dataBaseDir>/reviews/<workspaceKey>/drafts/`（与评审工作区同基目录，便于统一清理）。
- 内容：每条草稿一个文件，含锚点（文件 + 行区间）、正文、目标 PR 引用、创建时间。
- 生命周期：**发布成功后删除**；发布失败保留，可重试；用户手动丢弃时删除。
- 草稿是**本机状态**，不跨设备同步。
- v1 不做草稿的自动过期回收（清理时机留到后续）。

### 6.6 行级锚点的校验与降级

**前置：发布资格按评审来源限定。**

发现项只能发布到产生它的那份 diff 所对应的远端。本地 diff（未暂存 / 已暂存 / 分支差异）与 PR diff 是两份不同的变更集，本地发现的行号恰好落在 PR hunk 里纯属巧合，不能作为发布依据：

| 评审来源 | 可发布级别 |
| --- | --- |
| 当前 PR | PR 级 / 文件级 / 行级 |
| 未暂存 / 已暂存 / 分支差异 | 仅 PR 级；文件级 / 行级入口禁用，说明「本地变更尚未与 PR diff 对齐」 |

本地 diff 来源想发文件级 / 行级的正确路径：先提交推送，用「当前 PR」来源重新评审再发布——禁用提示里直接给这个入口，不提供绕过校验的捷径。下面的两道校验只作用于「当前 PR」来源的评审。

在此前提之下，行级评论发出去之前还要过两道校验。两道都过才发行级；任何一道不过，**明确降级并告知用户**，不允许猜。

**校验一：commit 是否对得上。**

GitHub 的 `commit_id` 要用 PR 的 head SHA。若评审所依据的 commit 与 PR 当前 head 不一致（PR 又推了新提交），文件行号会漂移，评论会挂到错的行。

- 评审时记录 `reviewedCommitSha`（评审输入对应的本地 HEAD）。
- 发布前对比 `ref.headSha`。
- 不一致 → **不发行级**，提示「PR 已有新提交，请重新评审后再发布」，并直接给「重新评审」入口。

**校验二：目标行是否可锚定。**

用 PR files 快照的 `anchorableLines` 判断：

| 情况 | 处理 |
| --- | --- |
| 行在 hunk 内（新增行 / 上下文行） | 发行级评论，`side: right` |
| 行是删除行 | 发行级评论，`side: left`（GitHub）/ `--old-line`（GitLab） |
| 行不在任何 hunk 内（未改动的代码） | **降级为文件级**，提示「该行不在本次改动范围，已作为文件级评论发布」 |
| 文件 `patch` 为 null（二进制 / 超大文件） | **降级为文件级** |
| 文件被重命名 | 用 PR files 给出的新路径 |

**不做猜测式降级**：把评论挂到「大概是这一行」的位置比不发更糟——同事会在错误的代码上讨论，整条线程失去意义。降级必须是**用户看得见的降级**（提示里写清降到了哪一级）。

**多行评论**：GitHub 用 `start_line` + `start_side` + `line` + `side`；GitLab 用 `glab mr note create --file <path> --line <start>:<end>`。两端点的行号都必须落在 `anchorableLines` 内。

**回复既有评论**：GitHub `POST .../pulls/{n}/comments/{comment_id}/replies`（`comment_id` 必须是**顶层评论**的 id，不能是回复的 id）；GitLab `glab mr note create --reply <discussionId>`。仓库里已有 GitHub 这条路径的用法先例（`apps/zcode-cli/packages/superpowers-plugin/skills/receiving-code-review/SKILL.md:205`）。

**force-push 会让行级评论变孤儿**：PR 被 force-push 后，既有行级评论在平台上会变成 outdated。这是平台行为，ZCode 控制不了；但发布前要检测到 head SHA 已变并提示「该 PR 已 force-push，请重新评审」。

### 6.7 findingId 生命周期与复查匹配

**findingId 怎么来**：发现项由 UI 侧既有解析器从会话文本投影（`buildAssistantCodeCommentCards` 链路，指令参数是开放记录，`repo` / `resolves` 自动带出），UI 调 `IReviewHistoryService.registerFindings` 登记，**Host 在登记时生成**（`finding-<sessionId>-<序号>`），随发现项一起持久化到评审历史（本机，`<dataBaseDir>/reviews/<workspaceHash>/history.json`）。归属校验（`repo` 参数 vs 计划 `repoRoot`）与路径归一也在登记时执行。ID 只要求「生成后不再变」，不要求内容派生——标题会被改写、锚点会漂移，只有 Host 持久化的记录是稳定的键。

**登记归属**：多仓库评审中 `repo` 参数不命中计划时，发现项以空 `repoRoot`（归属不明）落库，UI 上由人经 `updateFindingRepoRoot` 指定——不允许按文件名猜测（ATTR-01）。

**复查（CR-05）的匹配机制**：显式优先、兜底其次、绝不猜。

1. **显式匹配**：复查会话的输入带「待复查发现清单」（findingId + 文件 + 行区间 + 标题 + 正文），评审 prompt 要求模型对已修复的项输出带 `resolves: <findingId>` 的新发现（描述修复后的状态）；未修复的项正常输出新发现，不带 `resolves`。
2. **Host 兜底**：清单中某条旧发现，若既未被任何 `resolves` 引用，新评审也没有在其**同文件 + 行区间有交集**的位置产出新发现 → 视为已修复，置 `fixed`。
3. **不猜规则**：锚点失效的旧发现（文件被删、重命名）不自动置 `fixed`，保持 `open` 并在 UI 标注「锚点失效，需人工确认」；由人裁决，宁可多让人看一眼。

**状态机**：

```text
open ──(发起修复)──→ fixing ──(修复会话完成)──→ recheck
recheck ──(复查通过：显式 resolves 或兜底规则)──→ fixed
recheck ──(复查仍未过)──→ open（关联新发现）
open / recheck ──(人标记)──→ ignored / dismissed
```

修复会话失败或中断时 `fixing` 回退 `open`。`fixed` / `ignored` / `dismissed` 是终态，只有人能把终态拉回（纠正误标）。

## 7. 状态所有权

| 数据 | 权威所有者 | 说明 |
| --- | --- | --- |
| 评审过程与发现项原文 | CLI（与 session 同源） | 评审是一个会话，会话事实归 CLI |
| 发现项的仓库归属（`repoRoot`） | CLI（与 session 同源） | 发现项原文的一部分，随会话持久化 |
| 评审作用域解析结果（项目 → 仓库集合） | Host 派生态 | 每次评审现算、不落库；项目 roots 变了下次评审就变 |
| 评审历史（解析后的发现项 + `findingId`） | Host 本地存储 | 会话原文是权威事实，评审历史是可重建的投影；`findingId` 由 Host 生成后不再变（§6.7） |
| 发现项的本地标注状态（`state` 状态机，§6.7） | Host 本地存储 | 不写远端；不同步到其他设备 |
| 评论草稿 | Host 本地存储（数据目录） | 发布成功后清除；本机状态 |
| PR 事实（标题、状态、评论） | `IPullRequestService` 读取并缓存 | 缓存按 `workspaceKey` 隔离 |
| PR files 快照与可锚定行 | `IPullRequestService` 读取并缓存 | 行级锚点校验依据；按 PR head SHA 失效，head 变了要重拉 |
| 评论发布结果 | 远端平台 | 本地只留 commentId + url；发布成功后草稿即清除 |
| 工作区变更 | 既有 `IGitService` | 不变 |

隔离键统一使用 `workspaceIdentity?.trim() || workspacePath`。

**v1 范围约束**：评审、修复、评论草稿、发布全部在**本地工作区**执行与落地；不涉及远程工作区（SSH / WSL / Docker / 独立 Server），也不涉及跨设备同步。

## 8. 交互流程

### 8.1 一键 CR

```text
Git 菜单 → 发起代码评审
  → 选评审对象（作用域 × 变更来源，见 §4.1）
  → 创建评审会话（后台运行，用户可继续干别的）
  → 完成后 Review 侧栏出现发现清单
```

### 8.2 修复 CR 问题

```text
Review 侧栏 → 勾选若干发现 → 「修复选中」
  → 新建修复会话，输入 = 结构化发现清单（findingId + 文件 + 行 + 问题 + 建议）
  → 走普通权限模式，agent 自主完成这批修改
  → 完成后回到 Review 侧栏，发现项 state: open → fixing → recheck（§6.7 状态机）
  → 人点「重新评审」复查该范围，按 §6.7 的显式 + 兜底匹配关闭问题
```

修复由人发起、由 agent 自主执行；v1 不做自动多轮循环（见 §10）。

### 8.3 发布评论

```text
Review 侧栏 / diff 行内 → 写评论（本地草稿，落数据目录）
  → 人点「发布到 PR」
  → 逐条调用 publishComment（PR 级 / 文件级）
  → 成功项：记录 commentId + url，并删除该条本地草稿
  → 失败项：草稿保留，可重试
```

**发布永远由人触发**，agent 不代发、不自动发。

评论发布**不阻塞**本地评审流程：本地草稿先落，发布是显式动作，失败可重试，不丢内容。

**「diff 行内写评论」是新交互，不是现成能力**：现有 code-review 视图**显式禁用**行选择与行内评论（`previewPaneContent.tsx` 对 code-review source 置 `enableLineSelection: false`、`onSubmitCodeComment: undefined`）。「Review 侧栏 / diff 行内 → 写评论」里的「diff 行内」要在 diff 视图放开行级评论入口——交互形态复用普通代码视图既有的选区评论气泡（`onSubmitCodeComment` 链路），入口具体设计进 UI 稿；窄屏不提供（与 §4 双端范围一致）。

### 8.4 查看变更

- 本地变更：现有 Git pane 四个来源（`GitChangeSourceId = "unstaged" | "staged" | "branch" | "last-turn"`），不变。
- 远端 PR 变更：Git pane 增加第 5 个来源「当前 PR」，复用同一套文件列表与 diff 渲染（`DiffViewer` / `LightweightDiffPreview`）。这不是加一个枚举值那么简单，三个接缝必须写清：
  - **shared 契约变更**：`GitChangeSourceId` 在 `packages/shared/src/git.ts`，新增 `"pull-request"` 会波及 GitPane 全链路（来源列表、diff 缓存 key、事件与测试）。
  - **数据路径不同**：PR diff 不走 `IGitService`（本地 git 拿不到远端 PR diff），由 `IPullRequestService.getPullRequestFiles` 的 patch 拼接成 diff 文本；D4 的分页与 3000 文件上限在这里同样生效。
  - **缓存失效联动**：GitPane 的 diff 缓存 key 必须跟随 PR head SHA 失效（与 §7 快照失效同一规则），head 变了缓存不能沿用。

### 8.5 按项目评审

```text
Git 菜单 → 发起代码评审
  → 选作用域：当前项目（显示「3 个仓库 · 2 个有变更」）
  → 选变更来源：未暂存 / 已暂存 / 分支差异
  → 解析项目 roots → 逐个探测仓库 → 跳过非仓库 → 按 repoRoot 去重
  → 对每个有变更的仓库取 diff，拼成一份评审计划
  → 建**一个**评审会话（只读），输入 = 计划（按仓库分节）
  → 产出发现项，每条带 repoRoot
  → Review 侧栏按仓库分组展示
```

修复时（跨仓库选中）：

```text
Review 侧栏 → 勾选跨仓库的发现 → 「修复选中」
  → 按 repoRoot 分组
  → 每个仓库生成一个修复会话（cwd = 该仓库工作区）
  → agent 自主完成该仓库的这批修改
  → 各仓库独立复查
```

**零变更不空跑**：项目里没有变更的仓库不进评审计划；若整个项目都没有任何变更，「发起代码评审」禁用并说明原因，不产生空会话。

**一个仓库失败不影响其他**：某个仓库取 diff 失败（目录被删、仓库损坏），该仓库在计划里标 `failed` 并在 UI 上说明，其余仓库照常评审，agent 不需要猜为什么少了一块。

## 9. 评审目标：不在项目里的代码也能 CR

上一版把评审对象限定为「当前 workspace 的 diff」或「它关联的 PR」，这不覆盖真实场景：同事甩一个 PR 链接过来、评审一个开源仓库、复现上游 issue——这些代码**不在用户项目里**。

### 9.1 评审目标分类

| 类型 | 标识 | 需要克隆 | 需要项目 | 入口 |
| --- | --- | --- | --- | --- |
| 工作区变更 | 作用域（仓库 / 项目）+ 来源（diff） | 否 | 是（已有） | Git 菜单 |
| 关联 PR | 作用域（仓库）+ 来源（PR） | 否 | 是（已有） | Git 菜单 |
| **外部 PR** | URL（host / owner / repo / number） | 只读否，修复才需要 | 否 | **命令中心粘贴链接**、会话内贴链接 |
| **外部仓库 / 分支** | repo URL + ref | 是 | 否 | 命令中心 |

外部目标也走 §5.1 的统一模型——`ReviewTarget` 的 `external-repo` 分支已在 §5.1 定义，此处不再重复。其中 `external-repo` 的 `repoRoot` 是浅克隆后的本地路径（§9.3）；它的 `source` 可以是 `{ kind: "pull-request", ref }`（外部 PR）或 `{ kind: "diff", sourceId }`（外部分支）。粘贴链接时先按 URL 归一，再落进这两个分支之一。

### 9.2 只读外部评审不需要克隆

`gh pr diff <url>` / `gh api repos/{owner}/{repo}/pulls/{n}/files` 可以直接取到 diff 与文件列表，**不需要克隆仓库**。这让「只评审、不动手」的成本降到最低，也避免了把别人的仓库写进本地磁盘。

只读评审的会话归属：使用当前打开的工作区作为 cwd，会话标记为 `WorkspacePurpose = "conversation"`（非项目会话，`packages/shared/src/workspacePurpose.ts` 已定义这个概念），不写入项目树。

### 9.3 需要修复时才克隆到「评审工作区」

用户选择修复时，才把目标仓库拉下来：

- 路径：`<dataBaseDir>/reviews/<host>-<owner>-<repo>-<pr>`，与用户数据同基目录，便于统一清理。
- 克隆：`git clone --filter=blob:none` + `gh pr checkout`，浅克隆，只取 PR 分支。
- **不进项目树**：评审工作区不是项目，任务表的 `project_id` 留空即可（schema 里该列可空）。
- **一键转正**：面板上提供「保存为项目」，落地时可直接选分类（见 [project-catalog-design.md](./project-catalog-design.md)）。
- 清理：纳入设置 →「项目管理」的「疑似不再使用」判定，同批清理。

### 9.4 入口设计

1. **命令中心**（`packages/ui/src/quickpick/`，已有 `CommandInput`）粘贴链接 → 识别为 PR / 仓库 → 给出「只读评审」「克隆并评审」两个选项。
2. **会话内直接贴链接**：agent 通过 `gh` 直接处理，零 UI，最自然的一条路。
3. **Git 菜单 →「评审其他 PR / 仓库…」**：在已有工作区里评审别的 PR。

### 9.5 失败与降级

- 链接不是 PR 而是仓库 / 分支 → 提示可选「只读浏览」或「克隆后评审」，不擅自克隆。
- 私有仓库未登录 → 明确报错并指向 `gh auth login`，不静默失败。
- 跨平台链接（GitHub 评 GitLab）→ 按 URL 推断 host，不依赖当前 workspace 的 remote。

## 10. 自主修复：v1 不实现，后续走技能或工作流

原始诉求是「agent 自己决定怎么修、修完自己复查、不过再修」。**v1 不实现自动循环这一层。**

### 10.1 v1 的「修复」是什么

v1 的「修复选中问题」保持为**人工发起的一次 agent 修复任务**：

- 人勾选发现 → 点「修复选中」→ 新建会话，输入是结构化发现清单。
- agent 自主完成这批修改——**怎么改是 agent 的事**，不需要人逐条确认。
- 完成后发现项标为「待复查」；人点「重新评审」复查该范围，问题消失则置为 `fixed`。

即：**单次修复的自主性 v1 就有，多轮自动循环 v1 不做。**

### 10.2 后续怎么承载

后续通过**技能（skill）或声明式工作流**实现，产品侧不新增内置工作流 kind：

| 能力 | 已有地基 | v1 是否要动 |
| --- | --- | --- |
| 阶段编排 | `WorkflowDefinition` 通用契约，阶段行为支持 `agent / scheduled_graph / critic / complete` | 否 |
| 复查回环 | `/expert` 的 critic 回环：critic 返回 `verdict=fail` → `reopen_node` 重开终态节点 → 下一轮 actor 带 blockers 重跑（`apps/zcode-cli/docs/design/v2/expert-workflow.md:245-276`） | 否 |
| 用户自建 | 声明式工作流（`docs/declarative-workflows.md`） | 否 |

v1 只需要为后续留两个接口，不实现它们：

1. **发现项可被技能 / 工作流读取**——发现项已带稳定的 `findingId`、文件、行区间与正文，足够作为技能输入。
2. **修复结果可被复查回写**——发现项的 `state` 是 Host 侧本地标注，复查流程只需回写这个字段。

### 10.3 v1 明确不做的

- 不做自动多轮修复循环（修复 → 复查 → 再修）。
- 不做修复预算：轮次上限、token 上限、成本封顶都不在 v1 设计里；后续由技能 / 工作流自带约束。
- 不做「修复强度档位」选择器（suggest / fix-local / fix-and-commit）——v1 只有一种：人工发起、agent 自主执行本次修改。
- 不做修复运行态面板（轮次视图、blockers 回灌视图）。

### 10.4 仍然成立的信任边界

即便 v1 没有自动循环，这三条边界现在就写死，后续技能 / 工作流也要遵守：

- agent 不 push、不 merge、不建 PR。
- agent 不发评论——评论永远由人点「发布」。
- agent 的修复只落在本地工作区，产物由人决定是否 commit。

### 10.5 连带影响

- 评审历史是**本机**状态，不跨设备同步。
- 评审工作区（外部仓库克隆）的清理要并入设置 →「项目管理」的「疑似不再使用」判定。
- 「保存为项目」要能同时选分类。

## 11. 验收场景

| ID | 场景 | 断言 |
| --- | --- | --- |
| CR-01 | 对未暂存变更发起评审 | 生成评审会话，产出 ≥1 条发现，发现项含文件与行号 |
| CR-02 | 发现项锚点正确 | 打开发现项跳转到对应文件对应行区间（复用 `CodeReviewAnchor` 渲染） |
| CR-03 | 评审为只读 | 评审会话内写操作被拒（工具面 denylist + Bash 只读策略，§6.4），无 commit / push 发生 |
| CR-04 | 修复选中问题 | 修复会话输入包含全部选中发现的 `findingId`、文件与行；完成后发现项进入 recheck |
| CR-05 | 复查关闭问题 | 人点「重新评审」后按 §6.7 匹配机制关闭发现：显式 resolves 或兜底规则命中则置 fixed |
| CR-06 | 无 gh / glab | 菜单「评审 / 协作」组禁用并显示安装 / 登录指引，不出现未捕获错误 |
| CR-07 | 无 PR 上下文 | 「发布评论」「创建 PR」禁用，提示当前分支没有关联 PR |
| CR-08 | 评论发布失败 | 评论草稿保留在本地，失败项可重试，已发布项不重复发布 |
| CR-09 | 磁盘态不外发 | 未点击「发布到 PR」时，任何评论内容都不出现在远端平台 |
| CR-10 | 评论发布后清除 | 发布成功后对应草稿从 `<dataBaseDir>/reviews/…` 删除，失败与未发布的草稿仍在 |
| EXT-01 | 外部 PR 免加项目 | 命令中心粘贴 PR 链接即可进入评审，全程不需要把仓库加进项目列表 |
| EXT-02 | 只读不落盘 | 只读外部评审不产生任何本地克隆目录 |
| EXT-03 | 修复才克隆 | 选择修复后才克隆，且克隆目录不进项目树，`project_id` 为空 |
| EXT-04 | 一键转正 | 评审工作区可一键保存为正式项目，并同时选择分类 |
| EXT-05 | 链接类型识别 | 仓库链接不会被当作 PR 处理，给出「只读浏览 / 克隆后评审」选项 |
| EXT-06 | 私有仓库未登录 | 明确报错并指向 `gh auth login`，不静默失败 |
| FIX-01 | 单次自主修复 | 人点一次「修复选中」，agent 自主完成这批修改，中途不再逐条要人确认 |
| FIX-02 | 复查由人触发 | 不会自动重跑修复；「重新评审」是显式点击，不存在自动循环 |
| FIX-03 | 不自动推送 | 修复会话不会 push / merge / 建 PR，产物停在本地由人决定 |
| PUB-01 | 人工发布 | 评论只能由人点「发布到 PR」触发，agent 侧没有自动发布路径 |
| PUB-02 | 发布失败可重试 | 失败草稿保留在数据目录，重试不丢内容 |
| LINE-01 | 行级锚点落在正确行 | 评论出现在 PR diff 的目标行上，不是邻近行；文件级评论挂在文件上 |
| LINE-02 | 未改动行降级 | 评论目标是未改动的行时，发布为文件级评论并提示已降级，不挂到猜的行 |
| LINE-03 | 二进制 / 超大文件降级 | `patch` 为 null 的文件发文件级评论，不报错 |
| LINE-04 | commit 不一致拦截 | PR head 与评审时的 commit 不一致时不发行级，提示重新评审并给入口 |
| LINE-05 | 删除行评论 | 评论目标是删除行时落在旧侧（`side: left` / `--old-line`） |
| LINE-06 | 多行区间 | 选中的多行区间评论落在起止行之间，两端点均可锚定 |
| LINE-07 | 平台一致 | GitHub 与 GitLab 同一份发现项发布后锚定到同一行 |
| LINE-08 | 回复线程 | 回复既有行级评论进原线程，不新开顶层评论 |
| LINE-09 | 行级也不外发 | 未点「发布」时，行级评论不出现在平台；草稿仍在数据目录 |
| SCOPE-01 | 仓库级评审 | 作用域选「当前仓库」时只评审该仓库的变更，所有发现项 `repoRoot` 都是它 |
| SCOPE-02 | 项目级评审 | 作用域选「当前项目」时，项目下所有有变更的仓库都被评审，一个会话产出全部发现项 |
| SCOPE-03 | 非仓库 root 跳过 | 项目里的纯文档目录 root 不计入仓库数、不报错，UI 上以灰字说明被跳过 |
| SCOPE-04 | 同仓库去重 | 项目里两个 root 指向同一仓库时只评审一次，不产生两份重复发现 |
| SCOPE-05 | linked worktree 单独识别 | linked worktree 与主工作树分开计入，互不合并 |
| SCOPE-06 | 跨仓库定位 | 点击属于另一个仓库的发现项，跳到那个仓库的文件与行，不串到同名文件 |
| SCOPE-07 | 修复按仓库拆分 | 跨两个仓库勾选发现项点「修复选中」，生成两个修复会话，各自只改自己的仓库 |
| SCOPE-08 | 零变更不空跑 | 项目内所有仓库都没有变更时评审入口禁用并说明原因，不产生空会话 |
| SCOPE-09 | 范围计数前置可见 | 选项目作用域时，确认前就显示「N 个仓库 · M 个有变更」 |
| SCOPE-10 | 单仓库失败不阻断 | 项目里某个仓库取 diff 失败时该仓库标 failed 并说明，其余仓库照常评审 |
| SCOPE-11 | 超限不静默截断 | 聚合 diff 超过硬阈值时拒绝创建会话并提示按仓库拆开；超软阈值时先提示后确认，任何情况下都不做部分截断 |
| PUB-03 | 发布资格按来源限定 | 本地 diff 来源的发现，文件级 / 行级发布入口禁用并给出「重新评审」路径，仅可发 PR 级 |
| RO-01 | 工具面收口 | 评审会话创建与冷恢复 resume 均带同一 `toolDenylist`，写类工具不可用 |
| ATTR-01 | 多仓库归属校验 | 多仓库评审中 `repo` 参数缺失或不命中计划仓库时标「归属不明」由人指定，不按文件名猜测 |
| MATCH-01 | 复查显式匹配 | 复查会话输出带 `resolves` 引用旧发现，被引用的旧发现置 fixed |
| MATCH-02 | 复查兜底匹配 | 旧发现未被 `resolves` 引用且新评审在其行区间无新发现时，由兜底规则置 fixed |
| MATCH-03 | 锚点失效不猜 | 旧发现的文件被删除时复查不自动置 fixed，保持 open 并提示人工确认 |

## 12. 风险与未决问题

### 风险

- **CLI 依赖**：用户没装 `gh` / `glab` 时评审与评论不可用。缓解：明确降级引导；后续可加「安装并登录」的一键引导。
- **平台差异**：GitHub / GitLab 的评论 API 与字段不完全一致，收敛在 `PullRequestCliProvider`；UI 不暴露平台差异。
- **评审质量**：发现项质量取决于模型与评审 prompt，需要按仓库语言调优，并把误报率纳入验收。
- **草稿残留**：草稿发布后删除，但未发布 / 发布失败的草稿会留在数据目录。v1 不做自动过期回收，需要在设置里给一个「清理评论草稿」的入口。
- **范围收窄的代价**：v1 不做远程工作区与跨设备同步，多端用户会看到「手机上没有刚做的评审」「另一台设备上没有分类」。这是有意取舍，需要在发版说明里讲清楚。
- **项目级评审的输入膨胀**：项目下仓库多、变更大时，一次评审的 diff 体积会超出模型的合理输入。v1 不做静默截断（截断会让评审悄悄漏掉代码），而是超限时明确拒绝并提示按仓库拆开——见未决问题 5。
- **行级评论会随 PR 演化失效**：PR 一旦 force-push，平台上既有的行级评论会变成 outdated。ZCode 控制不了这个，只能在发布前检测 head SHA 变化并拦截。代价是用户会频繁遇到「请重新评审」。
- **GitHub files 接口有规模上限**：单个 PR 最多 3000 个文件，`gh api` 默认 30 条一页，必须分页拉全；超大 PR 的拉取本身就有成本。
- **行级评论的降级路径必须看得见**：未改动行、二进制文件、重命名文件都会退到文件级。如果降级提示做得不显眼，用户会以为评论精确落行了——这比不发更糟。

### 未决问题（需要拍板）

1. **是否要内置 GitHub Token 托管**？如果目标用户是「没装 CLI 的企业团队」，方案 B 不成立，需要提前做方案 A（并接受新增的凭据安全面）。
2. **PR 级评论是否允许直接以 agent 身份发出**？若允许，需要一个「agent 身份」设置与审计记录；若不允许，必须由人确认后才能发。
3. **外部评审工作区默认放哪**？`<dataBaseDir>/reviews/` 与系统临时目录各有代价：前者持久但占磁盘、需清理；后者用完即走但重启后找不到、无法续跑。
4. **「发布」的落点是直接调 `gh` / `glab`，还是只把评论复制出来让人自己去贴？** 行级评论进 v1 之后，这条基本被逼死——行级锚点没法靠复制粘贴传递，只能直接调 API。所以只剩一个残余问题：**PR 级 / 文件级**要不要保留「只复制不发布」作为无 CLI 时的兜底？
5. **聚合会话的 diff 体量阈值定多少？** 机制已定（软阈值提示确认 / 硬阈值拒绝，§5.3），只差数值：软阈值是按行数还是按 token 估？硬阈值取模型上下文窗口的几成？这两个数需要拿真实 diff 体量分布来定。
