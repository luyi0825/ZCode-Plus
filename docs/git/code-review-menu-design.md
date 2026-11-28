# ZCode 代码评审（CR）设计

> 状态：v6（2026-11-29）。主轴收敛为「问题 → 修复 → 解决」，CR 的终点是修复解决问题，发评论只是手段之一。
> 本轮交互收口：① 原型默认低亮度深色背景，不使用纯白页面；② 按项目改为目录优先，每个目录可单独 CR / 单独修复，联合 CR 仅为可选批量动作；③ **发起 CR 前**选择「本地修复 / 发布评论」，发现项继承该处理意图，评审后仍可逐条调整；④ AI 发现项与 Git 评论分页，跨页选择保留；⑤ 修复方案执行前可编辑，并支持用户补充说明，补充内容进入修复会话并随问题留痕。
> v5 保留决策：① 问题两来源（AI 发现项 / Git 评论）归属不同、不合并，但共享修复闭环；② Git 评论支持「让 AI 修复 → 回复 + 平台 resolve」；③ 审查中心为对象工作台唯一导航，外部链接单入口；④ 自动发表显式 opt-in；⑤ 仓库与项目解耦、远程免 clone；⑥ 修复执行只到待确认，人查看方案确认才已修复；⑦ disposition 与修复进度正交。
> 关联文档：[Git UI 开发现状](./ui-shell.md)、[Git 架构设计](./architecture.md)、[Git 需求](./requirements.md)。
> 交互原型（设计资产，浏览器直接打开可点）：[prototype/code-review-ui.html](./prototype/code-review-ui.html)。

## 1. 主轴：问题 → 修复 → 解决

**CR 的终点是「找出问题 → 修复 → 解决」，不是发评论。** 发评论只是把问题传递给别人的一种手段。问题有两个来源，方向相反、归属不同，**不合并成一个列表**，但都进同一个修复闭环：

| 问题来源 | 谁产生 | 归属 | 进入修复 | 解决方式 |
| --- | --- | --- | --- | --- |
| **AI 发现项** | 我发起 AI CR | 我这次评审（锚定被评的 diff / MR），本地结构化记录，生命周期跟评审走 | 让 AI 修复 / 人工 | 修复 → 待确认 → 确认 `fixed` |
| **Git 评论** | 别人 CR 我的代码 | 仓库 / MR 的协作事实，远端持久、带线程，不隶属我某次评审 | 让 AI 修复 / 人工 | 修复 → 待确认 → 确认（回复原线程 + 平台 resolve） |

```text
来源一（我主动 CR）：我让 AI CR 代码 → 发现项 → 我修复 → 待确认 → 确认解决
来源二（别人 CR 我）：别人评审 → 评论发布到仓库 MR → 我读到 → 我修复 → 待确认 → 确认（回复 + resolve）
反方向（我是 reviewer）：我 CR 别人的 MR → 发现问题 → 发布评论到仓库 → 别人修复
```

两条来源汇到同一闭环：**问题 → 让 AI 修复 → 待确认 → 确认解决**。AI 发现项与他人的评论之所以不合并，是因为所有权不同：前者是「我这次评审的产物」，后者是「仓库的协作事实」；硬塞进一个列表会搅乱归属与生命周期。它们各自保持归属，共享「让 AI 修复」能力。

### 1.1 入口路径（五条场景）

到达评审对象的路径有五条，但对象本质只有两类：**本地变更** 与 **MR**（S2/S3/S4 只是到达 MR 的不同路径）。

| # | 场景 | 评审对象 | 需要本地 clone | 需要项目 | 入口 |
| --- | --- | --- | --- | --- | --- |
| **S1** | 本地改动未提交的 | 工作区 diff（未暂存 / 已暂存 / 分支差异） | 已有 | 否 | 工作台「按仓库→本地未提交变更」/「按项目→未暂存」/ Git 中心 |
| **S2** | 按 ZCode 项目里的仓库 CR 其 MR | 项目下各仓库的开放 MR | 已有 | 是（项目只是容器） | 工作台「按仓库」 |
| **S3** | 别人发来的 MR 链接 | 链接指向的 MR | **否**（只读免 clone） | 否 | 「+ 评审链接」 |
| **S4** | 按 git 仓库 CR 任意 MR | 任意仓库（本地或远程 URL）的任意 MR | 远程否 / 本地已有 | 否 | 工作台「按仓库」+ 评审链接（添加仓库） |
| **S5** | 对任何对象：看问题 → 修复 → 解决 | 任一 MR / 本地变更 | 同上 | 否 | 工作台详情面板 |

**S5 是贯穿所有来源的统一问题工作台**，不是第六个独立入口：

```text
打开一个对象（来自 S1~S4 任一途径）
  → 看代码变更（diff）
  → 问题两来源各自独立：
      ├─ Git 评论（仓库协作事实）：看 → 让 AI 修复 → 回复 + 平台 resolve
      └─ AI 发现项：让 AI CR（只读会话）产出 → 让 AI 修复 → 复查 fixed
  → （我作为 reviewer 时）把发现项发布评论到仓库给别人修：
      ├─ 确认后发表（默认）
      └─ 自动发表（opt-in）
```

S1 本地变更没有 MR，**不发表评论**，只做 AI CR → 发现项 → 修复（见 §4、§9.1）。

## 2. 核心概念：仓库 ≠ 项目

这是 v3 最重要的澄清，也是 S2 / S4 的基础。

- **仓库（repository）是独立实体**，身份键是：
  - 本地仓库：`repoRoot`（git 根目录，由 `IGitService.getRepositorySummary` 探测）。
  - 远程仓库：`host + hostname + owner + repo`（如 `gitlab + git.n.xiaomi.com + mit/hr/hr-basic/hrod + hrod-ng`）。
- **项目（project）只是 ZCode 的组织容器**：一个项目挂若干 roots，root 可能是仓库、也可能根本不是 git 目录。项目不拥有仓库，仓库可以不属于任何项目。
- 因此「按仓库看 MR」的仓库集合 **不等于** 项目列表：

| 仓库来源 | 如何进入仓库集合 | 身份键 |
| --- | --- | --- |
| 当前工作区 | `getRepositorySummary(workspacePath)` 探测 | `repoRoot` |
| 项目 roots | 逐个 root 探测 `.git`，**跳过非仓库**，**按 `repoRoot` 去重** | `repoRoot` |
| 用户添加的远程仓库 | 粘贴仓库 URL → 解析 `host/owner/repo` → 存入仓库注册表 | `host+hostname+owner+repo` |

**三条解析铁律**（沿用 v2，已实现）：

1. 非仓库 root（`isRepository === false`）不参与，不计入仓库数，不报错。
2. 同一仓库被多个项目 / root 引用时按 `repoRoot` 去重，只展示一条。
3. linked worktree 与主工作树分开识别，不合并。

远程仓库与本地仓库可能指向同一个托管仓库（例如本地 clone 了 hrod-ng，又添加了它的 URL）。v1 不做两者的自动合并（身份键不同），UI 上各自一条；后续可按 `origin` remote URL 归一（见 §16 未决）。

## 3. 入口与信息架构

