# ZCode 代码评审（CR）设计

> 状态：v7.3（2026-12-07）。主轴不变：问题 → 修复 → 解决，CR 的终点是修复解决问题，发评论只是手段之一。
> v7.3 修订（2026-12-07，自动修复立项，§8.7）：用户裁决「自动修复」是**两个独立功能**——① CR 自动修复（发起 CR 后发现项自动修，已实现）与 ② PR 评论自动修复（按 MR 开关 + 定时检查，确认后提交推送再回复 resolve，已实现）；两者不共享授权，只共享修复执行底座（修复完成的推进以会话运行时状态判定、同一工作区单修复会话、自动发起的修复会话显式自主模式）。功能二的确认动作是 D6「修复只落本地」的唯一例外。
> v7.2 修订（2026-12-03，原型多轮收敛落地，[prototype/code-review-ui.html](./prototype/code-review-ui.html) 为交互事实源）：① **三 tab 统一「项目优先」导航**——worktree / 会话左列只放项目卡，点项目右列显示该项目的 worktree / 会话记录列表，点条目进详情（带返回），与按仓库同构；② **头部去标题，「评审链接」头部入口移除**，按仓库左列头部「+」= **纯添加仓库**（粘贴地址入列表；S3 外部 MR 评审回归会话内 Git 中心贴链接）；③ 发起 CR / 批量 CR 必选**「会话项目」**（新会话归属项目，记录落 `sessionProject`；会话 tab 按项目分组）；④ **批量 CR**：仓库详情右上角入口、跨仓库多选、搜索 / 折叠 / 组内全选、统一配置，结果逐 MR 写回；⑤ **运行中门禁**：三 tab 所有发起入口运行中禁用，MR / worktree / 记录行「评审中↗」一键跳评审会话，会话记录带「跳转原会话」；⑥ 按仓库页移除「本地未提交变更」卡片与本地/远程徽章（S1 走会话内 Git 中心；仓库卡代表仓库本身）；⑦ worktree 卡展示**任务名**（受管 worktree `tasks[].title`）；合并冲突二选一：**放弃合并 / 让 AI 合并**（自定义提示词，`startAiMerge` 隔离现场编排）。
> v7 收口（2026-12-02，审查中心导航重构）：① **三 tab 导航**取代「按仓库 / 按项目」：**仓库 / worktree / 会话**——仓库是静态资产、worktree 是进行中的工作、会话是评审活动本身；「按项目」视图整体移除（用户裁决：鸡肋——90% 面积与按仓库重复，项目只是容器）；② **按发起来源分账**：会话内 Git 中心发起的 CR 归会话 tab（`origin: "session"` + `originSessionId`），审查中心菜单发起的挂对象（仓库 / worktree），一条记录一个归属、无双路径；③ **worktree 成为 CR 对象**：受管 worktree = 分支工作现场，CR = worktree 分支 vs 合并目标（base 发起时快照进记录、弹窗可见可改），**问题清零 → 合并**（合并前质量门，接 `mergeIntoBranch`）；④ **记录生命周期 = 挂载点生命周期**：worktree 删除、宿主会话归档 / 删除，均联动清理记录；⑤ 仓库列表新增**手动分组**（本机 `repo-groups.json`）+ 标星落盘；⑥ **联合 CR、项目级 CrConfig、项目问题聚合移除**；项目概念退出审查中心，但项目 roots 仍是仓库候选数据来源；⑦ 旧 Host 不识别 worktree scope / origin 字段时禁用对应 tab，不做假按钮。
> v6 保留决策：详情结构统一「代码变更 + CR问题」（MR 多「Git 评论 / MR评论」）；问题详情弹窗按路径分形态，修复状态徽章在标题右上角；发现项 / Git 评论分页跨页保留，修复方案可编辑补充留痕；会话按「版本 + 阶段」组织（§8.6）。
> v5 保留决策：① 问题两来源（AI 发现项 / Git 评论）归属不同、不合并，但共享修复闭环；② Git 评论支持「让 AI 修复 → 回复 + 平台 resolve」；③ 审查中心为对象工作台唯一导航，外部链接单入口（v7 修订：会话 tab 只收 session 发起的记录，不构成第二条对象导航路径）；④ 自动发表显式 opt-in；⑤ 仓库与项目解耦、远程免 clone；⑥ 修复执行只到待确认，人查看方案确认才已修复；⑦ disposition 与修复进度正交。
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

到达评审对象的路径有六条，对象本质三类：**本地变更**、**MR**、**worktree 分支**（S2/S3/S4 只是到达 MR 的不同路径）。

| # | 场景 | 评审对象 | 需要本地 clone | 需要项目 | 入口 |
| --- | --- | --- | --- | --- | --- |
| **S1** | 本地改动未提交的 | 工作区 diff（未暂存 / 已暂存 / 分支差异） | 已有 | 否 | 审查中心「按仓库→本地未提交变更」/ Git 中心 |
| **S2** | 按 ZCode 项目里的仓库 CR 其 MR | 项目下各仓库的开放 MR | 已有 | 是（项目只是容器） | 审查中心「按仓库」 |
| **S3** | 别人发来的 MR 链接 | 链接指向的 MR | **否**（只读免 clone） | 否 | 「+ 评审链接」 |
| **S4** | 按 git 仓库 CR 任意 MR | 任意仓库（本地或远程 URL）的任意 MR | 远程否 / 本地已有 | 否 | 审查中心「按仓库」+ 评审链接（添加仓库） |
| **S5** | 对任何对象：看问题 → 修复 → 解决 | 任一 MR / 本地变更 / worktree 分支 | 同上 | 否 | 审查中心详情面板 |
| **S6** | worktree 分支合并前 CR（v7 新增） | worktree 分支 vs 合并目标的 diff | 已有（受管 worktree 本身就是检出） | 是（worktree 属项目） | 审查中心「按 worktree」/ 会话内 Git 中心（作用域选 worktree） |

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
- **项目（project）只是 ZCode 的组织容器**：一个项目挂若干 roots，root 可能是仓库、也可能根本不是 git 目录。项目不拥有仓库，仓库可以不属于任何项目。v7 起项目**不是 CR 对象维度**（「按项目」视图已移除）：它保留两个角色——仓库列表的候选来源（roots 探测）、worktree tab 左列的导航分组层。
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

**审查中心 = 对象工作台 + 分账视图。** 菜单发起的评审按对象导航（仓库 / worktree），会话发起的评审按宿主会话归集（§3.1c）——**一条记录一个归属，无双路径**。主角是「评审对象」，不是历史记录；不设独立「历史」导航（用户裁决）：对象归属记录的问题状态归到工作台对应对象下，点对象即加载已有状态；记录原文归评审会话，可追溯但不作为导航实体。

```text
审查中心
├─ 头部：[按仓库 | 按 worktree | 按会话] + [刷新]（v7.2：无页面标题，评审链接头部入口移除）
├─ 按仓库（静态资产维度）：
│   ├─ 左列：列表头「仓库 N + 新建分组 + 添加仓库(+)」→ 搜索 / 只看标星 → 分组仓库卡
│   │   （卡 = 标星 + 名称 + …菜单[编辑 CR / 移动到分组 / 移除仓库] + 评审中徽章 + 路径 + MR 数；
│   │     v7.2：无本地/远程徽章；空组也显示，未分组段垫底；
│   │     2026-12-05 裁决：卡片菜单「＋新建分组…」移除——建组入口只剩列表头「新建分组」（建空组），
│   │     菜单内「移动到分组」只能选已有组（含「未分组」），当前组用对勾标记；
│   │     移除仓库：纯远程卡删注册表条目后卡片立即消失；合并卡菜单显示「移除添加的仓库」；
│   │     2026-12-04 裁决：列表 = 我添加的清单，移除后合并卡也整卡消失（本地克隆仍在磁盘，
│   │     重新添加即并回）；删除失败经页面提示条报错）
│   └─ 右列：仓库详情 = 仓库头（名称 + 路径 + [批量 CR]）+ 开放 MR 列表
│       （MR 行 = 标星 + 编号 + 标题 + 「Git 评论 N 待解决 · CR M 待修复」徽章 + [评审中↗]跳转 + [发起 CR]（运行中禁用）+ 打开；
│         v7.2：「本地未提交变更」卡片移除——S1 走会话内 Git 中心发起）
├─ 按 worktree（进行中的工作维度，§3.1b）：
│   ├─ 左列：项目卡（落库秒出；点项目 → 右列）
│   ├─ 右列：该项目受管 worktree 卡列表（任务名 + 问题数 + [评审中↗] + 分支/路径 + 脏/领先 + [合并]/[发起 CR]）
│   └─ 详情：点 worktree 卡 → 分支 vs 合并目标 diff + CR问题 + 合并条（返回按钮回列表）
├─ 按会话（评审活动维度，§3.1c）：
│   ├─ 左列：项目卡（会话发起的记录按会话项目归组；点项目 → 右列）
│   ├─ 右列：该项目的会话记录卡（宿主会话标题 + 记录标题 + 问题数 + [跳转原会话] + 评审中徽章）
│   └─ 详情：点记录卡 → 会话记录详情（复用发现项渲染，带返回）
├─ 详情面板（问题工作台，S5）：同 v7（代码变更 + CR问题 [Git 评论 / MR评论]；不放配置编辑与发起按钮）
└─ 添加仓库弹层（v7.2，按仓库左列「+」唯一入口）：粘贴仓库地址 → 解析预览 → [添加仓库]；
    只做「把仓库加入列表」一件事，不发起评审（MR 评审入口 = 会话内 Git 中心贴链接 / 批量 CR / 仓库 MR 列表）
```

**工作台加载已有状态**（取代历史导航的关键）：点 MR / 本地 / 项目时，若该对象已有评审记录则**复用其问题状态**（发现项 / 修复态 / 草稿），不新建空记录；无记录才登记新评审。记录不再是需要翻找的独立实体，而是对象当前状态的一部分——「历史」与工作台「打开」的重复由此消除。

**添加仓库单入口**（v7.2 用户裁决：「+ 操作后不是审批，而是添加这个仓库地址」）：按仓库左列头部的「+」是**纯添加仓库**——粘贴仓库 / MR 地址，解析出 `host/owner/repo` 入注册表、加入左侧列表，仅此一件事，弹层内不发起评审、没有只读 / 克隆双按钮（用户裁决：克隆类按钮无用）。S3 外部 MR 只读评审的入口回归**会话内 Git 中心贴链接**；S4 远程仓库 MR 评审 = 添加仓库后进仓库 MR 列表行内 / 批量发起。原头部「评审链接」按钮与弹层三按钮形态移除。

**本地变更降为会话内发起路径，按仓库页不再单列**（v7.2 用户裁决：「按照仓库为什么有本地未提交的」——仓库卡代表仓库本身，工作区尾巴不是仓库维度）：按仓库右列只有 MR 列表。「本地未提交变更」场景（S1）从**会话内 Git 中心**发起（作用域 = 当前仓库 + 变更来源），其记录按 §3.1c 分账归会话 tab；审查中心不再提供本地 diff 发起入口。本地 / 远程徽章一并移除（用户裁决：一个仓库有 10 个分支，没有「本地还是远程」可言）——仓库卡副标题保留身份路径（合并卡已克隆时标注）。

**MR 行内一键发起 CR**（用户裁决：「MR 很耗时，不要让我点进去再多操作一次」）：MR 列表每行「打开」旁直接提供「发起 CR」。点击即弹出选择弹窗，不先进详情页；确认后评审在后台跑，详情面板展示进度。点「打开」仍是进入详情查看 diff 与已有问题状态。

**批量 CR**（2026-12-03 需求：在 MR 页面同时处理多个 MR，跨仓库）：仓库详情右上角「批量 CR」按钮打开选择弹窗：

```text
[批量 CR] → 弹窗（跨仓库多选）
  ├─ MR 选择区：按仓库分组（组头 = 折叠按钮 + 仓库名 + 实时计数「已选 n/总」+ [全选]）
  │   ├─ 搜索框按仓库名 / MR 标题 / 编号过滤，命中组自动展开，无命中组整组隐藏
  │   ├─ 组可整组收起（收起不清空勾选）；MR 行 = 编号 · 标题 · ±行数；运行中的 MR 禁选（标「评审中」）
  │   └─ 未加载 MR 列表的仓库显示 [加载] 按钮（LAZY-01：不自动批量拉取，点谁加载谁）
  ├─ 配置区：会话项目（必选）+ 工作流 / 技能 / ACP / 模型 + 思考程度（思考跟随模型档位）
  └─ 确认 → 逐 MR 独立发起：每个 MR 各建一条评审记录与会话（互不合并），CR 结果写回各自 MR（对象归属模型天然支持）；失败的 MR 逐条报错不中断其余
```

