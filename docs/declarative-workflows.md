# 声明式工作流（Declarative Workflows）

状态：实现中（GUI 运行与进行中进度收口）
关联：[dynamic-workflow.md](dynamic-workflow.md)、[dynamic-workflow/authoring.md](dynamic-workflow/authoring.md)、CLI 侧 [workflow-declarative.md](../apps/zcode-cli/docs/design/v2/workflow-declarative.md)

## 产品规则

用户可以在桌面 GUI 里可视化定义"声明式工作流"：一个支持并行分组的步骤列表，每步是一段
prompt，并可独立选择执行方式、技能与模型。每个步骤默认使用子 Agent；选择"默认会话"时
沿用运行所在会话，不额外创建子会话。

声明式工作流与现有脚本工作流（`.dwf.ts`）并列保存在同一目录：

- 项目档：`<workspace>/.zcode/workflows/<name>.workflow.yaml`
- 全局档：`~/.zcode/workflows/<name>.workflow.yaml`

名字规则、项目遮蔽全局、全局→项目移动，全部沿用 saved-workflows 既有规则。
同一作用域内同名同时存在 `.dwf.ts` 与 `.workflow.yaml` 时，按文件名排序 first-wins
（`.dwf.ts` 在前），被遮蔽的一份不出现在缺省列表里。

### 执行语义

- 每个步骤独立选择 `execution`：`subagent`（缺省）或 `session`。
  - `subagent`：独立 dwf 子会话；可并行，上下文隔离。
  - `session`：在 run 的默认会话中执行；不创建子会话，不改变会话 ACP 后端或模型。
- 子 Agent 步骤先选智能体后端，再选模型：`backend` 为 `inherit`（跟主 Agent 一致）、
  `native`（ZCode 原生）或 `acp`。`inherit` 不覆盖后端与模型；`native` 可选原生 `model`；
  `acp` 必须带 `acp: { backendId, modelId?, thoughtLevel?, reasoningEffort? }`。ACP 模型与
  思考程度由对应 agent 自己探测，不走原生 provider 模型解析；原生模型选中后可继续选择
  reasoning level。
- 默认会话步骤不接受 ACP/模型覆盖；技能正文作为 prompt 前置块注入，不替换会话 system prompt。
- `parallelWithPrevious: true` 表示与上一步属于同一并行组；组内同时派发，组间严格串行。
  含默认会话步骤的组自动退化为串行，保证同一会话只有一个活动 turn。
- 后续组收到上一组全部步骤的结构化结果；单步组仍表现为"上一步结果"。
- 并行组等待同组全部步骤结束后再判定：任一失败则整组失败，不进入下一组；不提前取消同组。
- run 结果：最后一组只有一步时返回该步文本，多步时返回按步骤名索引的对象。
- 启动时把声明式定义**编译成 dwf 脚本**，复用 dynamic-workflow 引擎的执行、日志、
  时间线、权限、恢复与 GUI run 展示，不新增第二条执行链路。
- 技能语义是**预加载**：编译时读取所选技能的 SKILL.md 正文，注入该步子代理的
  system prompt（`<skill>` 块）。这保证该步按技能行事，而不是仅"可用"。
  不引入 per-step 工具过滤（dwf 子代理本就没有 per-subagent tool profile）。
- 模型语义沿用 persona.model：字面量模型名（`modelId` / `providerId/modelId` /
  可带 `$reasoningLevel`），启动时经既有模型目录解析；解析不了则启动被拒绝，
  不进入执行。
- `timeoutMinutes` 可选（1–1440 整数）：本步骤的时间预算（分钟）。编译时以固定措辞追加到
  该步 prompt 尾部，约束「等待外部过程（评审会话、长命令等）的上限 = 预算；到点如实报告
  当前状态与未完成原因后交卷；不得提前交卷」。运行时强制截断暂未实现，预算由该步的
  模型遵守；缺省不注入任何预算文本。

### 失败语义

启动前（编译期）失败即拒绝启动并给出可操作错误，不创建执行：

- 技能名不存在 / 读取失败：列出可用技能名。
- 模型名无法解析：沿用脚本工作流的 9011 诊断文案。
- 步骤名为空串、重复，或 steps 为空：schema 校验错误。

执行中某步失败即整个 run 失败，沿用 dwf 既有失败与通知语义。

## 文件格式

```yaml
description: 代码审查流水线
whenToUse: 提交前的自动审查与修复 # 可选
steps:
  - name: 审查 # 可选；缺省显示为"第 N 步"
    prompt: |
      审查当前 git 改动，输出问题清单。
    execution: subagent # 可选，缺省 subagent
    backend: acp # inherit / native / acp；GUI 新步骤默认 inherit
    parallelWithPrevious: false # 可选，与上一步并行时设 true
    timeoutMinutes: 130 # 可选，本步时间预算（分钟，1–1440）
    skills: [open-code-review, my-senior-engineering] # 可选，多选
    acp: # 与 model 二选一；不填则使用原生模型
      backendId: codex
      modelId: gpt-5.2-codex
    # model: anthropic/claude-sonnet-4-5$high # 原生模型；与 acp 二选一
  - name: 修复
    prompt: 根据上一步的问题清单逐项修复。
```