### 3.1 审查中心（左上角独立入口，已实现）

左侧导航「新建任务」下方「审查」（`data-testid="review-center-sidebar-open"`），主视图 id `review`。这是 CR 的**主入口**，独立于任何工作区 / 项目——没建项目、没开工作区也能进。

**审查中心 = 对象工作台（唯一导航）。** 主角是「评审对象」（本地变更 / MR），不是历史记录——用户想的是「我要 CR 这个 MR」，不是「翻历史」。**不设独立「历史」导航**（用户裁决）：评审记录的问题状态归到工作台对应对象下，点对象即加载已有状态；记录原文归评审会话，可追溯但不作为导航实体。

```text
审查中心
├─ 头部：标题 + 对象模式 [按仓库 | 按项目] + [评审链接] + [刷新]
├─ 对象工作台（唯一导航）
│   ├─ 按仓库：左列仓库（本地探测 + 远程注册表）→ 右列「本地未提交变更」来源入口（仅本地仓库）+ MR 列表（每行两个独立徽章「Git 评论 N 待解决 · CR M 待修复」）→ 点来源 / MR 加载已有问题状态进详情
│   ├─ 按项目：左列项目（N 仓库 · M 有变更 · 问题 X 未解决 Y 已解决 Z）→ 右列目录列表（每个目录直接提供 [单独 CR] / [修复此目录]）+ 项目问题汇总；[联合 CR 整个项目] 是可选批量动作
│   └─ 详情面板（问题工作台，S5）：
│       ├─ 评审工作流条：选工作流 + [CR 后：本地修复 | 发布评论] + [自定义提示词] + [让 AI CR / 重新评审]（运行中「AI 评审中…」）
│       ├─ 代码变更（MR diff / 本地 diff，文件清单 + 行级 patch）
│       ├─ Git 评论（仓库协作事实）：看 → 让 AI 修复 → 待确认 → 确认（回复 + 平台 resolve）；分页展示
│       ├─ AI 发现项（我这次评审产物，按仓库/文件分组）：让 AI 修复 → 待确认 → 确认 fixed；分页展示，跨页选择保留
│       └─ 评论草稿（待发布 / 已发布；本地变更来源无此项）
└─ 评审链接（唯一链接入口）：粘贴 MR / 仓库 URL → 识别 → [只读评审] / [克隆并评审]；添加远程仓库也走此弹层
```

**工作台加载已有状态**（取代历史导航的关键）：点 MR / 本地 / 项目时，若该对象已有评审记录则**复用其问题状态**（发现项 / 修复态 / 草稿），不新建空记录；无记录才登记新评审。记录不再是需要翻找的独立实体，而是对象当前状态的一部分——「历史」与工作台「打开」的重复由此消除。

**链接单入口**（用户裁决）：头部「评审链接」是粘贴外部 MR / 仓库 URL 的唯一入口（S3/S4）。仓库列表不再另设「添加」按钮——它与「评审链接」打开同一弹层，属重复入口，已删；添加远程仓库经此弹层解析 identity 后注册（§7.1）。

**本地变更降为变更来源，不单列页签**（用户裁决）：模式只留「按仓库 / 按项目」两个**对象粒度**。「本地未提交变更」是仓库 / 项目的一种**变更来源**（未暂存 diff），不是独立对象——按仓库里每个本地仓库带「本地未提交变更」入口（与 MR 列表并列），按项目来源选「未暂存」即联合 CR 本地。项目可能有 git 也可能没 git（非 git 目录跳过），本地变更只对有 git 的仓库有意义，故依附于仓库 / 项目而非单列。无项目时按仓库本地探测仍可用，不建项目也能 CR 本地（沿用无项目门禁裁决）。

**「按仓库」与「按项目」分开**（用户裁决）：多服务场景下一个项目的代码是关联的，需要跨多个仓库联合看 / 联合 CR，所以项目维度独立成模式，不并进仓库选择器。项目只是仓库的集合视图，但「联合 CR」是它独有的可选批量动作，不是进入项目后的唯一动作。

**项目详情目录优先**：进入项目后直接平铺项目 roots / 仓库目录，不先强制进入联合评审。每个目录卡片直接提供「单独 CR」；已有发现项时同时提供「修复此目录」，只勾选并处理该目录归属的问题。单独 CR / 修复使用该目录对应的 `repoRoot + workspacePath`，不创建项目聚合会话；非 git 目录只说明跳过原因，不提供 CR。需要跨目录看关联问题时才勾选多个目录或点「联合 CR 整个项目」。

**标星与搜索**（仓库多时快速定位）：仓库列表与 MR 列表都支持① 搜索（仓库按名 / 路径，MR 按标题 / 编号）② 标星（每行星标 toggle，标星项置顶）③「只看标星」筛选。标星是本机偏好（随仓库注册表 / 本机存储），不写远端。

无工作区时顶部显示提示条（不阻断）：外部 MR 照常评审；只有需要本地 git 的能力（本地 diff、当前分支 PR 解析）自然返回空。

**「按项目」联合 CR + 问题聚合**：左列项目卡片显示「N 个仓库 · M 个有变更 · 问题 X · 未解决 Y · 已解决 Z」；右列顶部项目问题汇总条（待修复 / 修复中 / 待确认 / 已解决 / 已发布 / 已关闭，按项目下各仓库归属汇总），再展开各仓库的变更计数、跳过项与每仓库问题计数（未解决 / 已解决）。选变更来源（未暂存 / 已暂存 / 分支差异，项目级不支持「当前 MR」），点「联合 CR 整个项目」建**一个**只读聚合会话覆盖所有有变更的仓库（D7）。发现项按 `repoRoot` 分组展示，修复按仓库拆会话。零变更不空跑，超体量阈值拒绝并提示拆开（§4 S1、§10.3）。**项目级必须能直接看到「有多少问题解决 / 没解决」**，不用点进详情（用户裁决）。

### 3.2 Git 中心（上下文入口，保留）

`GitActionMenu` 下拉保留「发起代码评审」（S1 上下文入口，默认当前仓库 + 当前变更来源）。评审对象选择器（作用域 × 变更来源）沿用 v2 §4.1，已实现。

### 3.3 设置 →「代码评审」分区（待实现）

| 设置项 | 取值 | 默认 |
| --- | --- | --- |
| 评论发布模式 | 确认后发表 / 自动发表 | 确认后发表 |
| 自动发表最低优先级 | 全部 / 仅 P0+P1 / 仅 P0 | 全部 |
| 评审工作流 | 内置 prompt / 指定技能（并入首条输入） | 内置 prompt |
| 自定义提示词 | 评审时追加自己的评审要求（并入首条输入），按评审对象本机保存 | 空 |
| gh / glab 状态 | 各 host 的安装 / 登录状态 + 指引 | — |

「评审工作流」当前 `REVIEW_SYSTEM_PROMPT` 硬编码（`packages/services/src/review/reviewPrompt.ts`）；做成设置项前必须先有执行模型，否则是空壳（见 §14 待补）。