**运行中门禁与跳转**（v7.2：「三个 tab，如果运行中，就不能进行 CR」+「评审中的支持跳转到对应的会话」）：运行态以任务列表同一事实源（会话运行时相位）事件驱动判定，跨归属判断——同一对象（MR / worktree）的**任一**记录（对象或会话发起）在跑都算运行中，不取首条。三 tab 所有「发起 CR」入口运行中禁用（弹窗 / 行内 / 批量勾选），不做假按钮；MR 行、worktree 卡、记录行的「评审中」徽章是**跳转按钮**（↗），点击切到该评审会话（评审会话 = 任务列表里的后台会话）；会话 tab 记录卡带「跳转原会话」跳宿主会话（§3.1c）。**创建中门禁（2026-12-06，用户反馈「点 CR 后中间点了很久才创建会话，还以为卡了」）**：确认发起后弹窗立即关闭，但后面还要跑范围解析（git）/ 项目解析 / 建会话 / 登记记录，这段时间① 立即提示「正在创建评审会话…」（原先全程无反馈）；② 目标行显示「创建中…」且所有发起入口（行内 / 批量）禁用——启动器本身单飞，重复发起只会被 `review_in_flight` 拒；③ 撞上单飞时给中文提示「已有评审正在创建，请稍候」，不再甩原始错误码。

**仓库分组（v7 新增）**：按仓库左列支持**手动分组**——用户自建分组（如「前端 / 服务 / 基础设施」），把本地 / 远程仓库卡归组；分组折叠、组内标星置顶、搜索跨组。分组是本机偏好（`repo-groups.json`，按仓库键 `local:<repoRoot>` / `remote:<identity>` 归组），不做按项目自动分组（项目不是 CR 维度）。标星从页面内存态迁入同一份配置落盘（刷新不丢）。**建组入口（2026-12-05 用户裁决）**：只剩列表头「新建分组」（建空组）；仓库卡「…」菜单的「＋新建分组…」移除，菜单内「移动到分组」只能选已有组。

**按 worktree = 进行中的工作（§3.1b，v7 新增；v7.2 项目优先导航）**：worktree tab 与按仓库同构——左列只放**项目卡**（落库数据秒出，v1 只列本地项目），点项目后右列显示该项目的**受管 worktree 卡列表**（点谁探测谁，LAZY-01 同口径：不点不跑 git 子进程），点 worktree 卡进对象详情（返回按钮回列表）。worktree 卡主标题 = **任务名**（占用该 worktree 的任务 `tasks[].title`，悬停完整显示；无任务回退分支名），副行 = 分支 / 路径 + 脏标记 + 合并状态，动作 = [合并]（冲突弹二选一）+ [发起 CR]（运行中禁用 + [评审中↗]跳转）。**只列受管 worktree**（受管根目录布局内；用户手动 `git worktree add` 的不列，边界如实）。没有受管 worktree 时给引导文案（新建任务 / fork 时选择在 worktree 中运行），不做独立创建入口。受管 worktree 的 CR 对象与闭环见 §4b。

**按会话 = 会话发起的 CR 归集（§3.1c，v7 新增；v7.2 项目优先导航）**：会话 tab 只收录 `origin: "session"` 的记录——在会话内 Git 中心发起的 CR；审查中心菜单发起的记录不进这里（挂对象）。左列**按项目归组**（v7.2 用户裁决：三个 tab 操作习惯统一——左列只放项目，点项目右列显示该项目的记录卡列表；与 worktree tab 同构）。记录的项目归属 = **发起时选择的「会话项目」**（`sessionProject`，发起弹窗 / 批量弹窗必选）优先，旧记录回退按仓库归属项目推导，推导不出归「其他」。右列记录卡展示宿主会话标题、记录标题、问题数与「跳转原会话」（切到发起这次评审的宿主会话）；点卡片进记录详情（发现问题 / 修复 / 发布动作就在这里做，这些记录没有对象归属，会话 tab 是它们的唯一操作面）。宿主会话已删除的记录组随清理联动消失（§3.1d）。

**详情结构统一**：所有对象详情都是「代码变更 + CR问题」两个基础页签；有 MR 的对象额外多「Git 评论」「MR评论」两个 Git 相关页签，本地目录 / worktree 分支评审不显示这两个页签（无 MR 即无平台评论与发布）。

### 3.1b worktree CR 对象与合并闭环（v7 新增）

**受管 worktree = 分支工作现场，CR 审「分支 vs 合并目标」**（用户裁决：项目角度应该按 worktree 和主分支 CR）。与 S1 的「未提交尾巴」不同，worktree CR 审的是这一整条分支的工作，契合「创建 → 干活 → CR → 合并」流程——CR 是**合并前的质量门**。

**CR 对象**：`scope.kind === "worktree"`，携带 `worktreePath`（受管 worktree 根）与 `baseRef`（合并目标分支）。diff = `baseRef...HEAD`（三点，与 branch-comparison 同语义但 base 显式）。

**base 口径与快照**（防漂移）：
- 发起时弹窗**显式展示 base**（缺省 = 合并目标：主 checkout 当前检出分支，即 `mergeIntoBranch` 的缺省目标）并**可改**（可选本地分支）。注意缺省目标不一定是 main——主 checkout 检出 feature 分支时合并目标就是 feature，弹窗里看得见，不猜。
- **发起时把 `baseRef + worktreePath` 快照进记录**。findings 的文件行号锚定发起时的 diff；此后主 checkout 切分支、或 base 变了，旧记录详情仍按快照 base 展示，不实时重解析。重新评审 = 新版本记录。
- 发起弹窗的「变更来源」在 worktree 作用域下为「分支差异（vs base）」；未暂存 / 已暂存对 worktree 无意义（那是 S1 本地变更对象的事），不提供。

**合并闭环**：worktree 项目列表卡与对象详情合并条都带「合并回主分支」入口（复用 worktree 管理的 `mergeIntoBranch` 编排与冲突返回）：
- CR 发现项未清零（open / fixing / recheck 有余量）时合并入口给提示（仍可强合并，提示不阻断——质量门是引导不是硬闸）。
- **合并冲突二选一**（v7.2 用户裁决：冲突后由用户决定怎么处理）：`mergeWorktree` 返回 `merge-conflict`（带冲突文件清单）时弹冲突弹窗——**[放弃合并]**（退出弹窗，worktree 原样保留，用户自行处理）或 **[让 AI 合并]**（可补充提示词；确认后走 `startAiMerge` 隔离合并现场编排——在独立合并 worktree 制造冲突现场、创建 AI 会话解冲突并提交，完成后「完成合入」推进目标分支；新窗口处理，处理会话按 §3.1c 归集）。冲突由用户选择，不自动选边。
- 合并成功后 worktree 由用户按 worktree 管理规则自行删除；删除走 §3.1d 清理联动。

**修复执行**：发现项修复会话的 cwd = worktreePath（worktree 是真实检出目录，Agent 直接在其中工作；workspace 归属仍是项目主目录）。

**旧 Host 门禁**：旧 Host 的 review-history 不识别 `worktree` scope 时，worktree tab 整体禁用并说明「需要升级 Host」，不出现发起后静默失败的假入口。

### 3.1c 按发起来源分账（v7 新增）

**一条记录一个归属**：

| 发起来源 | `origin` | 归属视图 | 记录挂载 |
| --- | --- | --- | --- |
| 会话内 Git 中心（`GitActionMenu`）发起 | `"session"` | 会话 tab | `originSessionId`（宿主会话） |
| 审查中心菜单发起（仓库 / worktree tab） | `"review-center"` | 对象详情 | 对象 scope（repo / external-repo / worktree） |
| 无会话上下文的 Git 中心发起 | `"review-center"` | 对象详情 | 对象 scope（fallback，不猜会话） |
| 存量记录（无 origin 字段） | 读取时按 `"review-center"` | 对象详情 | 不迁移，读兼容 |

分账在**登记时写死**（`registerReview` 带 origin + originSessionId），不在读取时推断；会话 tab 按 `origin === "session"` 过滤，对象视图按 scope 过滤**且排除 origin=session**（`recordsForObject` 统一过滤）——两边集合真正不相交。发起弹窗在会话上下文中显示「本次评审将归到会话『<标题>』下」的提示行，分账对用户透明可预期。

### 3.1d 记录生命周期 = 挂载点生命周期（v7 新增，用户裁决：归档、删除都清理）

| 挂载点动作 | 联动清理 |
| --- | --- |
| 受管 worktree 删除（worktree 管理弹窗 / 删除编排） | 删除 `scope.kind === "worktree"` 且 `worktreePath` 命中的全部记录（发现项 / 修复层 / 会话族引用） |
| 宿主会话归档（任务列表归档动作） | 删除 `originSessionId` 命中的全部记录（清理不可逆：会话从归档恢复，记录不回来） |
| 宿主会话删除 | 同上 |

清理由**动作编排层**联动调用（worktree 删除编排、会话归档 / 删除编排），不在评审服务里自行监听；评审历史服务提供「按 scope 删除」「按 originSessionId 删除」两个显式接口。运行中的评审 / 修复会话本体不动（仍是任务列表里的会话），记录删除后回填与修复推进无处落、自然停止写入。清理前若命中运行中记录，提示确认后再删。

### 8.6 会话关联与上下文治理

**按「版本 + 阶段」组织会话；结构化上下文优先于会话原文**（回答：何时续用旧会话、何时新开）。ZCode 的"记忆"载体是结构化记录（发现项 / fixPlan / Git 评论 / 评审记录），会话原文只做追溯审计；因此"新开会话丢上下文"的解法是**把所需上下文结构化注入新会话首条输入**，而不是把旧对话整段带过去。

| 场景 | 会话策略 | 原因 |
| --- | --- | --- |
| 评审中追问 / 追加评审要求（**版本未变**） | **续用**当前评审会话（resume） | 共享已读 diff 与已有结论，追问成本最低 |
| 重新评审（版本未变） | **新开**会话 | 评审是幂等任务；上次结论已沉淀为发现项与状态，不需要旧对话 |
| MR 新提交 / 本地 diff 变化（版本变化） | **只能新开** | 旧会话锚定旧 diff 与旧行号，续用会张冠李戴；行级校验也会拦截 |
| 让 AI 修复 | **总是新会话**（每仓库一个，§8.4） | 修复走普通权限，与只读评审会话隔离；上下文经「问题清单 + fixPlan + userNote」结构化传递 |
| 修复后复查 | **新会话**，输入带发现项快照 | 用 findingId + 位置 + 状态代替旧对话；复查匹配规则见 §10.4 |

**上下文预算与收敛**：续用不是无限的。单会话上下文占用达**收敛线**（默认模型窗口 70%，设置项可调）时，Host 停止续用：先在原会话生成「交接摘要」（已确认结论 / 未决问题 / 关键代码位置），再新开会话以**摘要 + 结构化记录**继续；旧会话归档可追溯。评审会话本身是单一只读任务，天然短会话；续用只服务追问场景，不会无界增长。

**UI 透明**（用户必须能预判走哪条路）：
- 发起 CR 弹窗显示会话策略行：「上次会话上下文 42% → 追问 / 追加评审将续用原会话；重新评审将新开会话（发现项与状态已保留）」；达收敛线时明确提示「本次新开会话，自动携带交接摘要」。
- 详情面板运行状态显示当前会话上下文占用；会话族挂在对象详情可跳转会话原文。

**数据模型**：`ReviewRecord` 扩展 `sessions: ReviewSessionRef[]`（`kind: "review" | "fix" | "recheck"`、`sessionId`、版本锚点 `headSha / diffHash`、`ctxPct`、`summarizedInto?`），Host 本机持久化；版本判定沿用 §1 的 headSha / 本地 HEAD+diffHash。

**标星与搜索**（仓库多时快速定位）：仓库列表与 MR 列表都支持① 搜索（仓库按名 / 路径，MR 按标题 / 编号）② 标星（每行星标 toggle，标星项置顶）③「只看标星」筛选。标星与分组同源落盘（`repo-groups.json`，v7 起不再随页面会话内存丢失；MR 标星仍为页面会话内存态）。

无工作区时顶部显示提示条（不阻断）：外部 MR 照常评审；只有需要本地 git 的能力（本地 diff、当前分支 PR 解析）自然返回空。

### 3.2 Git 中心（上下文入口，保留）

「发起代码评审」入口在会话状态行「文件变更」胶囊弹层内（2026-12-03 迁移，用户裁决：「太深了，放到外边来」「放到文件变更」）：弹层内「查看全部变更」下方为一级动作行，点击直接打开评审对象选择器；`GitActionMenu` 下拉「评审」组随之移除（该组仅此一项，避免双入口重复）。CR 插件未启用时入口不显示（门控范围见 §3.4）；发起中禁用防重复。

评审对象选择器（`ReviewTargetDialog`）= 评审范围（v7 收敛为 repo）× 变更来源 × **CR 配置区**（2026-12-03 新增）。配置区四项——**工作流**（内置默认 review + 已保存工作流）、**技能**（不使用 + workspace 技能目录）、**ACP**（内置 Agent + Host 注册表）、**自定义提示词**（textarea）：候选与审查中心发起弹窗同一事实源（`useReviewRunOptions` 单源于 git-action-menu 模块，审查中心发起 / 批量弹窗复用）；初值取该仓库「编辑 CR」已存默认（`listCrConfigs` 按 repo 作用域匹配发起 workspace，未配置用内置默认），弹窗内改动**只对本次评审生效、不写回配置**（继承规则同 §8.3）。确认后经 `ReviewLaunchRequest.crConfig` 走既有发起链路：技能 / 自定义提示词并入评审首条输入，ACP 注入会话执行端。Git 中心弹窗暂不含模型 / 思考程度（审查中心弹窗已有六项完整配置，需要时再对齐）。

