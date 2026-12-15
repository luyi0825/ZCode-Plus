# Git 提交消息生成配置（agent 提交代码配置）

更新日期：2026-11-29

## 1. 背景与产品规则

Git 提交对话框的「AI 生成提交消息」（`GitActionMenu` → `gitService.generateCommitMessage` →
`GitCommitMessageGenerator`）当前三项硬编码：模型固定取当前会话模型、提示词为内置英文模板、
输出强制 Conventional Commit 短格式（subject ≤72 字符，整体 ≤1000 字符）。用户需要按需调整：

1. **生成消息的智能体**（界面原名「生成后端」，2026-12-15 随产品名词统一改名；本文其余处的「后端」指同一个概念）：可选 ZCode 原生模型（含思考程度）或 ACP agent（后端 + 模型 + 思考程度，
   docs/acp-agent-backend.md §24 同款双分支）；native 选「跟随当前模型」= 现状行为。
2. **提示词**：附加提示词（追加在内置模板之后，不替换）。内置格式约束（Conventional
   Commit 第一行等）始终保留，输出校验不因自定义提示词放宽。
3. **详略档位**：`concise`（精简 = 仅 subject ≤72 字符，无 body）/ `standard`（标准 =
   subject + 简短 body，现状）/ `detailed`（详细 = subject + 分点 body，整体 ≤4000 字符）。

- 整组配置缺席 = 完全现状，老用户零感知。
- 配置唯一所有者是 Host（`~/.zcode/v2/acp-agents.json`），设置页读写；生成请求形状不变，
  配置解析归服务层（`GitActionMenu` 提交对话框不改）。
- ACP 后端可用性：设置时 Host 校验注册表命中且未停用（§21，fail-fast 可读拒绝）；
  生成时 modelId/thoughtLevel 按 §15.4/§18 口径校验，不可用 → 可读错误，不静默回落。
- 一次性 ACP 生成本身不驱动文件修改：不 advertise fs/terminal 能力，权限请求一律 cancelled。

## 2. 数据模型与持久化

- schema 定义于 `packages/shared/src/acp-agent-catalog.ts`：`acpCommitMessageConfigSchema`，
  `acpAgentsFileSchema` 增可选 `commitMessageConfig` 字段（version 仍为 1，additive）。
- `selection` 复用 `acpDefaultAgentSelectionSchema` 结构：
  - `kind: "native"`：可选 `modelSelection`；缺席 = 跟随当前会话模型（现状）。
  - `kind: "acp"`：`agentBackendId` + 可选 `modelId` / `thoughtLevel`。
- `promptSuffix`：可选字符串，服务端 trim，≤4000 字符；空串等价缺席。
- `detailLevel`：`concise | standard | detailed`；缺席 = `standard`。
- 读写归 Host `acpAgentRegistry`（与 `defaultAgent` 同一文件同一把文件锁）。

## 3. 一次性 ACP 生成操作 `acp/generateText`（CLI 协议，workspace 级，不建 ZCode 会话）

仿 §15.2 `acp/probeModels`（apps/zcode-cli/packages/bootstrap/src/app/acp/probe.ts 同构）：

- params：`{command, args?, env?, cwd, modelId?, thoughtLevel?, prompt, querySource}`——
  command/args/env 由 Host 从受控注册表解析注入，renderer 不传可执行路径。
- CLI 流程：`createAcpClient` → `initialize` → `newSession(cwd, [])` →
  - thoughtLevel：effort flag 型 agent（§19）在 spawn args 注入；configOptions 型（§18）
    经 `setSessionConfigOption` 应用。
  - modelId 在场且 ≠ currentModelId → `setSessionModel`；不在 `availableModels` → 可读错误
    （用户显式选择，不静默回落）。
  - → `prompt({sessionId, prompt})` → 收集 turn 内 `agent_message` 文本至 prompt resolve
    （stopReason 非 `end_turn`/`cancelled` 按错误）→ `connection.close()`。
- 超时 180s（详略档位 detailed 的 body 生成明显慢于探测）；spawn/initialize 失败 → 可读错误。
- result：`{text: string}`。

## 4. 服务面

`IZCodeAgentService` 可选方法（§14.3 通用 RPC 代理自动暴露；旧 Host 缺方法按无配置/不支持处理）：