**自定义提示词**（用户裁决：「CR 应该支持自己增加提示词」）：评审工作流条提供「自定义提示词」展开 textarea，用户追加自己的评审要求（如「重点看并发与鉴权」「忽略命名 nit」「按团队规范检查错误处理」）。它与所选工作流（内置 prompt / 技能）**合并进评审首条输入**，不替换工作流；**只读约束（§12）不被自定义提示词覆盖**（提示词里写「可以改代码」也无效）。按评审对象本机保存，重开对象时带回；设置页可管理常用提示词预设（待实现）。

## 4. S1：本地未提交改动

**对象**：当前工作区（或项目聚合）的 diff。来源三选一：未暂存 / 已暂存 / 分支差异。**入口**：本地变更是变更来源而非独立页签（§3.1）——按仓库点本地仓库的「本地未提交变更」入口，或按项目选「未暂存」联合 CR；Git 中心亦可发起。

**流程**（已实现）：

```text
Git 中心 → 发起代码评审 → 选作用域 × 来源
  → IReviewScopeService.resolve 生成 ReviewPlan（按 repoRoot 去重、跳过非仓库）
  → createSession（只读评审会话，输入 = 计划按仓库分节）
  → registerReview 登记空记录
  → 会话产出 ::code-comment → registerFindings 回填（findingId 由 Host 生成）
  → 审查中心展示发现项
```

**不发表评论**：本地未提交变更没有对应 MR，S1 只做「让 AI CR 未提交代码」+「让 AI 修复发现项」，**不提供评论发表入口**（无 MR 可发）。发现项详情底部只有「直接修复 / 出方案」，没有「发布到 MR / 自动发表」。想发评论的正确路径：先提交推送形成 MR，再用 S2/S3/S4 的 MR 来源评审后发布（§9.1）。

**让 AI 修复**：勾选发现项 →「直接修复 / 出方案」→ 新建修复会话（输入 = findingId + 文件 + 行 + 问题清单，跨仓库按仓库拆会话）→ 执行推进到「待确认」并落地方案 + diff → 人查看修复方案确认 →「已修复」（§8.4、§10.4）。修复只落本地工作区，不 push / merge / 建 MR（D6、§8.2）。此动作对所有来源的发现项可用（S1~S4）。

**项目聚合**：作用域选「当前项目」时，一个只读会话覆盖项目下所有有变更的仓库（D7）；发现项带 `repoRoot` 归属；修复按仓库拆会话。零变更不空跑，超体量阈值拒绝并提示拆开（§10.3）。

## 5. S2：按项目里的仓库 CR 其 MR

**对象**：项目下各本地仓库的开放 MR。

**流程**（仓库探测已实现，MR 列表已实现，选中 MR 评审待接）：

```text
审查中心 → 按仓库看 MR
  → 仓库集合 = 当前工作区 + 项目 roots 探测（§2 三铁律）
  → 每个仓库 IPullRequestService.listPullRequests({ workspacePath, state: "open" })
  → 点某个 MR → 进入 S5 统一工作流（来源 = pull-request，本地 cwd 可用）
```

本地仓库的 MR 评审有天然优势：cwd 就是该仓库工作区，`gh pr diff` / `glab mr diff` 直接可用，行级发布的 commit 校验也有本地 HEAD 可比对。

## 6. S3：别人发来的 MR 链接

**对象**：链接指向的 MR，**不需要 clone、不需要项目、不需要开工作区**。

**链接识别**（已实现，`packages/ui/src/review-center/parseReviewUrl.ts`）：

- 不限定托管域名：GitHub / GitHub Enterprise / GitLab / 自建 GitLab（如 `git.n.xiaomi.com`）都识别。
- MR：GitHub `/owner/repo/pull/123`；GitLab `group/subgroup/project/-/merge_requests/123`。
- 仓库：任意域名，最后一段为仓库名，前面为 owner / 组路径。
- 输出 `ReviewLinkTarget`（`platform / host / owner / repo / number?`）。

**免 clone 评审的关键事实**：`gh` / `glab` 带 `--repo` 参数时**不依赖本地 git 仓库**，直接走平台 API：

| 能力 | GitHub | GitLab |
| --- | --- | --- |
| 列 MR | `gh pr list --repo <owner>/<repo>` | `glab mr list --repo <group>/<project>` |
| 看 MR 元信息 | `gh pr view <n> --repo …` | `glab mr view <iid> --repo …` |
| 取 diff | `gh pr diff <n> --repo …` | `glab mr diff <iid> --repo …` |
| 看评论 | `gh api repos/{o}/{r}/pulls/{n}/comments` 等 | `glab api projects/{id}/merge_requests/{iid}/notes` 等 |
| 发评论 | `gh pr comment` / `gh api …/comments` | `glab mr note create` |

自建实例通过 host 环境变量切换：GitHub `GH_HOST=<hostname>`，GitLab `GITLAB_HOST=<hostname>`；前提是该 hostname 已 `gh auth login --hostname` / `glab auth login --hostname`。未登录 → 明确报错并给登录指引，不静默失败。

**外部评审会话的 cwd**（拍板 v2 未决问题 3）：用 `<dataBaseDir>/reviews/external/`——一个稳定的空目录，非 git、非项目。评审输入自包含 diff 文本（来自 `gh pr diff`），会话不需要在 cwd 里跑 git；只读强制照常生效。选这个目录而非系统临时目录，是为了重启后仍可续跑、可统一清理。

**流程**（识别已实现，免 clone 评审待接）：

```text
+ 评审链接 → 粘贴 URL → parseReviewUrl 识别
  → [只读评审]：resolvePullRequestUrl 取 MR 元信息 + diff（--repo，免 clone）
      → 建外部评审会话（cwd = reviews/external）→ S5 工作流
  → [克隆并评审]：git clone --filter=blob:none + checkout MR 分支到 reviews/<host>-<owner>-<repo>-<n>
      → 建本地评审会话 → S5 工作流（可修复）
```

「只读评审」不产生任何 clone 目录；「克隆并评审」才落盘，克隆目录不进项目树（`project_id` 空），可一键转正为项目。

## 7. S4：按 git 仓库 CR 任意 MR

S2 只看「项目里的本地仓库」；S4 把仓库集合扩展到**任意仓库**，包括本地没有 clone 的远程仓库。

### 7.1 仓库注册表（待实现）

用户可手动添加远程仓库（粘贴仓库 URL），持久化到 Host 本机：

- 位置：`<dataBaseDir>/reviews/repos.json`（本机状态，不跨设备同步）。
- 内容：`PullRequestRepoIdentity[]`（§10.1）+ 添加时间 + 可选备注名。
- 服务：`IReviewHistoryService` 扩展 `listRepos / addRepo / removeRepo`（或独立 `IReviewRepoRegistryService`，见 §11）。
- 「按仓库看 MR」左列 = 本地探测仓库 + 注册表远程仓库，各自一条。

### 7.2 远程仓库列 MR（待实现）

`IPullRequestService` 的请求参数增加可选 `repo?: PullRequestRepoIdentity`：

- 有 `repo` → provider 用 `--repo <owner>/<repo>` + host env，**忽略 cwd 的 git 推断**，cwd 用 `reviews/external`。
- 无 `repo` → 沿用现状（cwd + origin 推断），S1 / S2 不受影响。