### 3.3 设置 →「代码评审」分区（待实现）

| 设置项 | 取值 | 默认 |
| --- | --- | --- |
| 评论发布模式 | 确认后发表 / 自动发表 | 确认后发表 |
| 自动发表最低优先级 | 全部 / 仅 P0+P1 / 仅 P0 | 全部 |
| 评审工作流 | 内置 prompt / 指定技能（并入首条输入） | 内置 prompt |
| 自定义提示词 | 评审时追加自己的评审要求（并入首条输入），按评审对象本机保存 | 空 |
| gh / glab 状态 | 各 host 的安装 / 登录状态 + 指引 | — |

评审提示词的唯一来源是内置插件 `code-review` 的 `skills/zcode-code-review/SKILL.md`（2026-11-30 起）：`reviewPrompt.ts` 不再持有任何提示词文案，只组装事实块；会话首条输入 = 一句技能指向 + 事实块，约束 / 流程 / 输出契约由 agent 在会话内加载 `zcode-code-review` 技能获得（带 `zcode-` 前缀，避免与用户 / 第三方插件的通用 `code-review` 技能同名遮蔽）。

**自定义提示词**（用户裁决：「CR 应该支持自己增加提示词」）：自定义提示词在**发起 CR 弹窗**与仓库 / 项目「编辑 CR」中设置（§8.3），用户追加自己的评审要求（如「重点看并发与鉴权」「忽略命名 nit」「按团队规范检查错误处理」）。它与所选工作流（内置 prompt / 技能）**合并进评审首条输入**，不替换工作流；**只读约束（§12）不被自定义提示词覆盖**（提示词里写「可以改代码」也无效）。设置页可管理常用提示词预设（待实现）。

### 3.4 CR 插件化与入口门控（P1 已实现，2026-11-29）

CR 的「触发 + 规则」层做成内置插件 `code-review@zcode-plugins-official`（纯内容型 commands + skills，默认启用），契约见 [docs/plugins/code-review-plugin.md](../plugins/code-review-plugin.md)。要点：

- **双入口**：审查中心 / Git 中心发起（托管后台 guarded 会话，现状不变）+ 窗口内 `/cr` 命令（就地评审：当前会话跑技能、产出 `::code-comment`，权限跟随当前会话、无 guarded 强制——取舍在命令说明中明示）。
- **门控范围 = CR 独占入口**：侧栏「审查」按钮、review 主视图、「文件变更」弹层评审入口（原 GitActionMenu 评审组，2026-12-03 迁移，见 §3.2）按插件 enabled 门控（`useCodeReviewPluginGate`，与 Computer Use 输入框入口同模式）。GitPane / 查看变更 / quickPick「添加审查标签」是 Git 变更视图，不跟随。评审服务与连接层 flag 常驻不摘除（插件运行时可启停，门控即时生效）。
- **底线单源（2026-11-30 收口）**：收敛底线与 `::code-comment` 契约只存在于插件 `SKILL.md` 一处；`/cr` 命令文本只引用技能、不再手抄规则副本；工程测试读取 `SKILL.md` 断言指令格式在场（解析器依赖，防漂移）。旧「`CODE_COMMENT_OUTPUT_SPEC` 双份维护」约定废止。
- 就地产出的发现项 P1 仅会话内展示；「导入本会话发现项」归 P2。

## 4. S1：本地未提交改动

**对象**：当前工作区的 diff。来源三选一：未暂存 / 已暂存 / 分支差异。**入口**：本地变更是变更来源而非独立页签（§3.1）——按仓库点本地仓库的「本地未提交变更」入口；Git 中心亦可发起。v7 起无项目聚合形态（联合 CR 移除），多仓库分别发起。

**分支差异的基准必须可见**（2026-12-06，用户反馈「这个分支差异怎么知道是跟哪个分支差异呢」）：分支差异的基准 = 当前分支的 upstream（`GitRepositorySummary.trackingBranchName`，与 GitPane branch 来源同语义；服务端 `ReviewScopeResolveParams.baseRef` 缺省时即取它），弹窗在「分支差异」选项上直接显示基准（形如 `vs origin/feat/x`）。基准是系统替用户选的事实，不能只在数据层存在而不渲染。当前分支没有 upstream 时该来源**禁用并在选项上写明原因**：缺省比对会解析出空变更并落到 SCOPE-08「零变更不空跑」被拒，让用户能选一个必然失败的来源不如直接禁用并说明；已选中该来源而基准随后不可用时回退到「未暂存变更」。基准数据由宿主（`GitActionMenuHost`）传入，本模块不做 git 探测（CONTRACT 不变量不变）。

**基准可选**（2026-12-07）：选中「分支差异」后才在选项下缩进出现基准选择器，选其他来源不渲染。候选来自新增服务 `IGitService.listBranchTargets`：远端分支（`for-each-ref refs/remotes`，排除 `<remote>/HEAD` 符号引用）+ 本地分支（排除当前分支），**只列本地已有的 ref**——基准 ref 不存在时不静默出空 diff。排序：上次使用 → 仓库默认分支（`refs/remotes/<remote>/HEAD` 的 symref 目标）→ 我的上游 → 其他远端 → 本地。默认值 = 该仓库上次选的基准（localStorage 按仓库键持久化），没有记录才用仓库默认分支，默认分支也拿不到时回退 upstream。选定值随 `ReviewTargetSelection.baseRef` 下发，`ReviewScopeResolveParams.baseRef` 已支持显式基准（缺省仍按 upstream）。当前分支没有 upstream 且没有默认分支时该来源禁用并写明原因（沿用上一条规则）。评审与后续创建 MR 的目标分支共用这一套候选与记忆。

**流程**（已实现）：

```text
会话状态行「文件变更」弹层 → 发起代码评审 → 选作用域 × 来源 × CR 配置（§3.2）
  → IReviewScopeService.resolve 生成 ReviewPlan（按 repoRoot 去重、跳过非仓库）
  → createSession（只读评审会话，输入 = 计划按仓库分节 + CR 配置追加）
  → registerReview 登记空记录
  → 会话产出 ::code-comment → registerFindings 回填（findingId 由 Host 生成）
  → 审查中心展示发现项
```

**不发表评论**：本地未提交变更没有对应 MR，S1 只做「让 AI CR 未提交代码」+「让 AI 修复发现项」，**不提供评论发表入口**（无 MR 可发）。发现项详情底部只有「直接修复 / 出方案」，没有「发布到 MR / 自动发表」。想发评论的正确路径：先提交推送形成 MR，再用 S2/S3/S4 的 MR 来源评审后发布（§9.1）。

**让 AI 修复**：勾选发现项 →「直接修复 / 出方案」→ 新建修复会话（输入 = findingId + 文件 + 行 + 问题清单，跨仓库按仓库拆会话）→ 执行推进到「待确认」并落地方案 + diff → 人查看修复方案确认 →「已修复」（§8.4、§10.4）。修复只落本地工作区，不 push / merge / 建 MR（D6、§8.2）。此动作对所有来源的发现项可用（S1~S4、S6）。

## 4b. S6：worktree 分支合并前 CR（v7 新增）

**对象**：受管 worktree 的分支 vs 合并目标 diff（`baseRef...HEAD`）。对象模型、base 快照口径、合并闭环、旧 Host 门禁见 §3.1b；发起来源分账见 §3.1c。

**流程**：

```text
审查中心 → 按 worktree → 左列点开项目（探测该项目各仓库的受管 worktree）
  → 点某个 worktree → 打开对象详情（代码变更 = 分支 vs base 快照 diff + CR问题）
  → [发起 CR]（弹窗显示 base，可改；确认后台运行，发现项挂本 worktree 记录）
  → 问题清零（待修复 → 修复 → 确认）→ [合并回主分支]（mergeIntoBranch 编排）
  → worktree 删除（worktree 管理）→ §3.1d 清理联动删记录
```

Git 中心（会话内）发起时作用域可选 worktree（当前会话 cwd 位于受管 worktree 时默认选中该 worktree）；此类发起 `origin = "session"`，归会话 tab，但其对象 diff 仍是 worktree 分支语义。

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

自建实例通过 host 环境变量切换：GitHub `GH_HOST=<hostname>`，GitLab `GITLAB_HOST=<hostname>`；前提是该 hostname 已 `gh auth login --hostname` / `glab auth login --hostname`。未登录 → 明确报错并给登录指引，不静默失败。可用性探测（`auth status`）同样按目标 hostname 限定（`--hostname`）：本地工作区链路与远程仓库身份一样注入 host env，探测只看目标实例；多 host 并存（包括其它实例的未登录残留条目）不得互相污染登录态判断。

**外部评审会话的 cwd**（拍板 v2 未决问题 3；2026-11-30 二次修订：评审由 **Host 代克隆**，agent 不再自克隆）：评审输入**不内联 diff 文本**，只携带事实（MR 元信息、refs 与 headSha、变更统计与文件清单）。**发起评审时由 Host 侧 `clonePullRequestWorkspace`（§6 克隆隔离约束，与修复链路同一条）代为克隆并检出 MR head**（本地分支 `mr-<n>`）；评审会话的 **cwd = 克隆目录**，事实块声明「cwd 是已检出该 MR head 的克隆目录」，agent 在其中只跑只读 `git diff origin/<base>...HEAD` 取变更。理由：评审会话的产品定义是只读、后台、无人值守——agent 自克隆要求写盘 + 网络 + 凭据，只能靠 prompt 约束（三道防线中最弱的一道），而 Bash 只读判定也会拦住 `git clone`，链路跑不通；Host 代克隆让会话内只剩只读 git，只读约束真正可强制。克隆失败（凭据 / 网络）在发起编排层如实报错，用户可改选 MR评论，评审会话本身不承担克隆职责。评审与修复共用同一克隆落点，「评审完顺手修」零成本衔接。

**流程**（识别已实现，免 clone 评审待接）：

```text
+ 评审链接 → 粘贴 URL → parseReviewUrl 识别
  → resolvePullRequestUrl 取 MR 元信息与变更事实（--repo，免 clone，不取 patch 全文）
      → Host 代克隆（clonePullRequestWorkspace，落点 = §6 克隆隔离约束）检出 MR head
      → 建外部评审会话（cwd = 克隆目录，首条输入 = 技能指向 + 事实块 + headSha 钉死）
      → agent 只跑只读 git diff origin/<base>...HEAD → S5 工作流
  → [克隆并评审 / 修复]：评审已用同一克隆落点，直接进入可修复路径（S5 修复闭环）
```

克隆目录不进项目树（`project_id` 空），可一键转正为项目；只读评审与修复路径共用同一落点，便于「评审完顺手修」。

**克隆隔离约束（2026-11-30 拍板）**：克隆落点按**仓库 + MR** 隔离——`reviews/<host>[-<hostname>]-<owner>-<repo>-<n>` 一个 MR 一份检出（hostname 段非默认托管域名时带上，避免跨实例同 owner/repo 碰撞），**多 个 MR 同时评审 / 修复互不影响**（各自的分支检出、文件改动、修复会话 cwd 完全独立）。代价是同一仓库多 MR 时的磁盘重复，用 `--filter=blob:none` 压缩；将来磁盘压力大可优化为「仓库一份共享克隆 + 每 MR 一个 worktree」，隔离语义不变，本切片不做。克隆产物登记住案（identity / MR / 路径 / 创建与最近使用时间 / 引用它的评审记录），作为转正与将来清理的依据：**有未完结发现项引用的克隆不清理**。克隆依赖本机 git 凭据链（https），失败如实报错并清理半成品目录；clone/fetch 命令显式放宽超时（默认 15s 会误杀）。

## 7. S4：按 git 仓库 CR 任意 MR

S2 只看「项目里的本地仓库」；S4 把仓库集合扩展到**任意仓库**，包括本地没有 clone 的远程仓库。

### 7.1 仓库注册表（待实现）

用户可手动添加远程仓库（粘贴仓库 URL），持久化到 Host 本机：

- 位置：`<dataBaseDir>/reviews/repos.json`（本机状态，不跨设备同步）。
- 内容：`PullRequestRepoIdentity[]`（§10.1）+ 添加时间 + 可选备注名。
- 服务：`IReviewHistoryService` 扩展 `listRepos / addRepo / removeRepo`（或独立 `IReviewRepoRegistryService`，见 §11）。
- 「按仓库看 MR」左列 = **用户添加的清单（2026-12-04 用户裁决）**：只显示注册表条目；本地探测不再自动立卡（旧规则自动立卡且无删除入口，用户否定）。本地克隆的身份命中注册表时并入对应卡（「已克隆」，点亮本地处理能力，§7.4）；未命中注册表的本地仓库不显示——想看就添加（贴链接或从项目导入）。
- **从项目导入（2026-12-04 新增）**：左列头「从项目导入」按钮（在「+」旁）→ 选项目 → 扫描其关联目录（root 本身 + 一层子目录；`IGitService.listGitRepoCandidates` 纯 fs 预筛 + 既有探测复核）→ 勾选批量加入注册表。清单去重三处：同 repoRoot 探测去重、同身份多克隆合并一行（列全部位置）、已在注册表标「已在列表」默认不勾；origin 解析失败的行标原因不可勾。**同名同实例（同日实测补充）**：身份键不同但仓库同名 + 同托管实例的行（本地克隆 origin 是迁移前老地址的典型场景）标「同名仓库已在列表」不可勾——放行会让列表多一张 404 死卡（用户裁定）。