- `getCommitMessageConfig?(): Promise<AcpCommitMessageConfig | null>`
- `setCommitMessageConfig?(params: { config: AcpCommitMessageConfig | null }): Promise<void>`
- `generateAcpAgentText?(params: { workspacePath, workspaceIdentity?, agentBackendId,
  modelId?, thoughtLevel?, prompt, querySource }): Promise<{ text: string }>`
  （需要 `agentBackendAcp` 能力门禁 §13.2；失败原样可读回传）

`node.ts` 组装：`GitCommitMessageGenerator` 增 `configProvider` 与 `acpTextGenerator` 两个端口，
生成时解析配置分流：

- `selection.kind === "acp"` → `generateAcpAgentText`（能力缺失 → 可读错误，提示升级 Host）。
- `selection.kind === "native"` 且 `modelSelection` 在场 → 原生 `generateText` 用该 selection
  （含 `options.reasoningLevel`）。
- 其余 → 现状（读取当前会话模型）。

提示词组装：内置模板（含按档位插人的详略规则段）→ `promptSuffix`。输出校验：

- 第一行仍强制 `CONVENTIONAL_COMMIT_RE`（`docs/git/commit-message-language.md` 语言规则不变）。
- 整体上限按档位：`concise`/`standard` 1000 字符（现状），`detailed` 4000 字符。
- `concise` 额外要求：仅一行，无 body。

## 5. UI（设置页「智能体」分区新增「提交消息生成」栏）

- 页面布局：agent 注册列表（内置/自定义）在前，「默认智能体」（§24）移至注册列表下方，
  「提交消息生成」栏放默认智能体下方（先选 agent，再定默认与提交配置）。
- 后端选择复用 §24 组件形态：原生（= 跟随当前会话模型，现状）或 ACP 后端 + 模型 + 思考
  三连选（`V4ComposerBackendSwitch`/`V4ComposerAcpModelSelect`/`V4ComposerAcpThoughtSelect`）。
  v1 不提供 native 具体模型选择（服务层 `selection.modelSelection` 已支持，UI 后续按需补）。
- 附加提示词：多行文本框，≤4000 字符（计数显示），本地草稿 + 失焦整组提交（避免逐键写盘）。
- 详略档位：精简/标准/详细 三选。
- 保存策略同 §24：整组提交、失败回滚由父级持久化回调负责；配置读取/保存遇 `Method not found`
  （旧 Host / 远端旧 Host，RPC 代理对任意方法名都返回调用桩，presence 检测无效，按
  `isProxyMethodNotFoundError` 固定消息探测）时按不支持处理：不渲染该栏、不弹错误 toast，
  不阻断设置页；其他读取失败按无配置渲染。
- i18n 五语言（zh-CN/en-US/ja-JP/ko-KR/ru-RU）完整。

## 6. 状态所有者与事件顺序

```
配置写入：设置页 UI ──setCommitMessageConfig──▶ Host acpAgentRegistry ──▶ acp-agents.json
                                                  （唯一所有者，文件锁串行）

消息生成：GitActionMenu ──generateCommitMessage──▶ gitService
            ──▶ GitCommitMessageGenerator.readConfig
            ├─ acp 分支 ──▶ IZCodeAgentService.generateAcpAgentText
            │                 ──▶ CLI acp/generateText ──▶ ACP agent（一次性会话）
            ├─ native 指定模型 ──▶ generateWorkspaceText（该 selection）
            └─ 缺省 ──▶ generateWorkspaceText（当前会话模型，现状）
```

- 配置只有一条写路径（registry）；生成请求形状不变，renderer 不感知配置内容。
- 配置在生成发起后变更：本次生成按发起时读取的配置执行，下次生效（读-用一致，不追加取消语义）。

## 7. 验收

1. 未配置时行为与现状完全一致（当前会话模型、无附加提示词、standard 档）。
2. native 选具体模型（含思考程度）→ 生成请求 selection 使用该模型；选「跟随当前模型」→ 现状。
3. 选 ACP 后端 + 模型 + 思考 → 走一次性 ACP 生成，产出文本通过 Conventional Commit 校验；
   后端已停用/已删除/模型不可用 → 提交对话框 toast 可读错误，不静默回落。
4. 附加提示词出现在最终 prompt 末尾；输出校验不因自定义提示词放宽。
5. concise 产出仅一行 subject；standard 同现状；detailed 含分点 body 且 ≤4000 字符。
6. 旧 Host（缺新方法）不报错也不渲染配置栏，生成按现状运行；远端 workspace 行为一致。
7. 设置页五语言文案完整；配置保存失败有可读错误且界面回滚。