这是最小增量：不新增一套并行方法，现有 `listPullRequests / getPullRequestFiles / publishComment` 都通过同一个可选字段获得远程能力。`getCurrentPullRequest` 对远程仓库无意义（没有「当前分支」），远程只用 `listPullRequests`。

### 7.3 流程

```text
按仓库看 MR → [评审链接] → 粘贴仓库 URL → 解析 identity → addRepo
  → 选中远程仓库 → listPullRequests({ repo, state: "open" })（免 clone）
  → 点任意 MR → 加载已有问题状态（无则登记）→ S5 工作流（来源 = pull-request，远程定位）
```

至此 S2 / S3 / S4 收敛到同一个 MR 详情面板与同一套评审 / 发布链路，差异只在「定位方式」（本地 cwd vs 远程 repo identity）与「cwd 是否有 git」。

## 8. S5：问题工作台（统一工作流）

任何对象（本地变更 / MR）进入详情面板后，走同一条「问题 → 修复 → 解决」工作流。问题两来源各自独立（§1），但共享修复闭环。

### 8.1 看代码变更

- 本地 MR：`getPullRequestFiles({ workspacePath, ref })` 取 patch 拼 diff。
- 远程 MR：`getPullRequestFiles({ repo, ref })`（`gh pr diff` / `glab mr diff`）。
- 渲染复用既有 `DiffViewer` / `LightweightDiffPreview`；缓存按 `ref.headSha` 失效。

### 8.2 Git 评论：接收 → 修复 → 解决（来源二，核心新增）

别人 CR 我的代码后发布到仓库的评论，是**我要修复的问题输入**，不只是「看看避免重复」。

拉取：`IPullRequestService.getPullRequestComments`（§11.2）：

- GitHub：行级 review comments（`pulls/{n}/comments`）+ PR 级 issue comments（`issues/{n}/comments`）+ reviews（`pulls/{n}/reviews`）。
- GitLab：notes + discussions（`merge_requests/{iid}/notes`、`/discussions`）。
- 输出 `PullRequestComment[]`（§10.2），带作者 / 正文 / 锚点 / 线程父 id / outdated / resolved 标记。

每条Git 评论的动作：

```text
看评论（按文件/行分组 + PR 级；每条评论挂「平台解决态 + 本地修复态」两枚徽章，§10.5）
  → 让 AI 修复：评论正文 + 锚点转成修复任务输入 → 修复会话（§8.4）→ fixing → recheck（待确认，落地方案+diff）
  → 查看修复方案 → 确认修复：回复原线程（publishComment.inReplyTo）+ 平台 resolve（§11.2 resolveDiscussion）
       → fixState fixed，平台态随之翻成已解决
  → 不满意可退回重修（fixState 回 open，平台态不动）；也可不经修复直接人工 Resolve（API）
```

**解决走平台 resolve**（用户裁决）：GitLab `PUT projects/{id}/merge_requests/{iid}/discussions/{id}?resolved=true`；GitHub `PUT repos/{o}/{r}/pulls/comments/{id}` 无直接 resolve，用 GraphQL `resolveReviewThread`。让评论在仓库里真正闭环，别人看得到已处理，而不是只在 ZCode 本地标注。

### 8.3 AI 发现项：我主动 CR（来源一）

只读评审会话（§12），输入 = diff（+ 可选Git 评论摘要），产出 `::code-comment` 发现项。发现项回填、findingId、归属校验、状态机沿用 v2（§10.4、§12）。发现项归「我这次评审」，动作：让 AI 修复（§8.4）→ 待确认 → 查看方案确认 `fixed`；我作为 reviewer 时可发布到仓库（§8.5）。

**发起 CR 前选择处理意图**（用户裁决：「CR 的时候就要区分需要发布评论，还是 CR 后自己本地修复」）：点「让 AI CR」前，工作流条必须明确选择本次 CR 后的主路径：
- **本地修复**：评审完成 → 发现项 → 勾选 → 直接修复 / 出方案；MR 与本地 diff 都可走，但必须有可写的修复工作区。
- **发布评论**：仅 MR 可选；评审完成 → 发现项 → 评论草稿 → 确认发布 / 已授权自动发布。本地未提交 diff 无 MR，不提供此选项。

本次选择保存在评审记录 `handlingMode: "fix" | "pub"`，产出的发现项继承为 `disposition`，不是等 AI 评审完才决定，也不由 AI 自行决定。默认只负责减少点击：自己的 MR / 本地 diff 默认「本地修复」，别人的 MR 默认「发布评论」，用户发起前可改。评审后仍允许逐条切换 disposition 处理例外；批量动作只作用于对应意图的勾选项。免 clone 外部 MR 没有可写工作区，选「本地修复」时必须先克隆 / 建 worktree，否则只允许发布评论。

### 8.4 修复闭环（两来源共享，批量 + 方案落地）

无论 AI 发现项还是 Git 评论，都能**批量**「让 AI 修复」（勾选多条 → 修复选中）。修复有两种模式，**但无论哪种，修复后都必须把修复方案落地到每个问题**（可追溯）：

```text
勾选问题（发现项 / Git 评论，可多选）→ 出现两个选项：
  ├─ [直接修复（N）]：立即执行（省事前把关）
  └─ [出方案（N）]：AI 生成每个问题的修复方案 → 人审阅 / 确认 → 执行
  → 新建修复会话，输入 = 问题清单（findingId / commentId + 文件 + 行 + 正文）
  → 跨仓库按 repoRoot 拆会话（D7）；走普通权限模式，agent 自主修改
  → 执行推进 fixing → recheck（待确认），落地修复方案 fixPlan + diff 到每个问题
  → 人「查看修复方案」→ 确认修复（人工闸门，§10.4）：
      ├─ AI 发现项 → state: fixed
      └─ Git 评论 → fixState: fixed + 回复原线程（说明改法）+ 平台 resolve（§8.2）
  → 不满意「退回重修」→ 回 open（待修复）
```

两个选项在**勾选后直接并列呈现**（不是先弹一个框再选模式）：「直接修复」省事，「出方案」先把关改法再动手。

**修复建议可编辑、可补充**：「出方案」弹层中每个问题的 AI 建议都是可编辑文本，并有独立「我的补充 / 修改要求」输入框。用户可直接改文件范围、改法、测试要求，也可保留 AI 建议只补充约束；确认执行时，`editedFixPlan + userNote` 一起进入修复会话输入，并持久化到对应 finding / GitCommentFix，后续「查看修复方案」可见。执行后的 `recheck` 状态允许追加处理备注；若要改变修复方案，必须带修改内容「退回重修」再执行，不能编辑方案后直接把旧 diff 确认成已修复。

**问题列表分页**：AI 发现项与 Git 评论分别分页，产品默认每页 20 条（原型用 5 条演示）；切换筛选时回第一页，翻页不清空勾选，批量按钮统计所有页面的已选项。分页只改变展示范围，不改变状态归属与批量修复的跨仓库拆会话规则。