- 顶层与步骤均 strict：未知字段拒绝。
- `description` 必填非空；`steps` 至少 1 项；`prompt` 必填非空。
- `skills` 为技能名字符串数组（去重）；`model` 为非空字符串。
- `execution` 可选，缺省 `subagent`；`backend` 可选，缺省按旧格式解释为原生。
  `acp` 为 `{ backendId, modelId? }`，仅 `backend: acp` 可用。
- `parallelWithPrevious` 可选，缺省 `false`；第一步不允许设为 `true`。
- `model` 与 `acp` 互斥；`session` 步骤不允许 `model`/`acp`。
- `timeoutMinutes` 可选，1–1440 整数；编译时注入该步 prompt（预算契约），不产生运行时强制截断。
- v1 不支持 args 与任意依赖 DAG；并行仅支持连续步骤分组。
- 序列化键序固定（description → whenToUse → steps；name → execution → backend →
  parallelWithPrevious → timeoutMinutes → prompt → skills → model/acp），保存两次得到
  逐字节相同的文件。

## GUI

### 独立菜单「工作流plus」（与原中枢隔离）

声明式工作流拥有**独立菜单「工作流plus」**，落在工作区自动化视图的顶级页签
（`AutomationsPageTitleSwitch`，与「自动化 / 工作流」并列，id `workflowPlus`）。
原「工作流」中枢（脚本档 `.dwf.ts`）**完全不受影响**：其 UI 文件保持 HEAD 原样，
新建仍走「通过对话创建」，卡片仍走只读详情，没有声明式编辑器入口。

隔离边界（单一 owner + 按 kind 投影）：

- 列表缓存的唯一 owner 仍是 `savedWorkflowStore`（一次 `workflows/list` 拉全量）。
- 原中枢读 `selectSavedWorkflowState`：只投影**脚本档**（`kind !== "declarative"`，
  坏文件按 `.workflow.yaml` 扩展名排除）。这与 HEAD 行为逐字一致——HEAD 后端只枚举
  `.dwf.ts`，声明式格式当时不存在。
- 「工作流plus」读 `selectDeclarativeWorkflowState`：只投影**声明式档**
  （`kind === "declarative"`）。两条投影同源同缓存，不另建第二条加载路径。
- 页签记忆 `automationsPageTabMemory` 接纳 `workflowPlus`；灰度未命中时仍退回平铺
  「自动化」标题（原逻辑不变），plus 页签随工作流页签一同出现。

「工作流plus」页签内容：

- "新建工作流"入口 → 声明式编辑器（`SavedWorkflowEditor`）。
- 列表按「全局 + 各已打开项目」分组，只列声明式档；每张卡片提供预览 / 编辑 / 运行 / 删除。
- 卡片**默认只显示名称与描述**，不内联步骤预览；步骤摘要存在时额外提供「预览」按钮，点击在
  弹窗中展示**纵向步骤流程**（与编辑器同构）：块自上而下排列、数字轨道连接；并行组渲染为
  虚线框（组号在框左侧）并标注「并行组」，组内成员上下堆叠并以 `∥` 分隔——只有组内是上下
  关系，其余均为先后关系；每步带模型徽章（子 Agent 步骤含思考级别，默认会话步骤显示
  「跟随主 Agent」）。流程数据取自 `workflows/list` 响应新增的轻量步骤摘要，UI 不重读文件；
  摘要缺席（老 CLI）时不渲染预览入口，卡片退化为名称 + 描述。
- 运行态：卡片读取 `workflows/runs` 的可选 `progress` 摘要，显示活动 run 的当前阶段、
  `settledSteps/totalSteps`、运行中与失败步数；运行中是一个步骤集合，**并行组内多个成员
  同时运行只体现为运行中步数**，没有单一「当前步骤」。运行态不写进预览弹窗的缩略链；
  摘要由 dwf journal 聚合，UI 不重建第二份执行事实。
- 卡片「编辑」→ 编辑器；声明式档没有只读详情页（步骤直接在编辑器里看与改）。
- 编辑器采用**垂直流程编排**：全步骤纵向一屏，每步默认折叠为单行摘要（名称 +
  「子 Agent / 默认会话」徽章 + 子 Agent 步骤的后端·模型·思考级别徽章 + 技能数 +
  prompt 首行），点击展开为完整表单；基本信息压缩为编辑器顶部单行。
- 轨道编号按**块**计：连续 `parallelWithPrevious` 段聚合为一个并行组块，组内成员
  共享同一编号、上下并列，组间以连线表达先后——组内无顺序，只有组间有。
- 并行组渲染为虚线包围框（「并行组 · 同时执行 · 全部完成才继续」），成员间以
  `∥` 分隔；「与上一步同时执行」开关即所见即所得地加入/退出包围框。
