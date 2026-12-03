# 声明式工作流（CLI 实现规格）

状态：draft（实现中）
产品规则与文件格式：根目录 [docs/declarative-workflows.md](../../../../../docs/declarative-workflows.md)

## 定位

声明式工作流是 saved-workflows 的第二种存储格式（`.workflow.yaml`），启动时编译为
支持并行分组的 dwf 脚本，走既有 `startSavedWorkflowRun` 执行链。**不新增执行引擎、不新增
V4 run 投影、不改任何 tool schema**（CreateWorkflow/SaveWorkflow/Agent 与 tools 段
字节不变），因此不走 00-tool-change-chain 的工具变更链路；本文件是该功能的唯一
CLI spec。

## 编译规则

输入：解析后的声明式定义 + 技能加载结果。输出：dwf 脚本文本。

```ts
phase("审查");
const step1 = agent("审查", { system: "<skill>…</skill>…", model: "provider/model$high" });
const result1 = await step1.ask(`<prompt1>`);
phase("修复");
const step2 = agent("修复", {});
const result2 = await step2.ask(`<prompt2>

上一步结果：
${result1}`);
return result2;
```

- 每步一个 `agent()` + 一次 `ask()`；`phase()` 用步骤显示名。连续
  `parallelWithPrevious: true` 的步骤组成并行组，使用 `Promise.allSettled` 同组派发，
  全部收口后任一失败即抛错；含 `execution: session` 的组保持串行。
- agent 名：`step.name`，缺省 `第N步`（N 从 1 起）。名字在定义内必须唯一
  （schema 校验），避免 dwf 重名失败。
- persona.system：仅当该步有 skills 时生成。每个技能一段
  `<skill name="…">\n<SKILL.md 正文>\n</skill>`，按选择顺序拼接，前置一行
  固定指引（遵循这些技能完成本步工作）。技能正文**逐字节**注入，不改写。
- persona.model：仅当原生子 Agent 步骤有 model 时生成，写为字符串字面量（满足编译期 9010）。
- persona.backend：`inherit` / `native` / `acp`；缺省按旧格式原生处理。
- persona.acp：仅当子 Agent 步骤有 acp 时生成
  `{ backendId, modelId?, thoughtLevel?, reasoningEffort? }`，不进入原生 modelBindings；
  runtime 由 ACP child executor 执行。
- persona.execution：`session` 时生成 `execution: "session"`，driver 借用父 runtime，
  不创建子会话；该步技能注入 prompt 而非 system。无覆盖时 persona 为 `{}`。
- prompt 写为模板字面量：转义 `\`、`` ` ``、`${`。后续组接收上一组全部结果，
  单步组沿用"上一步结果"分隔文本；默认会话步骤的技能正文作为 prompt 前置块。
- 末尾返回最后一组结果；多步并行组返回按步骤名索引的对象。
- 编译是纯函数（定义 + 技能正文 → 脚本），确定性输出：同输入逐字节相同，
  保证 resume 的脚本哈希比对语义不变。技能正文变化会产生不同脚本，resume
  按既有"脚本已变"语义处理。

## 链路改动

### contracts（`packages/contracts/src/tools/saved-workflow.ts`）

- `SAVED_WORKFLOW_DECLARATIVE_FILE_EXTENSION = ".workflow.yaml"`。
- `DeclarativeWorkflowSchema`（strict）：`description` min1、`whenToUse?`、
  `steps` min1；step（strict）：`name?` min1、`prompt` min1、
  `skills?`（string min1 数组）、`model?` min1、`execution?`（subagent/session）、
  `backend?`（inherit/native/acp）、`acp?`（backendId min1、modelId?、thoughtLevel?、
  reasoningEffort?）、
  `parallelWithPrevious?` boolean。导出类型。
- `SavedWorkflowEntrySchema` 增加 `kind: "script" | "declarative"`。
- 步骤名唯一性在 schema refine 校验；第一步不得 parallelWithPrevious；session 步骤不得
  带 model/acp；inherit 不得带 model/acp；acp 后端必须带 acp；model 与 acp 互斥。

### core 存储（`core/src/tool/handlers/saved-workflows/`）

- 新文件 `declarative.ts`：YAML parse/serialize（复用 `yaml` 依赖，键序固定）
  与 `compileDeclarativeWorkflow(definition, skillBodies)` 纯函数。