**修复方案（fixPlan）是问题的属性**：记录「改哪个文件、怎么改、为什么」+ 改动 diff，挂在 finding / comment（Git 评论挂本地修复层 §10.5）上，修复后在「查看修复方案」弹层里可看。**两道闸门**：「出方案」是动手前审改法（可跳过走直接修复）；「待确认」是动手后审结果——无论哪种模式，修复执行只到待确认，人看了方案 + diff 确认才置已修复，不允许「修了但不知道改了啥、也没人看过」。

修复只落本地工作区，不 push / merge / 建 MR（D6）；产物由人决定是否提交。单次修复自主、多轮自动循环 v1 不做（沿用 D6）。

### 8.5 发布评论：reviewer 输出（反方向）

当我 CR 别人的代码（我是 reviewer），把发现项 / 手写评论发布到仓库给别人修。详见 §9：

- **确认后发表（默认）**：人勾选 / 编辑成草稿 → 点「发布」→ 逐条 `publishComment` → 成功删草稿、失败保留。
- **自动发表（opt-in）**：发起评审时勾选或设置默认。评审完成 → Host 自动把发现项转评论并发布（过同一套校验）。**执行者是 Host 编排，不是 agent 会话**——agent 会话始终只读、不发布。

本地变更（S1）无 MR，不走此路径（§4、§9.1）。

## 9. 评论发布机制

### 9.1 发布资格按来源限定

发现项只能发到产生它的那份 diff 对应的远端：

| 评审来源 | 可发布级别 |
| --- | --- |
| MR（pull-request，S2/S3/S4） | PR 级 / 文件级 / 行级 |
| 本地未提交 diff（S1，无 MR） | **不发表评论**；仅 AI CR + 让 AI 修复 |

本地未提交变更没有 MR 可发，S1 详情不出现发布入口。想发评论：先提交推送形成 MR，用 MR 来源重新评审。不提供绕过校验的捷径。

### 9.2 三级评论（D4，沿用）

| 级别 | GitHub | GitLab |
| --- | --- | --- |
| PR 级 | `gh pr comment` | `glab mr note create` |
| 文件级 | `gh api …/pulls/{n}/comments`，`subject_type=file` | `glab mr note create --file <path>` |
| 行级 | `gh api …/pulls/{n}/comments`，`path`+`line`+`side`+`commit_id` | `glab mr note create --file <path> --line <n>`（旧侧 `--old-line`，多行 `--line 10:15`） |

GitHub `line` 与 GitLab `new_line` 都是文件新侧行号，与既有 `CodeReviewAnchor` 同坐标系，**不做行号重算**。GitHub 不用废弃的 `position` 参数。

### 9.3 行级两道校验（沿用 v2 §6.6）

1. **commit 一致**：`reviewedCommitSha` vs `ref.headSha`，不一致 → 不发行级，提示「MR 有新提交，请重新评审」并给入口。
2. **行可锚定**：用 `getPullRequestFiles` 的 `anchorableLines`（hunk 头解析）判断；不在 hunk 内 / `patch` 为 null → **降级文件级并明确告知**，不猜行。

force-push 让既有行级评论变 outdated 是平台行为，发布前检测 head SHA 变化并拦截。

### 9.4 两种发布模式

| 模式 | 触发 | 执行者 | 适用内容 |
| --- | --- | --- | --- |
| 确认后发表（默认） | 人点「发布」 | Host（UI 编排） | AI 发现项 + 用户手写草稿 |
| 自动发表（opt-in） | 评审会话完成 | Host 编排 | **仅 AI 发现项**；用户手写草稿仍需人确认 |

**自动发表的护栏**（与手动共用同一套校验，不放宽）：

- 只发布通过 §9.1 资格 + §9.3 校验的发现项；校验不过的降级或跳过并记录，不猜。
- 优先级阈值（设置项）：默认全部；可选「仅 P0+P1」「仅 P0」，避免 nit 刷屏。
- 失败保留草稿可重试；成功记 `commentId + url`。
- **审计**：每条自动发布记录触发来源（`auto`）+ 时间 + commentId + url，UI 可见、可追溯。
- head 漂移拦截同样生效：自动发布前若 head 已变，停发并提示重新评审，不挂错行。

### 9.5 信任边界（v3 修订）

v2 的「评论永远由人点发布」被用户新需求取代，但边界重新划清：

- **agent 评审会话始终只读**：不 push、不 merge、不建 MR、**不自己发评论**。
- **发布动作的执行者始终是 Host**（经 `gh` / `glab`），不是 agent 会话。自动发表是「用户预先授权的 Host 编排」，不是「agent 自主代发」。
- 自动发表必须用户显式 opt-in（每次评审勾选或设置默认），默认仍是确认后发表。
- 凭据仍由 `gh` / `glab` 自管，ZCode 不接触 Token（D1）。

## 10. 数据模型

### 10.1 已落地（`packages/shared/src/pull-request/index.ts`）

`PullRequestRef / PullRequestSummary / CommentAnchor / PullRequestFileSnapshot / ReviewFinding / ReviewFindingState / ReviewScope / ReviewSource / ReviewTarget / ReviewRepoPlan / ReviewPlan / ReviewRecord / ReviewFindingInput / ReviewCommentDraft` 及全部请求 / 响应形状——形状见源码，与 v2 §5 一致，此处不重复。

**新增 `PullRequestRepoIdentity`（远程仓库身份，S3 / S4）**：

```ts
export interface PullRequestRepoIdentity {
  host: PullRequestHost;          // github | gitlab
  /** 托管域名（含端口）；github.com / gitlab.com 可省，自建实例必填。 */
  hostname?: string;
  owner: string;                  // GitLab 可能是 group/subgroup 拼接
  repo: string;
}
```

请求形状增量：`PullRequestListRequest / PullRequestFilesRequest / PullRequestPublishCommentRequest` 增加可选 `repo?: PullRequestRepoIdentity`；有 `repo` 时 provider 走 `--repo` + host env，忽略 cwd git 推断。

### 10.2 新增 `PullRequestComment`（Git 评论 = 仓库协作事实，S5）

**归属**：Git 评论是仓库 / MR 的远端协作事实，不隶属我某次评审（与 AI 发现项分开，§1）。ZCode 只读取 + 回复 + resolve，不把它当成自己的发现项落库。`PullRequestComment` 本身仍是只读 API 事实（`resolved` 不本地伪造）；我的修复进度挂在独立的本地修复层 `GitCommentFix`（按 discussionId 关联，§10.5），不写进平台评论。

```ts
export interface PullRequestComment {
  commentId: string;
  author: string;
  body: string;
  createdAt: number;              // epoch ms
  /** 缺省 = PR 级；有锚点 = 文件 / 行级。 */
  anchor?: CommentAnchor;
  /** 线程：回复的父评论 id（GitHub 顶层评论 id / GitLab discussionId）。 */
  inReplyTo?: string;
  /** 所属线程 id，resolve 以线程为单位（GitLab discussion / GitHub review thread）。 */
  discussionId?: string;
  url: string;
  /** force-push 后平台标记的行级失效评论。 */
  outdated?: boolean;
  /** 平台侧线程是否已 resolved（§8.2 解决闭环）。 */
  resolved?: boolean;
}
```