### 7.2 远程仓库列 MR（待实现）

`IPullRequestService` 的请求参数增加可选 `repo?: PullRequestRepoIdentity`：

- 有 `repo` → provider 用 `--repo <owner>/<repo>` + host env，**忽略 cwd 的 git 推断**，cwd 用 `reviews/external`。
- 无 `repo` → 复用推送远程解析同一回退链（`gitCliRepo.resolvePushRemote`：分支上游远程 → `remote.pushDefault` → `origin` → 唯一远程）推断平台与 owner/repo，S1 / S2 不受影响。fork 工作流（远程只有 `fork`，或 `origin` / `upstream` 并存）按同一规则识别，**不要求远程名为 `origin`**。

这是最小增量：不新增一套并行方法，现有 `listPullRequests / getPullRequestFiles / publishComment` 都通过同一个可选字段获得远程能力。`getCurrentPullRequest` 对远程仓库无意义（没有「当前分支」），远程只用 `listPullRequests`。

### 7.3 流程

```text
按仓库看 MR → [评审链接] → 粘贴仓库 URL → 解析 identity → addRepo
  → 选中远程仓库 → listPullRequests({ repo, state: "open" })（免 clone）
  → 点任意 MR → 加载已有问题状态（无则登记）→ S5 工作流（来源 = pull-request，远程定位）
```

至此 S2 / S3 / S4 收敛到同一个 MR 详情面板与同一套评审 / 发布链路，差异只在「定位方式」（本地 cwd vs 远程 repo identity）与「cwd 是否有 git」。

### 7.4 可修复工作区解析（2026-11-30 新增）

评审（只读）永远不需要本地代码——diff 经平台 API 获取（§6 表）；**只有修复需要可写检出**。远程 MR 点「自己处理」时的可修复工作区按固定顺序解析，全产品只有这一处判断（发起弹窗、详情修复按钮、Git 评论修复共用，不各自散落判断）：

1. **本地克隆匹配**：本地探测到的仓库解析 origin 身份（host + hostname + owner/repo，纯文本解析 remote URL，不依赖 gh/glab 登录态），与目标 identity 按 `pullRequestRepoKey`（含 hostname）比对。命中 → 直接用本地检出，零下载。
2. **按 MR 克隆**：无本地克隆 → 克隆编排（§6 隔离约束：`reviews/<host>[-<hostname>]-<owner>-<repo>-<n>`，blob:none + fetch 检出 MR head 到本地分支 `mr-<n>`，目录已存在则复用），成功后以克隆目录为修复工作区。**跨目录会话的 cwd 传递走 Host 受控放行（2026-11-30 修订）**：`createSession.cwd` 仍是 Host-only 字段（防 renderer 伪造任意工作目录），Host 只放行**落在 `<dataBaseDir>/reviews` 管理目录内**的 cwd（克隆编排产物）——S3 外部评审与「克隆后评审 / 修复」的 cwd 都是该落点，workspaceId / 记录归属仍是发起 workspace；对未声明 `worktreeCwd` capability 的旧 CLI 直接可读拒绝（不静默回落发起工作区，否则事实块的 cwd 声明变成假话）。**仓库工作区（用户目录）的 cwd 本轮不放开**：Host 侧没有「任意用户目录」的权威清单，命中克隆 / 仓库卡的跨目录修复与单仓库评审保持既有行为（会话 cwd = 发起工作区，agent 经绝对路径访问目标仓库），待后续受控方案。发起弹窗保持 pending 防重复发起，克隆失败保留弹窗可改选 MR评论。
3. **不可用**：克隆失败（无凭据 / 无网络）→ 如实报错回退 MR评论；宿主不支持（Web 独立宿主克隆目录无项目归属，`project.remote-project-required` 门禁）→ 该端禁用克隆入口并说明，不做假按钮。

**本地克隆命中时的两条守卫**（切分支是对用户工作区的侵入动作）：

- 检出脏（有未提交改动）→ 拒绝在此工作区修复，提示先处理本地改动；不自动 stash。
- 当前分支 ≠ MR head 分支 → 弹窗确认「检出 MR 分支（当前 X → Y）」后才执行 fetch + checkout；不静默切。

**边界（v1 如实声明）**：本地克隆命中路径下，同一本地仓库同时只应有一个修复会话在跑——P0 不做分支互斥锁，弹窗提示承担约束；按 MR 克隆路径天然无此问题（目录隔离）。本地探测仓库与注册表条目身份一致时**合并为一张仓库卡**（副标题标注 hostname/owner/repo 与「已克隆」；「同一仓库只展示一条」原则的延伸）。**仓库列表加载策略（2026-11-30 改版）：左侧秒出、git/MR 数据点谁加载谁**——左侧只读落库来源（本地 = 项目 roots、远程 = 仓库注册表），打开页面不发起任何 gh/glab 调用；git 探测（是否仓库 / 身份 / 脏标记）在打开时并行跑一轮（纯本地子进程，亚秒），**MR 列表一律按需加载**（选中仓库卡时才查该仓库的 gh/glab）。合并因此不再依赖 MR 列表健康对账：身份一致即合并（旧「本地 0 条 vs 远程 N 条保留双卡」规则废止——按需加载下两份列表不再同时在场，重复对账无意义）；合并卡 / 本地卡点击后走本地 gh 列 MR，纯远程卡点击后走 `--repo` API。**CrConfig 继承键跟随仓库身份（remote-repo scope），不随克隆落点变化**——换检出目录配置不丢；本地路径级配置作为继承链后备。评审记录的工作区来源可由对象形状推导（workspacePath 与 repoIdentity 并存 = 本地命中），不新增字段。**移除仓库（2026-12-04 修订，修复「添加的仓库删不掉」）**：「移除仓库」= 删仓库注册表条目（`repos.json`），成功后 UI 乐观同步 `repoGroups`（纯远程卡与合并卡都立即整卡消失——同日裁决：列表 = 我添加的清单，撤销添加即不显示；本地克隆不动，重新添加即并回），失败经页面提示条报错不再静默；合并卡（本地克隆在场）同样提供移除入口（菜单文案「移除添加的仓库」），只影响注册表不触碰本地克隆。**列表只认添加的（同日裁决）**：纯本地仓库不再自动立卡，本地探测仅用于身份合并点亮本地处理能力；批量入口见 §7.1「从项目导入」。

## 8. S5：问题工作台（统一工作流）

任何对象（本地变更 / MR）进入详情面板后，走同一条「问题 → 修复 → 解决」工作流。问题两来源各自独立（§1），但共享修复闭环。

### 8.1 看代码变更

- 本地 MR：`getPullRequestFiles({ workspacePath, ref })` 取 patch 拼 diff。
- 远程 MR：`getPullRequestFiles({ repo, ref })`（`gh pr diff` / `glab mr diff`）。
- MR patch 渲染复用 `DiffViewer`（`@pierre/diffs` PatchDiff：shiki 高亮 / 行号 / word-diff）（2026-12-02 修订：旧实现裸 `<pre>` 直吐 patch 文本，本条欠账收回）；patch 文件卡片**默认折叠、展开才挂载渲染**（MR 常见数百文件，不全量铺开），卡片头含路径 / 状态 / ± 行数，顶部路径过滤框缩小范围；缓存按 `ref.headSha` 失效；patch 快照仍不落盘（§7）。
- **diff 行级评论入口（2026-12-02 新增）**：拖选 / gutter 点选 diff 行，或点卡片「评论」（文件级）→ 评论框 → 直达发布为平台 Git 评论。锚点与 §9.2 发现项同一条降级链：选中行可锚定（`isLineAnchorable` 预检，新侧=right / 旧侧=left；多行选区取起始行单行锚，GitLab `line_range` 需 `line_code`）→ 行级锚；不可锚定 → 文件级；平台拒锚 → PR 级重发。发布直达不落草稿（草稿页签已废，§8.3）；发布成功刷新 Git 评论。
- 本地变更的「代码变更」页签复用 Git 面板同一套变更视图（`GitPane`：来源切换 + 文件清单 + 行级 diff 卡片），不自绘整段 diff 文本——文本拼接无法按文件定位 / 折叠，也与 Git 面板视觉分叉。仓库卡按 `repoRoot`（整个仓库）打开，不按探测入口的子目录过滤。
- MR 列表为空时区分「无远程（纯本地仓库，正常）」与「有远程但 CLI 不可用（`getProviderState.reason` 显性展示）」，不静默显示 0 条。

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

**发起 CR 时弹窗勾选处理方式与自动动作授权**（用户裁决：「自动发表、CR 问题自动修复都在 CR 的时候勾选」）：MR 列表行内 / 本地变更卡 / 项目目录卡点「发起 CR」，弹出选择弹窗，勾选本次 CR 后的主路径与自动动作，确认后才开始评审：
- **自己处理（本地修复）**：评审完成 → CR问题页签 → 勾选 → 直接修复 / 出方案；可勾选**「完成后自动修复」**（评审完成后 Host 自动对 CR 问题执行直接修复，仍推进到「待确认」人工闸门，不会自动确认已修复）。
- **MR评论**：仅 MR 可选；评审完成 → MR评论页签 → 编辑评论 → 确认发布；可勾选**「完成后自动发表」**（Host 编排自动发布，仍过 §9.3 行级校验、优先级阈值与 head 漂移拦截）。
- 两个自动授权跟随所选路径联动显示，且**只对本次评审生效**（下次发起不残留）；agent 会话始终只读，自动动作执行者是 Host（§9.5）。

**弹窗同时编辑工作流、技能、提示词、ACP、模型与思考程度**（用户裁决：工作流和技能是两个东西；「仓库和项目都要支持编辑 CR，还要支持选 ACP 和模型，就是会话主 agent 的」；「还有思考程度」「思考程度跟模型走，不写死」）：评审执行配置共六项——**工作流**（内置 review 执行流程）、**技能**（不使用 / cross-cr / code-review-ocr）、**自定义提示词**、**ACP 后端**、**模型**与**思考程度**（选项跟随所选模型的推理档位动态提供，切换模型即刷新；不支持档位调整的模型只有「默认思考」），都在弹窗内设置。**2026-12-05 修复（用户报「思考程度选择不了」）**：内置 Agent 原先把候选写死为单档「默认思考」，改为按所选模型目录解析推理档位（`resolveModelThoughtOption`，与输入框同一口径），且选中档位随 `modelSelection.options.reasoningLevel` 真正下发会话（原先只落 runConfig 快照、选了没效果）；未选模型 / 模型或后端不提供档位时**不渲染单选下拉**，如实显示静态「默认思考」+ 说明（不做点开选不了的假控件）。配置的保存与继承规则：
- **持久配置只保存在仓库 / 项目级**：仓库卡、项目卡「编辑 CR」保存 `CrConfig`（workflow / skill / customPrompt / acp / model），作为其下发起 CR 的默认；仓库未配置时继承所属项目配置，仍未配置用内置默认。
- **发起 CR 时可临时修改，但只对本次评审生效，不写回配置**：MR 行内、本地卡、目录卡的发起弹窗初始值取继承配置，用户改动随本次评审会话生效；下次发起回到继承配置。
- 详情页只显示**评审运行状态**（运行中含本次使用的 ACP / 模型，会话事实），不提供配置编辑，也不作为下次默认。
- 工作流执行模型见 §3.3；只读约束不被自定义提示词覆盖（§12）。

**CR 问题详情弹窗**（用户裁决：「问题太多，卡片看不明白，要弹窗分三类」）：点问题卡片打开详情弹窗，固定三区：**【问题】**优先级 / 标题 / 位置 / 描述 / 状态；**【修复建议】**AI 建议，待修复状态可直接修改并保存，进入修复流程后只读（改方案须退回重修）；**【修复方案】**已落地的方案与 diff，未生成时提示由「出方案 / 直接修复」产生。卡片上的快捷动作保留不变。

本次选择保存在评审记录 `handlingMode: "fix" | "pub"`，产出的发现项继承为 `disposition`，不是等 AI 评审完才决定，也不由 AI 自行决定。默认只负责减少点击：自己的 MR / 本地 diff 默认「本地修复」，别人的 MR 默认「发布评论」，用户发起前可改。评审后仍允许逐条切换 disposition 处理例外；批量动作只作用于对应意图的勾选项。免 clone 外部 MR 没有可写工作区，选「本地修复」时必须先克隆 / 建 worktree，否则只允许发布评论。可修复工作区的解析与守卫统一走 §7.4（本地克隆匹配 → 按 MR 克隆 → 不可用如实报错）；「克隆并评审」编排（§7.4 第 2 步）落地前为过渡态：禁用态文案如实指向现行出路——**自行克隆仓库并添加为本地工作区后再发起**，不得出现「请先克隆再修复」这类指向产品内不存在入口的死胡同提示（2026-11-30 修订）。

**详情页按两条路径分成「CR问题」与「MR评论」两个页签**（用户裁决：自己修复的叫 CR问题，发别人的叫 MR评论）。前者只呈现本地修复闭环；后者中的发现项直接充当可编辑评论，确认后发布并转入 Git 评论。取消独立「草稿」页签，避免重复；发布失败不丢内容，仍在 MR评论页标记失败并可重试。