- `store.ts`：
  - `listSavedWorkflows` 识别两种扩展名，entry 带 `kind`；同作用域同名按文件名
    排序 first-wins（既有逻辑自然覆盖）。
  - `resolveSavedWorkflow` 返回联合：script kind 带 `script`；declarative kind
    带 `definition`（`source`/`bodyLineOffset` 语义仅 script kind 保留）。
  - 新增 `saveDeclarativeWorkflow`（mkdir + 序列化写入，返回 path/scope/overwritten）。
  - `savedWorkflowExists` / `findSavedWorkflowShadowing` / `moveSavedWorkflow`
    同时检查两种扩展名（移动逐字节搬，两种格式通用）。

### 启动（`core/src/runtime/methods/dynamic-workflow-run-start.ts`）

`resolveSavedWorkflow` 之后分支：declarative kind 时经会话 skillPort 逐个
`loadSkill`（失败 → 启动拒绝，错误列出可用技能名），调用编译函数得到脚本，
随后走既有 `analyzeScript` → `bindScriptModels` → 工作副本 → `port.submit`。
模型解析失败沿用 9011 拒绝路径。技能加载发生在提交前，不产生 run。

### 协议（workspace 级方法，非 tool）

- `workflows/list`：entry 带 `kind`（shared schema 同步）。
- `workflows/get`：result 增加 `kind`；declarative 时返回 `definition`，
  不返回 `script`。
- 新增 `workflows/put`：params `{name, scope?, definition, overwrite?}` +
  workspace target（global 可省 workspace，沿用既有 union）；result
  `{path, scope, overwritten}`。同名已存在且未传 overwrite → 拒绝并报告
  遮蔽事实。只写 declarative 格式；不允许覆盖异格式同名文件（报 target_exists）。
- `workflows/updateMeta`：declarative kind 时读 YAML、仅替换
  description/whenToUse、保留 steps 重写。
- `workflows/delete|move|save|forRun` 不变（save/forRun 仅产出脚本档）。
- `workflows/runs`：run 行新增可选 `progress`：
  `{ totalSteps, settledSteps, runningSteps, failedSteps, currentPhase? }`。仅 pending/running
  行聚合，字段由 journal 的 `run-launched.phaseNames`、节点状态计数与最后一条 `phase-entered`
  生成；老 journal 无该能力时字段缺席，UI 退化为状态词。

改动文件：`packages/shared/src/zcode-protocol/index.ts`（方法名 + schema）→
`bootstrap/src/zcode-protocol/saved-workflows.ts`（新 op）+ `server.ts`（case）→
services `zcodeAgentWorkflowParams.ts` / `zcodeAgentService.ts` / `zcodeAgent.ts`。

## 错误形态

| 场景                      | 行为                                               |
| ------------------------- | -------------------------------------------------- |
| YAML 语法错 / schema 不过 | list 进 invalid；resolve/put 返回结构化 parse 错误 |
| 技能名不存在              | 启动拒绝，列出可用技能名                           |
| 技能文件读取失败          | 启动拒绝，带路径与原因                             |
| 模型名解析失败            | 既有 9011 诊断                                     |
| 步骤重名 / steps 为空     | schema 校验错误（put 与启动同文案）                |
| put 同名未 overwrite      | 拒绝，报告 overwritten=false 与遮蔽事实            |

## 测试

CLI 回归（`pnpm --dir apps/zcode-cli` 对应包入口）：

- declarative parse/serialize 往返逐字节一致；坏 YAML / 未知字段 / 重名 / 空 steps 拒绝。
- 编译快照：双步（技能+模型 / 全缺省）输出符合上文形态；prompt 含
  `` ` ``、`${`、`\` 的转义；技能正文逐字节；并行组、默认会话、ACP persona 与旧格式兼容。
- store：双格式 list / 同名遮蔽 / exists / shadowing / move。
- 启动：declarative 编译注入 skillPort 正文；未知技能拒绝且零 submit；
  原生模型 9011 拒绝路径不变；ACP 模型不经原生模型目录。
- driver：默认会话 actor 借用父 runtime 且 dispose 不关闭父 runtime；ACP actor 经
  AcpChildExecutor 执行并复用持久化 ACP session；含 session 的并行组串行。
- 进度：journal `getRunProgressSummary` 返回阶段总数、节点结算/运行/失败计数与当前阶段；
  `workflows/runs` 只为活动 run 附带摘要，终态与不支持该读面的 journal 不带字段。

GUI 验收场景见根 spec。验证矩阵：根 `pnpm typecheck` / `pnpm lint` +
CLI typecheck / lint / 受影响包测试。