### 10.3 评审记录增量（自动发表审计）

`ReviewRecord` 增加可选 `publishMode?: "confirm" | "auto"`（发起时选定）与 `handlingMode: "fix" | "pub"`（本次 CR 后的主路径，§8.3）；发布结果记录 `ReviewPublishedComment`（`findingId? / draftId? / commentId / url / publishedAt / trigger: "manual" | "auto"`），存评审历史，供审计与「已发布」展示。

### 10.4 findingId 生命周期与状态机（沿用 v2 §6.7）

`findingId` 由 Host 登记时生成（`finding-<sessionId>-<序号>`），生成后不再变。修复流水线四态：**待修复 open → 修复中 fixing → 待确认 recheck → 已修复 fixed**。发现项继承本次评审的 `handlingMode` 作为 `disposition: "fix" | "pub"`（§8.3），与 state 正交：disposition 决定走修复还是发布，state 记录修复进度。`fixPlan` 保存最终确认执行的方案，`userNote` 保存用户补充 / 修改要求，两者都进入修复会话并留痕。状态机：

```text
open ──(发起修复：直接修复 / 出方案确认后执行)──→ fixing ──(修复完成，落地 fixPlan+diff)──→ recheck
recheck ──(人查看修复方案后「确认修复」)──→ fixed
recheck ──(人「退回重修」)──→ open
open ──(发布到 Git 评论)──→ published（流转成 Git 评论，解决态跟平台 resolve 走）
open / recheck ──(人标记)──→ ignored / dismissed
```

**「待确认」是人工闸门**：修复执行只推进到 recheck 并落地方案 + diff，不直接置 fixed；人在「查看修复方案」弹层里看改法与 diff，确认才到 fixed，不满意退回 open。这与「出方案」的事前把关不同——出方案是动手前审改法，待确认是动手后审结果，两道闸门都可跳过（直接修复省事前关，但事后仍要确认）。

同一条流水线也用于 Git 评论的本地修复层（§10.5）：评论修复确认（recheck→fixed）时才触发回复原线程 + 平台 resolve。

复查匹配（重新评审时）：显式 `resolves` 优先 → 同文件行区间无新发现兜底 → 锚点失效不猜（保持 open 待人确认）。

### 10.5 问题状态模型：两条线分开，哪些解决了 / 哪些没解决

**Git 评论问题与 CR 问题分开成两条线**（用户裁决），但挂在同一个 MR / 对象下，不拆成两个无关页面——它们是同一份代码的两类问题，且 CR 发现项发布后会流转成 Git 评论。**两条线共享同一条修复流水线**（待修复→修复中→待确认→已修复，§10.4）。

**每条问题有两个正交状态维度**（用户裁决：「不管 CR 评论还是 AI 的，都有状态管理」）：

| 线 | ① 平台解决态（API 事实） | ② 本地修复态（Host 修复流水线） | 我的动作 |
| --- | --- | --- | --- |
| **Git 评论** | `resolved`：待解决 / 已解决（讨论线程 resolve 态，`getPullRequestComments` 带回） | `fixState`：待修复 / 修复中 / 待确认 / 已修复（本地修复层，按 discussionId 关联） | 让 AI 修复 → 待确认 → 确认（回复 + Resolve） |
| **CR 问题**（AI / 我） | 无（发布后才流转成 Git 评论） | `state`：待修复 / 修复中 / 待确认 / 已修复 / 已发布 / 已忽略 / 误报（§10.4）；另带 `disposition` fix/pub 意向（§8.3） | 按 disposition 分流：fix→本地修复 / pub→发布到 Git |

**两个维度不冲突、不互相冒充**：
- **平台解决态**是远端事实，只经 API 读写，ZCode 不本地伪造（`PullRequestComment.resolved` 仍是只读 API 字段，§10.2）。
- **本地修复态**是 Host 本地的修复流水线标注，独立于平台评论存在。Git 评论的修复态不写进 `PullRequestComment`，而是单独的本地修复层，按 `discussionId` 关联：

```ts
/** Git 评论的本地修复层（Host 持久化，与平台评论按 discussionId 关联，不污染 API 事实）。 */
export interface GitCommentFix {
  discussionId: string;
  fixState: "open" | "fixing" | "recheck" | "fixed";   // 待修复 / 修复中 / 待确认 / 已修复
  fixPlan?: string;                                    // 落地修复方案（§8.4）
  fixDiff?: string;                                    // 本地改动摘要
  userNote?: string;                                   // 用户补充 / 修改要求，进入修复会话并留痕
}
```

**确认闸门联动平台**：Git 评论修复执行只到 `recheck`（待确认），平台态仍是待解决；人在「查看修复方案」里确认（recheck→fixed）时，才回复原线程 + 平台 resolve，平台态随之翻成已解决。退回重修则 fixState 回 open，平台态不动。

**CR 问题两个去向**（§8.3）：待修复的问题二选一——「需要发布」→ `published`，流转成 Git 评论，解决态跟平台 resolve 走；「需要本地解决」→ fixing → recheck → fixed。

**不重复计数**：CR 问题一旦 `published` 就流转成 Git 评论，CR 侧标「已发布」，其解决态归 Git 评论跟踪，不再在 CR 侧重复算未解决。

**两条线各自计数**（详情面板顶部，分行展示）：

```text
Git 评论：待解决 X · 已解决 Y（平台 API）· 修复态 待修复 a / 修复中 b / 待确认 c / 已修复 d
CR 问题：待修复 A · 修复中 B · 待确认 C · 已修复 D · 已发布 E · 已关闭 F   （本地修复状态机）
项目级：问题 X · 未解决 Y · 已解决 Z   （按项目下各仓库归属汇总，项目卡片 / 联合面板直接可见，§3.1）
筛选：[全部 | 未解决 | 已解决] 作用于当前页签
```

**MR 列表每行两个独立徽章**（红框位置）：`Git 评论 N 待解决` · `CR M 待修复`，扫一眼知道每个 MR 各有多少待办。

每条问题带状态徽章：Git 评论同时挂「平台解决态（待解决/已解决）」+「本地修复态（待修复/修复中/待确认/已修复，带扳手图标区分）」两枚；CR 问题挂修复态徽章。修复到待确认/已修复的问题可「查看修复方案」（落地方案 + diff + 确认/退回闸门）。

## 11. 服务接口

### 11.1 已落地

- `IPullRequestService`（`packages/services/src/pull-request/`）：`getProviderState / listPullRequests / getCurrentPullRequest / getPullRequestFiles / publishComment`；gh / glab provider，`anchorableLines` 纯解析带单测。
- `IReviewScopeService`（`review-scope` 频道）：`resolve / preview`。
- `IReviewHistoryService`（`review-history` 频道，浏览器安全契约在 `reviewHistoryDescriptor.ts`）：`listReviews / registerReview / registerFindings / updateFindingState / updateFindingRepoRoot / listDrafts / saveDraft / deleteDraft`。
- `IGitService.getDiffText / getDiffTextBatch`（整仓 diff，上限 8MB 报错不截断）。