**问题详情弹窗按路径分形态**（用户裁决：「修复状态放右上角；MR问题又不是我要修复，打开都没有修复方案」）：点问题卡片打开详情弹窗，**修复状态徽章固定在标题右上角**。CR问题路径展示【问题 / 修复建议 / 修复方案】三区；MR评论路径只展示【问题 + MR评论】可编辑内容，不出现修复建议与修复方案——那是本地修复闭环的信息，与发给别人修的问题无关。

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

**修复建议可编辑、可补充**：「出方案」弹层中每个问题的 AI 建议都是可编辑文本，并有独立「我的补充 / 修改要求」输入框。用户可直接改文件范围、改法、测试要求，也可保留 AI 建议只补充约束；确认执行时，`editedFixPlan + userNote` 一起进入修复会话输入，并持久化到对应 finding / GitCommentFix，后续「查看修复方案」可见。执行后的 `recheck` 状态若要修改方案或补充要求，必须点「退回重修」并直接重新打开可编辑方案，再执行生成新 diff；不能编辑方案后直接把旧 diff 确认成已修复。

**问题列表分页**：AI 发现项与 Git 评论分别分页，产品默认每页 20 条（原型用 5 条演示）；切换筛选时回第一页，翻页不清空勾选，批量按钮统计所有页面的已选项。分页只改变展示范围，不改变状态归属与批量修复的跨仓库拆会话规则。

**修复方案（fixPlan）是问题的属性**：记录「改哪个文件、怎么改、为什么」+ 改动 diff，挂在 finding / comment（Git 评论挂本地修复层 §10.5）上，修复后在「查看修复方案」弹层里可看。**两道闸门**：「出方案」是动手前审改法（可跳过走直接修复）；「待确认」是动手后审结果——无论哪种模式，修复执行只到待确认，人看了方案 + diff 确认才置已修复，不允许「修了但不知道改了啥、也没人看过」。

修复只落本地工作区，不 push / merge / 建 MR（D6）；产物由人决定是否提交。单次修复自主、多轮自动循环 v1 不做（沿用 D6）。唯一例外是 PR 评论自动修复确认后的提交与推送（§8.7 功能二）。

### 8.5 发布评论：reviewer 输出（反方向）

当我 CR 别人的代码（我是 reviewer），把发现项 / 手写评论发布到仓库给别人修。详见 §9：

- **确认后发表（默认）**：人勾选 / 编辑成草稿 → 点「发布」→ 逐条 `publishComment` → 成功删草稿、失败保留。
- **自动发表（opt-in，发起弹窗勾选）**：发起 CR 时在弹窗勾选「完成后自动发表」。评审完成 → Host 自动把发现项转评论并发布（过同一套校验）。**执行者是 Host 编排，不是 agent 会话**——agent 会话始终只读、不发布。授权只对本次评审生效，不跨评审残留。

本地变更（S1）无 MR，不走此路径（§4、§9.1）。

### 8.7 自动修复（v7.3，2026-12-07）

「自动修复」是**两个独立功能**（用户裁决：「这个是两个问题」）：触发来源与授权入口不同，不共享授权，只共享修复执行底座。

| | 功能一：CR 自动修复 | 功能二：PR 评论自动修复 |
| --- | --- | --- |
| 修什么 | 我发起 CR 产出的发现项 | 别人在我的 PR 上留的评论 |
| 授权入口 | 发起弹窗勾选，仅本次评审生效 | PR 详情按 MR 开关，与发起 CR 无关 |
| 触发 | 评审会话结束 | 应用定时检查（仅开关打开的 MR） |
| 终点 | 待确认（D6 不变） | 确认后提交、推送、回复并 resolve |
| 状态 | 已实现 | 已实现 |

**编排位置**：界面层，应用运行期间由会话运行时状态事件驱动（用户裁决不做宿主侧无人值守编排）；重启后打开审查中心时按持久化的编排状态恢复。

**共用底座**：

- **修复完成的推进以会话运行时状态为准**：修复会话离开活跃相位（与 §3.1「评审中」徽章同一事实源）且结果为 completed 才推进到「待确认」；failed 退回「待修复」。不读会话消息猜完成。重启后运行态缺失时改用任务持久化状态（`ZCodeTaskMeta.status`，记录最后一次 prompt 的结果）。
- **同一工作区同时只允许一个修复会话改文件**：自动派发经 Host `claimReviewAutoFix` 认领（文件锁内 pending → dispatched，§11.2），多窗口并发只有一个成功；同一工作区已有「修复中」的发现项时，手动「直接修复 / 出方案」拒绝并提示。
- **自动发起的修复会话显式使用自主模式（`guarded`）**：修复是后台会话，无人守着点确认，跟随用户默认模式（如「每次改文件前询问」）会停在等待确认。手动发起的修复仍跟随用户默认模式。
- **已知限制**：自主模式只对破坏性操作停下来确认（强推、`reset --hard`、丢弃改动等），普通 `git push` / `git commit` / `gh pr comment` 直接放行，创建会话协议也不支持工具拒用清单。因此「修复只改本地、不提交不推送」目前只有会话输入约束一道防线，待会话级确认规则统一收口（§12 评审会话的只读强制同样受益）。

**功能一：CR 自动修复**（细化 §8.3 的「完成后自动修复」与 S5-03b）：

- **授权**：发起弹窗选「自己处理」后出现「评审完成后自动修复」勾选与范围（全部 / 仅 P0+P1（默认）/ 仅 P0），只对本次评审生效。入口是审查中心发起弹窗；Git 中心发起与批量 CR 暂不提供。
- **触发**：评审会话离开活跃相位。completed → 回填发现项 → 筛选 → 派发；failed → 自动修复置为失败，不派发。
- **筛选**：待修复、处置意向为本地修复、优先级不低于所选范围的发现项；没有可修项即结束。
- **派发前检查**：命中克隆的远程 MR 沿用 §7.4 守卫；该工作区有会话正在运行，或已有修复中 / 待确认的改动时不派发，记录等待原因，下次扫描重试。
- **执行**：本次发现项合并为一个修复会话，修完停在「待确认」，仍走 §10.4 人工闸门。
- **编排状态**（`ReviewRecord.autoFix.status`）：`pending` 等待派发 → `dispatched` 修复会话已创建 → `done` 已推进到待确认；任一步失败为 `failed`。`dispatched` 而没有修复会话 id 表示派发中断，重启后回到 `pending`。

**功能二：PR 评论自动修复**（已实现 2026-12-07）：

- **授权**：PR 详情「Git 评论」页签头部的开关，默认关闭，按 MR 保存在本机。本地没有克隆的远程 MR 不能开启。
- **检查**：应用运行期间定时检查开关打开的 MR（间隔与每日轮数上限先取 5 分钟 / 5 轮，后续可配置）；检查失败只在详情页提示。
- **筛选**：线程未解决、未 outdated、本地修复层没有该线程的记录；同一 MR 本轮的新评论合并为一个修复批次、一个修复会话。
- **派发前检查**：工作区干净且当前分支是 PR 源分支；同一工作区没有待确认的修复。不满足时不派发并显示原因。
- **确认按批**：确认弹窗列出每条评论的改法、改动文件和可编辑的提交信息。确认后由 Host（不是 agent 会话）依次暂存、提交、推送到 PR 源分支，再逐条回复原线程并 resolve，最后整批标记已修复。推送被拒时不强推，保留待确认并提示先同步远端；回复失败可单独重试。不满意时整批退回重修。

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
| 自动发表（opt-in） | 发起 CR 弹窗勾选，评审会话完成 | Host 编排 | **仅 AI 发现项**；用户手写草稿仍需人确认 |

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
- 自动发表必须用户显式 opt-in（**发起 CR 弹窗勾选，仅本次评审生效**），默认仍是确认后发表；发布确认弹窗不再提供“以后自动”开关，授权唯一入口是发起弹窗。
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

### 10.3 新增 `CrConfig`（仓库 / 项目级 CR 配置，Host 本机持久化）

```ts
/** 仓库 / 项目级 CR 默认配置；发起时可临时覆盖，覆盖不回写。 */
export interface CrConfig {
  workflow: string;            // 内置 review / 其他执行流程
  skill?: string;              // 并入首条输入的技能；缺省 = 不使用
  customPrompt?: string;       // 自定义提示词，并入评审首条输入
  acp?: string;                // ACP 后端标识；缺省 = 内置 Agent
  model?: string;              // 会话主 agent 模型；缺省 = 所选执行端默认
  thinking?: string;           // 思考程度；选项由所选模型的推理档位动态决定，不支持档位的模型仅默认思考
}
```

存储位置沿用本机状态：`<dataBaseDir>/reviews/cr-config.json`，按仓库（repoRoot / 远程 identity）分键；继承顺序 MR/目录 → 所属仓库 → 内置默认。v7 起项目级分键废止（「按项目」视图移除）：存量 project 条目读取时不再匹配任何作用域、自然失效，不迁移；worktree 发起的配置继承源仓库（worktree 是临时工作现场，从仓库检出，配置跟仓库走，不为 worktree 单设分键）。`ReviewRecord` 增加 `runConfig?: CrConfig`（本次评审实际使用的配置快照，含发起时的临时修改）与 `sessions?: ReviewSessionRef[]`（会话族：评审 / 修复 / 复查各会话的引用、版本锚点、上下文占用与交接摘要指针，§8.6），仅作展示与追溯，不参与下次默认。

`ReviewRecord` 增加可选 `publishMode?: "confirm" | "auto"`（发起时选定）与 `handlingMode: "fix" | "pub"`（本次 CR 后的主路径，§8.3）；发布结果记录 `ReviewPublishedComment`（`findingId? / draftId? / commentId / url / publishedAt / trigger: "manual" | "auto"`），存评审历史，供审计与「已发布」展示。

**自动修复增量（v7.3，§8.7）**：`ReviewRecord` 增加可选 `autoFixPriority?: 0 | 1 | 2 | 3`（自动修复纳入的最低优先级门槛，缺省按 1 即 P0+P1）与 `autoFix?: ReviewAutoFixState`（编排状态：`status` 为 pending / dispatched / done / failed，另有 `fixSessionId?`、`reason?`、`updatedAt`）。两个字段存在即表示本次评审授权了自动修复；由 Host 持久化，读取不推断。

**PR 评论自动修复增量（v7.3，§8.7 功能二）**：

- `GitCommentFix` 增加可选 `autoBatch?: boolean`（由自动修复产生、按批确认）、`pushedSha?: string`（批次确认后已推送的提交，有值表示代码已在 PR 分支上）、`replyCommentId?: string`（回复原线程成功后的评论 id，重试时跳过）。同一轮的条目共用同一个 `fixSessionId`，批次不另设存储，按 `autoBatch + fixSessionId` 聚合。
- 开关存在 `comment-fixes.json` 顶层可选的 `autoFix` 字段，键与修复层同为 `pullRequestRefKey`：`{ enabled, workspacePath, headBranch, roundsDate, roundsCount, updatedAt }`。`roundsDate` 是本地日期，跨日清零；每日轮数上限 5。
- 线程占位：认领时在文件锁内把线程写成 `fixState = fixing`、`autoBatch = true`、没有 `fixSessionId` 的占位并计一轮；修复会话建成后补 `fixSessionId`，建不成则占位退回 `open`。占位残留（有占位但没有会话 id）在下一轮认领时视为可重新认领。

### 10.6 v7 增量：worktree scope / 发起来源 / 仓库分组

**`ReviewScope` 加 worktree 形态**（§3.1b）：

```ts
export type ReviewScope =
  | { kind: "repo"; repoRoot: string; workspacePath: string }
  | { kind: "worktree"; worktreePath: string; baseRef: string }
  // project 形态 v7 移除（联合 CR 废止）；存量记录读取时按未知 kind 跳过展示，不崩
```

- worktree 是独立工作树（§2 铁律 3：linked worktree 与主工作树不合并），`repos[0]` 的 `repoRoot / workspacePath` 均为 worktree 根（发现项文件路径与修复会话 cwd 同源）；`baseRef` 为发起时快照的合并目标分支（防漂移，§3.1b）。
- CrConfig 继承在发起编排层解析：worktree scope 经受管 worktree resolver 映射回源仓库 repoRoot 查 repo 配置，不按 worktree 路径查。
- **`CrConfigScope` 移除 project kind**；`crConfigStore` 读取按新 schema 校验，未知 kind（存量 project 条目）跳过不崩。

**`ReviewRecord` / `ReviewRegisterRequest` 加发起来源**（§3.1c）：

```ts
origin?: "session" | "review-center";   // 缺省读取时按 "review-center"（存量兼容）
originSessionId?: string;               // origin=session 时必填：宿主会话 id
sessionProject?: string;                // v7.2：发起时选择的「会话项目」名（新会话归属；会话 tab 分组键）
```