- 每步先选「子 Agent / 默认会话」：选默认会话后智能体/模型/思考级别三字段**不再渲染**
  （非禁用置灰），只显示一行语义说明，折叠徽章为「默认会话 · 跟随主 Agent」；子 Agent
  步骤再选智能体（跟主 Agent 一致 / ZCode 原生 / ACP 后端）与对应模型，模型之后继续
  选择思考级别，思考级别同时出现在折叠摘要徽章中。技能位于指令下方的独立区块。
- 侧栏 **YAML 实时预览**（只读）：随表单同步展示将落盘的定义，键序与保存序列化同一条
  规则（shared 层单点实现），不与 agent 侧各写一份。prompt 编辑区提示「后续组自动收到
  上一并行组全部输出」；指令内引用占位符暂不提供，属后续扩展。
- 保存：新建或覆盖；覆盖前展示同名警告（含跨格式遮蔽事实）。
- 运行：复用既有启动器 `useSavedWorkflowLauncher`；声明式无 args，项目档跳过实参窗直接启动，
  全局档先通过既有启动窗选择「运行于」项目。启动成功后留在工作流 Plus，不自动跳转会话。
- 刷新：存在 pending/running run 时每秒刷新一次；全部终态或离开页面立即停止。点击进度区
  在 `parentSessionId` 与 `toolCallId` 均在场时打开既有 run 详情，否则只展示摘要。
- 删除：复用既有 `deleteSavedWorkflow` 命令与确认窗。

遵守 DESIGN.md：深浅主题、国际化、桌面与手机 Web 布局。

## 验收场景

1. 编辑器创建两步工作流：步骤 1 选 2 个技能 + 指定模型，步骤 2 全缺省。保存后
   项目根出现 `<name>.workflow.yaml`，内容与编辑器一致。
2. 启动该工作流：run 时间线出现两个阶段顺序执行；步骤 1 子代理 system 含两个
   `<skill>` 块且跑在指定模型上；步骤 2 继承会话模型，其输入含步骤 1 结果；
   run 结果为步骤 2 输出。
3. 指定不存在的技能或模型：启动被拒绝，错误列出可用技能 / 模型 id，无 run 产生。
4. 编辑已有声明式工作流（增删步骤、排序、改技能/模型）后保存，文件更新；
   再次启动按新定义执行。
5. 同名 `.dwf.ts` 与 `.workflow.yaml` 并存时列表与启动按 first-wins 解析。
6. 全局档创建、遮蔽提示、移回项目档。
7. 原「工作流」中枢隔离：创建声明式工作流后，原中枢列表不出现该声明式档，
   新建入口仍是「通过对话创建」，脚本卡片仍走只读详情；「工作流plus」页签只列
   声明式档，两页签互不串数据。
8. 手机 Web 上编辑器与启动可用（布局与交互降级符合 DESIGN.md）。
9. 全局声明式工作流运行时先选项目；项目档直接运行。两者启动后均留在 Plus，卡片出现实时进度。
10. 两步顺序运行中，卡片显示 `1/2`、当前阶段与运行中步数；第二步完成后显示 `2/2`，
    终态后停止刷新且不再显示活动进度。
11. 某步失败时显示失败步数与终态；刷新失败不清空已有进度，下一轮继续重试，离开页面停止轮询。
12. 同一步骤可在子 Agent 与默认会话间切换；默认会话步骤不创建子会话、不改变会话模型，
    技能正文出现在该步 prompt 中。
13. 子 Agent 步骤选择 ACP 后只展示该 ACP 的模型；切换到原生后恢复原生模型清单，
    已选 ACP 模型不会落成原生 `model`。
14. 连续步骤设为并行后同组派发、组间串行；含默认会话步骤的组串行；并行组失败等待同组收口。
15. 旧的无 `execution`/`parallelWithPrevious` 工作流仍按子 Agent 严格顺序执行。
16. 步骤 2 不勾并行、步骤 3 勾选「与上一步同时执行」：编辑器轨道编号为 审查=1、
    并行组（步骤 2、3 共享）=2、后续步骤=3，落盘 YAML 仅步骤 3 含 `parallelWithPrevious: true`；
    取消勾选后包围框消失、编号恢复按步计。
17. 执行方式切到「默认会话」：智能体/模型/思考级别三字段消失并显示语义说明行，
    保存后该步仅含 `execution: session`（无 backend/model/acp）；折叠徽章为
    「默认会话 · 跟随主 Agent」。
18. YAML 预览随表单同步（改并行/模型/技能立即更新），且与保存后的文件逐字节一致。
19. 卡片默认不内联步骤预览，点击「预览」在弹窗中展示与定义一致的纵向步骤流程（块自上而下、
    并行组框内上下堆叠并以 `∥` 分隔）；运行中卡片进度摘要显示运行中并行的成员数，无单一
    「当前步骤」；`workflows/list` 未返回步骤摘要的旧后端响应下不显示预览入口，卡片退化为
    仅名称+描述，不报错。