### 11.2 增量（待实现）

```ts
interface IPullRequestService {
  // 现有方法请求参数加可选 repo?: PullRequestRepoIdentity（§10.1）

  /** S5：拉取 MR Git 评论（行级 + PR 级 + reviews / discussions）。 */
  getPullRequestComments(params: {
    workspacePath?: string;
    repo?: PullRequestRepoIdentity;
    ref: PullRequestRef;
  }): Promise<PullRequestComment[]>;

  /** S5：解决Git 评论线程（修复后闭环，§8.2）。GitLab discussion resolved=true；GitHub GraphQL resolveReviewThread。 */
  resolveDiscussion(params: {
    workspacePath?: string;
    repo?: PullRequestRepoIdentity;
    ref: PullRequestRef;
    discussionId: string;
    resolved: boolean;
  }): Promise<void>;

  /** S3：按 URL 取 MR 元信息 + diff（免 clone，--repo）。 */
  resolvePullRequestUrl(params: {
    url: string;
  }): Promise<{ ref: PullRequestRef; summary: PullRequestSummary; diffText: string }>;
}

/** S4：仓库注册表（本机持久化）。可并入 IReviewHistoryService 或独立服务。 */
interface IReviewRepoRegistryService {
  listRepos(): Promise<PullRequestRepoIdentity[]>;
  addRepo(params: { repo: PullRequestRepoIdentity; label?: string }): Promise<void>;
  removeRepo(params: { repo: PullRequestRepoIdentity }): Promise<void>;
}
```

`resolvePullRequestUrl` 内部：`parseReviewUrl` 归一（UI 侧已做一遍，Host 侧用同一逻辑或接收已解析的 identity）→ 按 platform 选 gh / glab → `--repo` 取元信息与 diff。Host 侧解析复用 shared 纯函数，避免 UI / Host 两套解析漂移。

### 11.3 宿主边界（已实现，v3 更正）

`reviewHistoryService` / `pullRequestService` 经 `reviewCollaborationServices` 开关注册：

- **桌面 renderer**：开启。
- **普通 web 连接**（`connectViaWebSocket`）：开启（v2 写的「web 不提供」已过时，websocket.ts + web/main.tsx 已透传）。
- **手机远控桥**：不开启（远控复用桌面 Host attachment，不另起服务）。

## 12. 评审任务与只读强制（D2，沿用）

评审 = 受限的只读 agent 会话，复用现有运行时 / 权限 / 事件流 / 持久化。只读靠**机制强制**三层：

1. **工具面收口**：`createSession` / `resume` 带 `toolDenylist`，拒写类工具（Edit / Write / ApplyPatch）；resume 必须沿用 create 的工具面约束。
2. **Bash 只读策略**：读命令自动放行，写命令直接拒绝并说明「评审为只读」，不弹审批挂起。既有判定表已覆盖 `git diff/grep/log/show/status/rev-parse/…` 与 `gh pr view/diff/list/checks`。
3. **Prompt 约束**：`REVIEW_SYSTEM_PROMPT` 声明只读边界（第三道，非唯一）。

**自定义提示词不削弱只读**：用户追加的提示词（§3.3）只改变评审关注点，合并进首条输入；只读由工具面 + Bash 策略**机制强制**（第 1/2 道），提示词写「可以改代码」也无效。

**当前偏差（待收口）**：v4 `createSession` payload 尚不支持 `toolDenylist`，只读目前只有 prompt 一道防线；工具面收口需会话创建编排层落地（§14）。

发现项指令通道复用 `::code-comment{title body file start end priority}`，新增可选 `repo`（归属）/ `resolves`（复查）参数，解析器零改动（开放记录）。归属校验与路径归一在 Host 登记时执行，不猜（ATTR-01）。

## 13. 状态所有权

| 数据 | 权威所有者 | 说明 |
| --- | --- | --- |
| 评审过程与发现项原文 | CLI（session 同源） | 评审是会话 |
| 评审历史 / findingId / 状态标注 | Host 本机存储 | 可重建投影，不跨设备同步 |
| 评论草稿 | Host 本机（`<dataBaseDir>/reviews/<workspaceKey>/drafts/`） | 发布成功清除，失败保留 |
| 仓库注册表 | Host 本机（`reviews/repos.json`） | S4 远程仓库 |
| 既有评论 / PR 事实 / files 快照 | `IPullRequestService` 读取缓存 | 按 `workspaceKey` 隔离，快照按 headSha 失效 |
| 发布结果（含自动发表审计） | 远端平台 + Host 留 commentId/url | 成功后草稿清除 |
| 工作区变更 | `IGitService` | 不变 |

隔离键统一 `workspaceIdentity?.trim() || workspacePath`；外部评审用固定键 `external`（`EXTERNAL_REVIEW_SCOPE`）。

## 14. 实现状态与切片计划

### 已实现（2026-11-28）

| 能力 | 位置 |
| --- | --- |
| 左上角「审查」独立入口 + 主视图 `review`（桌面 + web 壳两处渲染链） | `ProjectSidebarNavigation.tsx`、`WorkspaceShellLayout.tsx`、`App.tsx` |
| 审查中心：记录 / 发现项 / 草稿 / PR 级发布 | `packages/ui/src/review-center/` |
| 按仓库看 MR（本地探测 + repoRoot 去重 + 非仓库跳过） | `useReviewCenter.loadRepoGroups` |
| 链接识别（含自建域名 GitLab / GitHub Enterprise） | `parseReviewUrl.ts` |
| 发现项懒回填（会话消息 → `::code-comment` → registerFindings） | `useReviewCenter.backfillFindings` |
| S1 发起编排 + 评审对象选择器 | `GitActionMenu.tsx`、`useReviewSessionLauncher.ts`、`ReviewTargetDialog.tsx` |
| 服务管道（accessor / client / desktop / web） | `reviewCollaborationServices` 开关 |
| 三服务 + getDiffText | `packages/services/src/pull-request/`、`review/` |

### 待实现切片（按优先级）

1. **S3 / S4 远程链路**：`PullRequestRepoIdentity` + 请求可选 `repo` + `resolvePullRequestUrl` + 仓库注册表 + 外部 cwd（`reviews/external`）；「只读评审」按钮接真实链路。
2. **S5 Git 评论闭环**：`getPullRequestComments` + 详情面板Git 评论区 + 「让 AI 修复」+ 回复 + `resolveDiscussion`（平台 resolve）。
3. **S5 自动发表**：`publishMode` + Host 完成编排 + 审计 + 优先级阈值 + 设置项。
4. **行级 / 文件级发布 UI**：放开 diff 行级评论入口（窄屏隐藏），接 §9.3 校验与降级提示。
5. **只读强制收口**：`toolDenylist` 下发到 createSession / resume。
6. **设置页「代码评审」分区** + 评审工作流执行模型。
7. **评审运行中 / 失败态**：`ReviewRecord` 接会话状态。
8. **修复 / 复查链路**：修复选中（按仓库拆会话）+ 复查匹配（§10.4）。

### 已知技术债（非本设计引入）