登记时写死（`registerReview` 透传，经 `updateReviewRecordMeta` 落盘），读取不推断；会话 tab 按 `origin === "session"` 过滤，对象视图按 scope 过滤。`sessionProject` 缺省读取回退按仓库归属项目推导（推导不出 = 「其他」），不迁移存量。发起编排创建会话时把所选项目作为会话挂靠项目（`createSession` context `projectId`；Web 独立宿主的 roots 门禁不变——cwd 不在所选项目 roots 内会被 Host 拒绝并如实报错，Desktop 本地宿主不拦）。

**仓库分组与标星（`<dataBaseDir>/reviews/repo-groups.json`，v7）**：

```ts
interface RepoGroupsStore {
  groups: string[];                       // 组名列表（有序）
  assignment: Record<string, string>;     // 仓库键 → 组名；未分配 = 未分组
  starred: Record<string, boolean>;       // 仓库键 → 标星（从页面内存态迁入）
}
// 仓库键沿用左列卡的 key：`local:<repoRoot>` / `remote:<host>:<hostname>:<owner>/<repo>`
```

读写并入 `IReviewHistoryService`（与 repos.json 同目录同性质的本机偏好）；写盘原子（tmp + rename）。

**评审历史服务新增清理接口**（§3.1d 生命周期联动，动作编排层调用）：

```ts
deleteReviewsByWorktree(params: { workspaceKey 上下文 + worktreePath: string }): Promise<number>;
deleteReviewsByOriginSession(params: { workspaceKey 上下文 + originSessionId: string }): Promise<number>;
```

返回删除条数供提示；不删会话本体。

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

  /** S3：按 URL 取 MR 元信息与变更事实（--repo）；不取 patch 全文（diff 由 Host 代克隆后的会话内只读 git 取）。 */
  resolvePullRequestUrl(params: {
    url: string;
  }): Promise<{ ref: PullRequestRef; summary: PullRequestSummary; files: string[] }>;
}