`architecture:check` 16 项（acp-agent-settings 深导入、若干未受管新文件）；`pnpm fmt:check` 全仓 CRLF 基线问题（Windows），不作为本地判据。

## 15. 验收场景

| ID | 场景 | 断言 |
| --- | --- | --- |
| S1-01 | 本地未暂存变更评审 | 生成只读会话，产出 ≥1 条带文件行号的发现 |
| S1-02 | 本地变更不发表评论 | 本地变更详情无「发布到 MR / 自动发表」入口，只有「直接修复 / 出方案」 |
| S1-03 | 本地变更是来源非页签 | 无「本地变更」模式页签；按仓库本地仓库带「本地未提交变更」入口、按项目选未暂存可联合 CR 本地；无项目仍可 CR 本地 |
| DISP-01 | 发起前选择处理意图 | 点让 AI CR 前可选「本地修复 / 发布评论」，发现项继承本次选择；本地 diff 不可选发布，无工作区不可直接本地修复；评审后可逐条调整 |
| PROJ-02 | 项目内单目录 CR / 修复 | 项目详情每个 git 目录直接提供「单独 CR」；已有问题时提供「修复此目录」，只处理该目录问题，不强制进入联合 CR |
| PROJ-01 | 项目级问题聚合 | 项目卡片与联合面板直接显示问题总数 / 未解决 / 已解决及流水线计数，每仓库带问题计数，不用点进详情 |
| PROMPT-01 | 自定义提示词 | 评审工作流条可展开 textarea 追加自己的评审要求，并入首条输入、按对象保存；只读约束不被提示词覆盖 |
| S2-01 | 项目仓库列 MR | 仓库集合按 repoRoot 去重、非仓库 root 跳过，列各仓库开放 MR |
| S2-02 | 仓库 ≠ 项目 | 项目下非 git 目录不显示为仓库；同仓库多 root 只一条 |
| S3-01 | MR 链接免 clone 评审 | 粘贴 MR 链接即可评审，全程不产生 clone 目录、不需要项目 |
| S3-02 | 自建域名识别 | `git.n.xiaomi.com/…/-/merge_requests/N` 正确识别为 GitLab MR |
| S3-03 | 私有仓库未登录 | 明确报错并指向 `gh/glab auth login --hostname`，不静默失败 |
| S4-01 | 添加远程仓库列 MR | 粘贴仓库 URL → 注册 → 免 clone 列出其开放 MR |
| S4-02 | 任意 MR 可评审 | 远程仓库任一 MR 可进入 S5 工作流 |
| NAV-01 | 工作台加载已有状态 | 点已有评审记录的 MR / 本地 / 项目复用其问题状态，不新建空记录；返回再重开状态保留 |
| NAV-02 | 无历史导航 + 链接单入口 | 头部无「历史」按钮、仓库列表无「添加」重复按钮；外部链接与添加仓库统一走头部「评审链接」 |
| S5-01 | 看Git 评论 | 详情面板展示 MR Git 评论（行级 + PR 级），与 AI 发现项分开 |
| S5-02 | 确认后发表 | 人点发布才发；未点时任何评论不出现在平台 |
| S5-03 | 自动发表 | opt-in 后评审完成 Host 自动发布发现项，agent 会话本身无发布动作 |
| S5-04 | 自动发表审计 | 每条自动发布有 trigger=auto + commentId + url + 时间，可追溯 |
| S5-05 | 自动发表护栏 | head 漂移 / 行不可锚定时停发或降级，不挂错行；失败保留草稿 |
| FIX-01 | Git 评论转修复 | Git 评论可「让 AI 修复」，修复会话输入含 commentId + 锚点 + 正文 |
| FIX-02 | AI 发现项修复 | 发现项「让 AI 修复」→ fixing → recheck（待确认），跨仓库按仓库拆会话 |
| FIX-03 | 待确认人工闸门 | 修复执行只到待确认并落地 fixPlan+diff；「查看修复方案」可看方案+diff，确认→已修复，退回→待修复；直接修复与出方案都经此闸门 |
| FIX-04 | 两来源共享流水线 | AI 发现项与 Git 评论都走 待修复→修复中→待确认→已修复；Git 评论修复态挂本地修复层，平台 resolved 独立 |
| PLAN-EDIT-01 | 修复建议可编辑补充 | 出方案时可修改每条建议并填写用户补充；执行输入与问题留痕均包含修改后方案和补充；recheck 改方案须退回重修 |
| PAGE-01 | 问题分页与跨页选择 | AI 发现项 / Git 评论超过页大小后分页；筛选回第一页；翻页保留勾选，批量计数包含其他页已选项 |
| RES-01 | Git 评论解决闭环 | 待确认确认后回复原线程 + 平台 resolve，仓库里线程标 resolved；未确认前平台态仍待解决 |
| RES-02 | 两来源不合并 | AI 发现项归评审记录、Git 评论归仓库协作，各自独立但共享修复入口 |
| PUB-01 | 发布失败可重试 | 失败草稿保留，重试不丢内容，已发布不重复发 |
| LINE-01 | 行级落正确行 | 评论落在目标行；未改动行 / 二进制降级文件级并提示 |
| LINE-02 | commit 不一致拦截 | head 与评审 commit 不一致时不发行级，提示重新评审 |
| RO-01 | 只读强制 | 评审会话写操作被拒（工具面 + Bash 策略），无 commit/push |
| ATTR-01 | 多仓库归属 | repo 参数缺失 / 不命中时标「归属不明」由人指定，不猜 |

## 16. 风险与未决问题

### 风险

- **CLI 依赖**：没装 / 没登录 `gh` / `glab` 时远程评审与发布不可用；明确降级引导。
- **自建实例登录态**：`GH_HOST` / `GITLAB_HOST` 切换要求对应 hostname 已登录；多 host 并存时 provider 要按 identity 选对登录态。
- **自动发表的误报外发**：自动模式把 AI 发现直接发回 MR，误报会打扰同事。缓解：默认确认后发表、优先级阈值、审计可追溯、head 漂移拦截。
- **行级评论随 MR 演化失效**：force-push 后 outdated，发布前检测拦截。
- **远程 diff 体量**：大 MR 的 `gh pr diff` 本身有成本；超阈值拒绝不截断。
- **本机状态不同步**：评审历史 / 草稿 / 仓库注册表都是本机，多端不一致是有意取舍。

### 未决问题（需拍板）

1. **远程仓库与本地 clone 是否按 origin URL 归一**？v1 各自一条；归一可避免重复，但需处理「本地 clone 的 origin 与添加的 URL 不一致（fork / 镜像）」。
2. **自动发表是否允许发用户手写草稿**？v3 限定仅 AI 发现项；若要扩展需单独的授权与审计。
3. **是否内置 Token 托管**？目标用户若普遍没装 CLI，D1 方案 B 不成立，需提前做 REST 客户端并接受凭据安全面。
4. **聚合会话 diff 体量阈值数值**？机制已定（软提示 / 硬拒绝），数值需真实 diff 分布来定。
5. **评审工作流执行模型**？内置 prompt 替换 / 技能并入首条输入 / 声明式工作流三选一，决定设置页「评审工作流」项的落地形态。