/** S4：仓库注册表（本机持久化）。可并入 IReviewHistoryService 或独立服务。 */
interface IReviewRepoRegistryService {
  listRepos(): Promise<PullRequestRepoIdentity[]>;
  addRepo(params: { repo: PullRequestRepoIdentity; label?: string }): Promise<void>;
  removeRepo(params: { repo: PullRequestRepoIdentity }): Promise<void>;
}
```

`resolvePullRequestUrl` 内部：`parseReviewUrl` 归一（UI 侧已做一遍，Host 侧用同一逻辑或接收已解析的 identity）→ 按 platform 选 gh / glab → `--repo` 取元信息与 diff。Host 侧解析复用 shared 纯函数，避免 UI / Host 两套解析漂移。

**v7 增量**（worktree / 分账 / 分组 / 清理）：

```ts
interface IReviewHistoryService {
  // 数据形状增量见 §10.6：ReviewRegisterRequest 加 origin/originSessionId；
  // CrConfigScope 移除 project kind（存量条目读取时跳过）
  // 分组/标星：全局本机存储（同 repos.json 无 workspace 维度）
  listRepoGroups(): Promise<RepoGroupsStore>;
  setRepoGroup(params: { repoKey: string; group: string | null }): Promise<void>;
  removeRepoGroup(params: { group: string }): Promise<void>;
  setRepoStarred(params: { repoKey: string; starred: boolean }): Promise<void>;
  deleteReviewsByWorktree(params: { workspacePath; workspaceIdentity?; worktreePath: string }): Promise<number>;
  deleteReviewsByOriginSession(params: { workspacePath; workspaceIdentity?; originSessionId: string }): Promise<number>;
}
```

- **worktree 列表不新造评审服务**（v7 实现收口）：复用受管 worktree 的 `IManagedWorktreeService.listWorktrees({ projectId })`（事实源 `git worktree list` + 受管目录布局，不缓存副本）；UI 侧 `useReviewWorktrees` 是只读投影（含源仓库 repoRoot 供 base 候选与配置继承）。合并走 `mergeWorktree`，UI 不直接触碰 worktree 管理（创建 / 删除仍走 worktree 管理弹窗，§3.1b 边界）。旧 Host 未提供该服务时 worktree tab 整体禁用并说明。
- 会话归档 / 删除编排（session 管理链路）在动作落地处联动调用 `deleteReviewsByOriginSession`——**挂载点收口在 `zcodeTaskServiceAdapter`**（archiveTask / deleteTask / deleteArchivedTask(s) / permanentlyDeleteArchivedTask；桌面 Controller 与 CLI `SetSessionArchived` 两条链路最终都经它）；worktree 删除编排（`managed-worktree-tasks` removal）联动调 `deleteReviewsByWorktree`（store 层遍历全部 workspace，因 worktree CR 可能从任意 workspace 发起）。联动点在编排层（窄端口注入，不 import 评审服务类型），不在评审服务内监听；清理失败只 warn 不回滚。
- `ReviewLaunchRequest`（发起编排，`useReviewSessionLauncher`）扩展：`scope` 支持 worktree 形态（弹窗已显式 base）；`launch` 带 `originSessionId`（会话内发起时传——`origin=session` 登记；无会话上下文不传 → 按对象归属）。评审会话执行 cwd 的 Host 白名单（`isManagedReviewCwd`）扩展放行受管 worktree 根。
- 会话内 Git 中心发起收敛为 repo 作用域（`ReviewTargetDialog` 移除 project 选项；§4b 的 worktree 会话内发起入口归后续切片）。

**自动修复增量（v7.3，§8.7）**：

```ts
interface IReviewHistoryService {
  /** 自动修复认领：文件锁内把 autoFix.status 从 pending 改为 dispatched；非 pending 返回 false。 */
  claimReviewAutoFix(params: { workspacePath; workspaceIdentity?; sessionId: string }): Promise<boolean>;
}
```

`ReviewRecordMetaUpdateRequest` 增加可选 `autoFix` / `autoFixPriority`，发起登记与编排推进共用同一入口。

**PR 评论自动修复增量（v7.3，§8.7 功能二）**：

```ts
interface IReviewHistoryService {
  /** 全部开关，是定时检查的输入。 */
  listCommentAutoFixSwitches(): Promise<CommentAutoFixSwitch[]>;
  /** 打开或关闭某个 MR 的开关；同一天内重新打开保留当日轮数。 */
  setCommentAutoFixSwitch(params: CommentAutoFixSwitchSetRequest): Promise<void>;
  /**
   * 认领线程：文件锁内检查开关仍开启、当日轮数未超上限，占用从未处理或上一轮整批退回的线程
   * （写成占位并计一轮），返回实际占到的线程 id；不满足时返回空数组。
   */
  claimCommentAutoFixThreads(params: CommentAutoFixClaimRequest): Promise<string[]>;
}
```

### 11.3 宿主边界（已实现，v3 更正）

`reviewHistoryService` / `pullRequestService` 经 `reviewCollaborationServices` 开关注册：

- **桌面 renderer**：开启。
- **普通 web 连接**（`connectViaWebSocket`）：开启（v2 写的「web 不提供」已过时，websocket.ts + web/main.tsx 已透传）。
- **手机远控桥**：不开启（远控复用桌面 Host attachment，不另起服务）。

## 12. 评审任务与只读强制（D2，沿用）

评审 = 受限的只读 agent 会话，复用现有运行时 / 权限 / 事件流 / 持久化。只读靠**机制强制**三层：

1. **工具面收口**：`createSession` / `resume` 带 `toolDenylist`，拒写类工具（Edit / Write / ApplyPatch）；resume 必须沿用 create 的工具面约束。
2. **Bash 只读策略**：读命令自动放行，写命令直接拒绝并说明「评审为只读」，不弹审批挂起。既有判定表已覆盖 `git diff/grep/log/show/status/rev-parse/…` 与 `gh pr view/diff/list/checks`。
3. **Prompt 约束**：只读边界声明在插件 `SKILL.md`（唯一提示词源，agent 会话内加载 `code-review` 技能；第三道，非唯一）。会话首条输入 = 技能指向一句 + **纯事实块**（仓库键 / cwd / 变更来源与 refs / 变更统计 / 文件清单≤100 截断），**不内联 diff 文本**——本地来源 agent 自行 `git diff`，MR 来源自行 `gh pr diff`，外部链接 MR 由 **Host 代克隆**（§6）后 agent 在检出目录里只读 diff（2026-11-30 起；agent 自克隆形态废止：写盘动作不进只读会话，克隆职责归发起编排层）。

**自定义提示词不削弱只读**：用户追加的提示词（§3.3）只改变评审关注点，合并进首条输入；只读由工具面 + Bash 策略**机制强制**（第 1/2 道），提示词写「可以改代码」也无效。

**当前偏差（待收口）**：v4 `createSession` payload 尚不支持 `toolDenylist`，只读目前只有 prompt 一道防线；工具面收口需会话创建编排层落地（§14）。

发现项指令通道复用 `::code-comment{title body file start end priority}`，新增可选 `repo`（归属）/ `resolves`（复查）参数，解析器零改动（开放记录）。归属校验与路径归一在 Host 登记时执行，不猜（ATTR-01）。

**输出收敛底线**（2026-11-29 增补，治「评审产出过多」；2026-11-30 改单源）：底线与 `::code-comment` 契约只持有在插件 `skills/zcode-code-review/SKILL.md` 一处——只报告确定的问题；发现只锚定 diff 新增行（`+` 行），不评审未改动的既有代码；同一根因的多处问题合并为一条发现；只报 P0–P2，风格 / 命名类 P3 不单独输出；最多 10 条，超出只保留优先级最高的；单条 body ≤300 字。`/cr` 命令文本与托管路径首条输入都只引用技能，不再手抄规则副本；工程测试读取 `SKILL.md` 断言指令格式与底线关键词在场（解析器依赖，格式漂移直接炸测试）。

## 13. 状态所有权

| 数据 | 权威所有者 | 说明 |
| --- | --- | --- |
| 评审过程与发现项原文 | CLI（session 同源） | 评审是会话 |
| 评审历史 / findingId / 状态标注 | Host 本机存储 | 可重建投影，不跨设备同步；生命周期跟随挂载点（§3.1d：worktree 删除 / 宿主会话归档删除 → 联动清理） |
| 评论草稿 | Host 本机（`<dataBaseDir>/reviews/<workspaceKey>/drafts/`） | 发布成功清除，失败保留 |
| 仓库注册表 | Host 本机（`reviews/repos.json`） | S4 远程仓库 |
| 仓库分组与标星 | Host 本机（`reviews/repo-groups.json`） | v7 新增；本机偏好，按仓库键（`local:<repoRoot>` / `remote:<identity>`）归组，原子写（tmp + rename） |
| 既有评论 / PR 事实 / files 快照 | `IPullRequestService` 读取缓存 | 按 `workspaceKey` 隔离，快照按 headSha 失效 |
| 发布结果（含自动发表审计） | 远端平台 + Host 留 commentId/url | 成功后草稿清除 |
| 工作区变更 | `IGitService` | 不变 |
| 受管 worktree 清单 | `git worktree list` + 受管目录布局 | 唯一事实源，不缓存副本（worktree.md §5） |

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

### 已实现（2026-11-29，v6 对象工作台主链路）

| 能力 | 位置 |
| --- | --- |
| shared 增量：`PullRequestRepoIdentity` / `PullRequestComment` / `GitCommentFix` / `CrConfig` / remote 键解析 / 请求可选 `repo`；`parseReviewUrl` 上移 shared（Host/UI 共用） | `packages/shared/src/pull-request/` |
| glab / gh provider：`getPullRequestComments`（discussions / reviewThreads）/ `resolveDiscussion`（PUT / GraphQL）/ `fetchPullRequestSummary` / API 发布带 commentId / 自建 host env（GITLAB_HOST / GH_HOST） | `gitlabCliProvider.ts`、`githubCliProvider.ts`、`cliRunner.ts`（env 支持） |
| `IPullRequestService`：`getPullRequestComments / resolveDiscussion / resolvePullRequestUrl` + 请求可选 `repo`（免 clone cwd = `reviews/external`） | `pullRequest.ts`、`pullRequestService.ts` |
| reviewScope 支持 MR 来源（S2：平台 patch 拼 diff） | `reviewScope.ts` + `node.ts` 装配端口 |
| reviewHistory 增量：发现项补丁（fixPlan / userNote / commentText / disposition）/ 记录元信息 / `published` 态 / CrConfig / 仓库注册表 / comment-fixes 三存储 | `reviewHistory.ts`、`crConfigStore.ts`、`repoRegistryStore.ts`、`commentFixStore.ts` |
| v6 对象工作台：按仓库 / 按项目 + MR 行内发起 + 本地来源入口 + 详情四页签 + 双状态行 + 分页 + 标星搜索 | `ReviewCenterPage.tsx`（拆 `ReviewCenterLists.tsx` / `ReviewObjectDetail.tsx` / `reviewCenterModel.ts`） |
| 发起 / 编辑 CR 弹窗（处理方式 + 联合变更范围 + 六项配置 + 会话策略提示）+ 问题详情 / 修复 / 方案确认弹层 | `ReviewStartDialog.tsx`、`ReviewIssueDialog.tsx`、`ReviewFixDialog.tsx`、`ReviewPlanDialog.tsx`、`useReviewStartFlow.ts` |
| 修复闭环：批量修复建普通会话 → fixing → 懒推进 recheck（落地工作区 diff）→ 人确认 / 退回；Git 评论确认后回复 + resolve | `useReviewFixLauncher.ts`、`useReviewDetailActions.ts` |
| 发布闭环：发现项即评论 → 确认后发表（PR 级）→ `published` + commentId/url 留痕 | `useReviewCenter.publishFindingComment` |
| 发起请求扩展：MR ref 来源 / external-repo 远程 MR / handlingMode / publishMode / CrConfig 并入首条输入 | `useReviewSessionLauncher.ts`（`launch / launchExternal`） |

**本切片 shortcut（后续收口）**：① 只读强制仍只有 prompt + guarded 模式两道防线（评审会话创建已注入 `mode: "guarded"` / `agentBackendMode: "guarded"`，读类探查免确认、写操作仍拦截；toolDenylist 硬收口待会话编排层）；② CrConfig 的 acp / model / thinking **已注入** createSession config（`agentBackendId` / `agentBackendModelId` / `agentBackendThoughtLevel` / `modelSelection`，2026-11-29 二轮落地）；弹窗模型 / 思考候选已接真实数据（ACP 后端走 `useAcpAgentModels` 探测、内置走 `useModelSelectionView`，切换后端清空跨后端无效值）；③ 发布行级锚定已接并端到端实测（2026-11-29）：发现项带行号 → 单行 `CommentAnchor`（MR diff 新侧 `new_line`），仅文件无行号 → 文件级；**GitLab 的区间 `line_range` 端点要求 `line_code`（diff SHA 行代码），传 `{line,type}` 形状 400 拒绝（"must be a valid line code"），因此多行发现统一退化为起始行单行锚**（GitHub 的 `start_line+line` 行号格式不受此限）；平台拒锚（force-push 失效、行不在 diff 等）自动降级重发 PR 级不丢发布；UI 发布实测产出 `DiffNote`（token.ts:5）；④ 自动发表只落 `publishMode` 记录，Host 完成编排未接；⑤ 「克隆并评审」未开放（明确提示，不做假按钮）；不可修复对象的禁用文案统一指向「自行克隆仓库并添加为本地工作区」，不出现「请先克隆再修复」式死胡同文案（2026-11-30 修订）；⑥ 会话治理 §8.6 的 ctxPct / 收敛线 / 交接摘要未接（发起弹窗提示基于有无已有记录）；⑦ 新 UI 文案暂用中文常量（v6 原型语义），未全量进 i18n 词表；⑧ Web 独立宿主需在 `main.tsx` 连接开关打开 `reviewScopeService`（已修，漏开时 MR 行内发起报 `review_unavailable`）。

### 已实现（2026-11-29，CR 插件化 P1）

| 能力 | 位置 |
| --- | --- |
| 内置插件 `code-review@zcode-plugins-official`（commands + skills，默认启用，五处登记） | `apps/zcode-cli/packages/code-review-plugin/`、`official-plugin-definitions.ts`、`plugin-marketplaces.ts`、`sea-official-plugin-assets.mjs`、`prepare-agent-node-bundle.mjs`、`zcodeAgentOfficialPluginAssets.ts` |
| `/cr` 就地评审命令（引用技能）与 zcode-code-review 流程技能 | 插件包 `commands/cr.md`、`skills/zcode-code-review/SKILL.md` |
| 输出收敛底线收敛到插件 `SKILL.md` 单源；评审输入改为事实块 + 技能指向，不再内联 diff（2026-11-30） | `apps/zcode-cli/packages/code-review-plugin/skills/zcode-code-review/SKILL.md`、`packages/services/src/review/reviewPrompt.ts` |
| 三处 CR 独占入口插件门控（侧栏「审查」、review 主视图、GitActionMenu 评审组） | `useCodeReviewPluginGate`（`packages/ui/src/hooks/`）、`App.tsx`、`WorkspaceShellLayout.tsx`、`GitActionMenu.tsx` |

### 已实现（2026-12-07，自动修复两个功能与修复推进底座）

| 能力 | 位置 |
| --- | --- |
| 发起弹窗「评审完成后自动修复」勾选与范围；发起链路登记 `autoFix` / `autoFixPriority` | `ReviewStartDialog.tsx`、`useReviewStartFlow.ts`、`useReviewSessionLauncher.ts` |
| `ReviewRecord.autoFix` / `autoFixPriority`（存储校验 + 读写）；`claimReviewAutoFix` 认领 | `packages/shared/src/pull-request/index.ts`、`reviewHistoryStore.ts`、`reviewHistory.ts`、`reviewHistoryDescriptor.ts` |
| 修复推进改以会话运行时状态判定并重新接线（原先 `advanceFixProgress` 没有调用方，修复会话跑完会停在「修复中」） | `useReviewCenter.ts`、`useReviewAutoFix.ts` |
| 评审会话结束后自动派发修复（回填 → 筛选 → 工作区占用检查 → 认领 → 建修复会话）；重启后恢复 | `useReviewAutoFix.ts` |
| 详情面板自动修复进度行（等待评审 / 修复中可跳转 / 完成 / 失败 / 等待工作区） | `ReviewCenterDetailPane.tsx` |
| 按 MR 的自动修复开关、每日轮数、线程认领；开关列表 / 设置 / 认领三个服务接口 | `commentFixStore.ts`、`reviewHistory.ts`、`reviewHistoryDescriptor.ts` |
| 开关打开的 MR 定时检查（打开审查中心 30 秒后先查一轮，之后每 5 分钟）：拉评论 → 筛选 → 派发前检查 → 认领 → 建修复会话 | `useCommentAutoFix.ts` |
| MR 详情的自动修复面板（开关、等待原因、批次进度、跳转修复会话）与按批确认弹窗 | `CommentAutoFixPanel.tsx`、`CommentAutoFixConfirmDialog.tsx` |
| 按批确认：应用暂存、提交、推送到 PR 源分支，再逐条回复并 resolve；回复失败可重试，可整批退回重修 | `useCommentAutoFix.ts` |

**本切片 shortcut**：自动派发的修复会话显式用 `guarded`（自主模式）创建，但自主模式不拦普通提交 / 推送，「不写远端」只有会话输入约束（§8.7 已知限制），会话级确认规则落地后升级。Git 中心发起与批量 CR 暂不提供自动修复（功能一）。功能二的其他边界：机器人评论与人写的评论同样处理，靠每日轮数上限约束；修复没有产生改动时不提交，只回复并解决线程；两个功能都要求审查中心所在窗口能连上目标工作区，没有打开工作区时不会派发。

### 待实现切片（按优先级）

**v7 导航重构切片（2026-12-02 立项，本轮实现）**——三 tab（仓库 / worktree / 会话）取代「按仓库 / 按项目」：

1. **仓库 tab 收口**：删「按项目」视图 / 项目级 CrConfig / 联合 CR（含 `GitActionMenu` 项目评审入口）；新增手动分组 + 标星落盘（`repo-groups.json`）。
2. **协议增量**：`ReviewRecord` 加 `origin / originSessionId`（读兼容：缺省按对象归属）；scope union 加 `worktree`（`worktreePath + baseRef`）；shared 与 UI 契约同步、严格类型与运行时校验。
3. **worktree tab**：项目 → 受管 worktree 两层导航（点开才探测）；worktree CR 对象（base 快照、弹窗可见可改）；合并入口（`mergeIntoBranch`）；旧 Host 门禁禁用 tab。
4. **会话 tab**：会话内 Git 中心发起带 `origin=session` 登记；按宿主会话分组的记录视图（复用发现项 / 修复渲染）。
5. **生命周期联动**：worktree 删除 / 宿主会话归档 / 删除 → 按 scope / originSessionId 清理记录（评审历史服务新增删除接口；动作编排层联动调用）。

后续切片（v7 之前立的，未变）：

6. **S5 自动发表**：`publishMode` + Host 完成编排 + 审计 + 优先级阈值 + 设置项。
7. **行级 / 文件级发布 UI**：放开 diff 行级评论入口（窄屏隐藏），接 §9.3 校验与降级提示。
8. **只读强制收口**：`toolDenylist` 下发到 createSession / resume。
9. **设置页「代码评审」分区** + 评审工作流执行模型 + CrConfig 的 ACP / 模型 / 思考注入。
10. **评审运行中 / 失败态**：`ReviewRecord` 接会话状态。
11. **修复 / 复查链路增强**：复查匹配（§10.4 resolves）、多仓库修复按仓库拆会话编排。
12. **「克隆并评审」**：git clone --filter=blob:none 到 reviews/ 目录 + 可修复工作区。
13. **会话治理 §8.6**：ctxPct 查询、收敛线 70% 交接摘要、会话族展示。
14. **插件化 P2**：`/cr` 来源通用化（text / files，`::code-comment` repo 键虚拟命名空间）、「导入本会话发现项」（会话选择 + 事后构造 record）、可选内置托管 app command。
15. **插件化 P3**：档位技能集（quick / deep / security）、历史发现去重 MCP（桥接方式待拍板）。
16. **自动修复的后续收口（§8.7）**：Git 中心发起与批量 CR 的自动修复入口（功能一）；检查间隔与每日轮数上限改为可配置；会话级确认规则，为「修复不写远端」补上机制约束。

### 已知技术债（非本设计引入）

`architecture:check` 16 项（acp-agent-settings 深导入、若干未受管新文件）；`pnpm fmt:check` 全仓 CRLF 基线问题（Windows），不作为本地判据。

## 15. 验收场景

| ID | 场景 | 断言 |
| --- | --- | --- |
| S1-01 | 本地未暂存变更评审 | 生成只读会话，产出 ≥1 条带文件行号的发现 |
| S1-02 | 本地变更不发表评论 | 本地变更详情无「发布到 MR / 自动发表」入口，只有「直接修复 / 出方案」 |
| S1-03 | 本地变更是会话内路径 | 无「本地变更」模式页签；按仓库页无「本地未提交变更」卡片（v7.2 移除）；S1 从会话内 Git 中心发起 |
| DISP-01 | 发起时弹窗选择处理方式 | MR 行内可直接「发起 CR」；弹窗勾选「自己处理 / MR评论」，分别选工作流、技能、提示词、ACP、模型与思考程度并按对象保存回显；确认后才开始评审；本地 diff 不可选 MR评论；远程 MR 选「自己处理」按 §7.4 解析工作区（本地克隆命中直接用，脏树拒绝、切分支先确认；无克隆走克隆编排，不可用才禁用并如实说明）；详情无独立草稿页签；评审后可逐条调整 |
| MATCH-01 | 本地克隆身份匹配 | 本地仓库 origin 与注册表 identity 同键（含 hostname）即合并为一张仓库卡（无需等 MR 列表，按需加载模型下合并只看身份），MR 带本地工作区，「自己处理」可用；配置继承键优先 remote-repo（身份），本地路径级配置后备；命中工作区脏时拒绝修复并提示，分支 ≠ MR 源分支时提示先手动切换 |
| LAZY-01 | 仓库列表按需加载 | 打开按仓库视图不发起任何 gh/glab 调用：左侧 = 项目 roots + 注册表（落库数据）秒出，git 探测并行一轮亚秒补身份/脏标记；MR 列表选中仓库卡时才查该仓库，加载态在卡片与详情区明示；刷新/重新打开后已加载仓库的列表不闪空（内存续用） |
| IMPORT-01 | 只显添加 + 从项目导入（2026-12-04 裁决） | 按仓库左列只显示注册表条目（合并卡 / 纯远程卡），纯本地仓库不立卡；「从项目导入」选项目扫描关联目录（root + 一层子目录），同 repoRoot / 同身份多克隆去重合一行，已在列表标「已在列表」默认不勾、origin 解析失败标原因不可勾；勾选确认后批量入注册表并整页刷新；移除合并卡 = 整卡消失，本地克隆不受影响 |
| CLONE-01 | 按 MR 克隆修复 | 无本地克隆的远程 MR 点「自己处理」→ 确认后克隆到 `reviews/<host>-<owner>-<repo>-<n>`（blob:none + 检出 MR head），多 MR 并行互不影响；失败如实报错回退 MR评论；克隆登记台账，供转正与清理引用计数 |
| ISSUE-DLG-01 | 问题详情弹窗按路径分形态 | 修复状态徽章在标题右上角；CR问题路径分【问题 / 修复建议 / 修复方案】三区，待修复时建议可编辑保存；MR评论路径只展示【问题 + 可编辑评论】，无修复建议与修复方案 |
| CFG-01 | 仓库编辑 CR 配置 | 仓库卡可「编辑 CR」，配置工作流 / 技能 / 提示词 / ACP / 模型 / 思考程度并保存；重开编辑与发起弹窗按继承顺序回显（仓库 → 默认）；worktree 发起弹窗回显源仓库配置 |
| CFG-02 | 发起时临时修改不落盘 | 发起弹窗可改配置，仅本次评审生效（详情展示本次快照）；再次发起回到继承配置，仓库 / 项目配置不变 |
| PROJ-02 | （v7 废止）按项目视图 | 「按项目」模式、项目问题汇总、联合 CR、项目级 CrConfig 入口全部移除；项目 roots 仍是仓库候选来源（按仓库列表不空） |
| WT-01 | worktree tab 两层导航 | 左列项目秒出（落库数据）；点开项目才探测该项目各仓库的受管 worktree；未点开不跑任何 git 子进程；只列受管 worktree，非受管不出现 |
| WT-02 | worktree CR base 快照 | 发起弹窗显式显示 base（缺省合并目标）且可改；记录 target 存 `worktreePath + baseRef` 快照；主 checkout 后续切分支，旧记录详情 diff 仍按快照 base 展示 |
| WT-03 | worktree 合并闭环 | 详情带「合并回主分支」入口（mergeIntoBranch 编排）；CR 有未清零发现项时合并前提示（不阻断）；合并成功如实返回 |
| WT-04 | worktree 空态 | 无受管 worktree 时 tab 空态给引导（新建任务 / fork 选 worktree），无独立创建入口；旧 Host 不识别 worktree scope 时 tab 禁用并说明，不出现假发起 |
| ORIG-01 | 发起来源分账 | 会话内 Git 中心发起的记录 `origin=session` 且只出现在会话 tab；审查中心菜单发起的记录 `origin=review-center` 挂对象、不出现在会话 tab；两边集合不相交 |
| ORIG-02 | 无会话上下文 fallback | Git 中心在无会话宿主发起时记录按对象归属（`origin=review-center`），不猜会话 |
| ORIG-03 | 存量读兼容 | 无 origin 字段的存量记录读取按对象归属展示，不迁移、不报错 |
| LIFE-01 | worktree 删除清理 | 删除受管 worktree 联动删除其 scope 命中的全部评审记录；命中运行中记录时先提示确认 |
| LIFE-02 | 会话归档清理 | 宿主会话归档联动删除其 `originSessionId` 命中的记录；清理不可逆（恢复归档不找回记录） |
| LIFE-03 | 会话删除清理 | 宿主会话删除同 LIFE-02；评审/修复会话本体不受清理影响 |
| GROUP-01 | 仓库手动分组 | 自建分组（入口 = 列表头「新建分组」）、拖卡归组；分组折叠展示、搜索跨组命中；分组落 `repo-groups.json`，重启不丢 |
| GROUP-02 | 标星落盘 | 仓库标星从内存态迁入 `repo-groups.json`；刷新页面标星保留 |
| STRUCT-01 | 详情结构按能力裁剪 | 所有对象详情都有「代码变更 + CR问题」；有 MR 的对象额外有「Git 评论 / MR评论」，本地目录与 worktree 分支评审不显示这两个页签 |
| THINK-01 | 思考程度跟随模型 | 切换模型后思考程度选项按该模型的推理档位刷新（内置 Agent 读模型目录 `optionSpecs.reasoningLevel`，ACP 读探测）；原选中档位不被支持时回退默认思考；配置保存校验档位合法性；选中档位随会话创建下发（内置走 `modelSelection.options.reasoningLevel`，ACP 走 `agentBackendThoughtLevel`）；无档位时显示静态「默认思考」而非单选下拉 |
| SESS-01 | 会话策略透明 | 发起弹窗显示会话策略：同版本追问将续用原会话并显示上下文占用；重新评审 / 版本变化将新开会话；达收敛线时提示自动交接摘要 |
| SESS-02 | 上下文收敛 | 会话占用达收敛线（默认 70%）后不再续用；新会话携带交接摘要与结构化记录，旧会话归档可追溯 |
| SESS-03 | 修复总是新会话 | 修复 / 复查均为新会话，输入为结构化问题清单与发现项快照，不依赖旧评审对话 |
| PROMPT-01 | 自定义提示词 | 发起弹窗与仓库「编辑 CR」可填写自定义提示词，并入首条输入；详情页不再提供提示词编辑；只读约束不被提示词覆盖 |
| S2-01 | 项目仓库列 MR | 仓库集合按 repoRoot 去重、非仓库 root 跳过，列各仓库开放 MR |
| S2-02 | 仓库 ≠ 项目 | 项目下非 git 目录不显示为仓库；同仓库多 root 只一条 |
| S3-01 | MR 链接免 clone 评审 | 粘贴 MR 链接即可评审，全程不产生 clone 目录、不需要项目 |
| S3-02 | 自建域名识别 | `git.n.xiaomi.com/…/-/merge_requests/N` 正确识别为 GitLab MR |
| S3-03 | 私有仓库未登录 | 明确报错并指向 `gh/glab auth login --hostname`，不静默失败 |
| S4-01 | 添加远程仓库列 MR | 粘贴仓库 URL → 注册 → 免 clone 列出其开放 MR |
| S4-02 | 任意 MR 可评审 | 远程仓库任一 MR 可进入 S5 工作流 |
| NAV-01 | 工作台加载已有状态 | 点已有评审记录的 MR / 本地 / 项目复用其问题状态，不新建空记录；返回再重开状态保留 |
| NAV-02 | 无历史导航 + 添加仓库单入口 | 头部无「历史」按钮、无页面标题、无「评审链接」；按仓库左列「+」= 纯添加仓库弹层（解析预览 + [添加仓库]，无只读 / 克隆按钮）；S3 外部 MR 评审入口 = 会话内 Git 中心 |
| ADDREPO-01 | 纯添加仓库 | 粘贴仓库 / MR 地址 → 解析出 owner/repo 预览 → [添加仓库] 后仓库入左列（重复地址不重复加）；弹层内无任何评审发起动作 |
| PROJNAV-01 | worktree 项目优先 | 左列只放项目卡；点项目右列显示该项目 worktree 卡列表；点 worktree 卡进详情，返回回列表（与按仓库同构） |
| PROJNAV-02 | 会话项目优先 | 左列只放项目卡（按会话项目归组）；点项目右列显示该项目会话记录卡；点卡进记录详情，返回回列表 |
| PROJNAV-03 | 项目内容空态 | 未选项目时右列空态引导（「点项目查看…」）；项目下无内容时列表给引导文案 |
| BATCHCR-01 | 批量 CR 跨仓库多选 | 仓库详情右上角 [批量 CR] 打开弹窗；MR 选择区按仓库分组展示**所有仓库**，可跨仓库勾选；确认后每个 MR 独立建记录与会话，结果写回各自 MR |
| BATCHCR-02 | 批量选择器可用性 | 组头折叠（收起不清勾选）+ 实时计数 + 组内全选/全不选；搜索按仓库 / MR 过滤，命中组自动展开、无命中组隐藏；0 选中时确认禁用 |
| BATCHCR-03 | 批量配置统一 | 弹窗配置区 = 会话项目（必选）+ 工作流 / 技能 / ACP / 模型 + 思考程度（跟随模型档位）；统一应用到本次批量所有 MR |
| RUN-01 | 运行中禁发起 | MR / worktree / 记录的任一关联评审会话运行中时，对应「发起 CR」入口禁用（弹窗、行内、批量勾选三处一致）；判断跨记录归属（不取首条）；创建期间（确认后到记录登记完成）目标行显示「创建中…」且发起入口禁用，并立即提示「正在创建评审会话…」 |
| RUN-02 | 评审中跳转会话 | MR 行 / worktree 卡 / 记录卡运行中徽章是跳转按钮，点击切到评审会话（任务列表同一会话）；详情运行态提示行带「跳转会话」 |
| SESSJUMP-01 | 跳转原会话 | 会话 tab 记录卡与详情头部带「跳转原会话」，点击切到发起这次评审的宿主会话 |
| SESSPROJ-01 | 会话项目必选 | 发起 CR 弹窗与批量弹窗的「会话项目」必选（选项 = 本地项目 + 其他）；记录落 `sessionProject`；会话 tab 按其归组，缺省回退按仓库推导 |
| WT-TASK-01 | worktree 卡任务名 | worktree 卡主标题 = 占用它的任务名（`tasks[].title`，多任务取首个，悬停完整显示）；无任务时回退分支名 |
| WT-AIMERGE-01 | 合并冲突二选一 | `mergeWorktree` 冲突时弹窗只有 [放弃合并] 与 [让 AI 合并]；AI 合并可填提示词，确认走 `startAiMerge` 隔离现场编排；放弃则 worktree 原样保留 |
| S5-01 | 看Git 评论 | 详情面板展示 MR Git 评论（行级 + PR 级），与 AI 发现项分开 |
| S5-02 | 确认后发表 | 人点发布才发；未点时任何评论不出现在平台 |
| S5-03 | 自动发表 | 发起弹窗勾选「完成后自动发表」后，评审完成 Host 自动发布发现项，agent 会话本身无发布动作；未勾选时逐条确认发布 |
| S5-03b | 自动修复 | 发起弹窗选「自己处理」并勾选「完成后自动修复」后，评审完成 Host 自动执行直接修复，仍推进到待确认闸门，不自动确认已修复 |
| AUTOFIX-01 | 自动修复触发与筛选 | 勾选后评审会话完成，范围内待修复的发现项自动进入「修复中」；范围外与处置意向为发布的发现项不受影响；没有可修项时直接结束 |
| AUTOFIX-02 | 未勾选不变 | 未勾选时评审完成后不发起修复会话，行为与原先一致 |
| AUTOFIX-03 | 评审失败不修 | 评审会话失败时不派发，记录显示自动修复失败及原因 |
| AUTOFIX-04 | 工作区占用 | 该工作区有会话运行或已有待确认改动时不派发，显示等待原因；条件解除后自动派发 |
| AUTOFIX-05 | 单会话认领 | 多个窗口同时触发同一记录时只创建一个修复会话 |
| AUTOFIX-06 | 推进与恢复 | 修复会话完成后发现项进入「待确认」并带工作区改动；修复会话仍在运行时不推进；重启后处于「修复中」的记录继续推进；修复会话失败时发现项退回「待修复」 |
| AUTOFIX-07 | 手动入口互斥 | 自动修复运行中，手动「直接修复 / 出方案」被拒绝并提示 |
| PRFIX-01 | 开关关闭时不自动修复 | 开关关闭时不发起自动修复；没有本地克隆的 MR 开关不可用并说明原因 |
| PRFIX-02 | 开启后自动修复新评论 | 开启后新评论进入修复（打开 MR 详情时立即检查一次，之后每 5 分钟），同一轮的评论合并为一个修复会话；处理过的线程与平台已解决的线程不重复 |
| PRFIX-03 | 派发前检查 | 工作区不干净、不在 PR 源分支、有其他修复进行中或待确认时不派发，并在详情页显示原因 |
| PRFIX-04 | 每日轮数上限 | 每个 MR 每天最多自动修复 5 轮，达到上限后不再派发；同一天关闭再打开开关不清零 |
| PRFIX-05 | 按批确认闭环 | 确认后提交、推送、回复、resolve 各完成一次，线程在平台上显示已解决；修复没有改动时只回复并 resolve |
| PRFIX-06 | 失败可重试 | 推送被拒时不强推也不回复，保留待确认并提示；回复或 resolve 失败时保留记录，重试时跳过已完成的提交推送与回复 |
| PRFIX-07 | 整批退回 | 退回后批次内的线程回到待修复，修改要求进入下一轮修复；手动修复的条目不纳入自动修复 |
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
| PLUGIN-01 | 插件开关门控 | 停用 code-review 插件后侧栏「审查」、review 主视图、GitActionMenu 评审组即时消失，GitPane 不受影响；重新启用即时恢复 |
| PLUGIN-02 | 就地评审收敛 | `/cr` 产出遵守收敛底线（新增行锚定、P0–P2、≤10 条、同根因合并），与托管路径同口径 |

## 16. 风险与未决问题

### 风险

- **CLI 依赖**：没装 / 没登录 `gh` / `glab` 时远程评审与发布不可用；明确降级引导。
- **自建实例登录态**：`GH_HOST` / `GITLAB_HOST` 切换要求对应 hostname 已登录；多 host 并存时 provider 要按 identity 选对登录态。
- **自动发表的误报外发**：自动模式把 AI 发现直接发回 MR，误报会打扰同事。缓解：默认确认后发表、优先级阈值、审计可追溯、head 漂移拦截。
- **行级评论随 MR 演化失效**：force-push 后 outdated，发布前检测拦截。
- **自动修复会话越界写入**：自动派发的修复会话运行在自主模式，普通提交 / 推送 / 发评论不会被拦截，「只改本地」仅靠会话输入约束。缓解：修复停在待确认的人工闸门，发现项与修复会话可追溯；根治依赖会话级确认规则（§8.7 已知限制）。
- **远程 diff 体量**：大 MR 的 `gh pr diff` 本身有成本；超阈值拒绝不截断。
- **本机状态不同步**：评审历史 / 草稿 / 仓库注册表都是本机，多端不一致是有意取舍。

### 未决问题（需拍板）

1. **远程仓库与本地 clone 是否按 origin URL 归一**？v1 各自一条；归一可避免重复，但需处理「本地 clone 的 origin 与添加的 URL 不一致（fork / 镜像）」。
2. **自动发表是否允许发用户手写草稿**？v3 限定仅 AI 发现项；若要扩展需单独的授权与审计。
3. **是否内置 Token 托管**？目标用户若普遍没装 CLI，D1 方案 B 不成立，需提前做 REST 客户端并接受凭据安全面。
4. **聚合会话 diff 体量阈值数值**？机制已定（软提示 / 硬拒绝），数值需真实 diff 分布来定。
5. **评审工作流执行模型**？内置 prompt 替换 / 技能并入首条输入 / 声明式工作流三选一，决定设置页「评审工作流」项的落地形态。