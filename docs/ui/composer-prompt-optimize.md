# Composer 提示词优化

# 目标

聊天输入框支持在发送前把当前草稿交给一个可配置模型做一次「提示词优化」：模型把口语化、信息零散的草稿改写成结构清晰、可直接执行的提示词，结果直接替换输入框正文，用户确认后可继续编辑或撤销。优化不发送消息、不改变会话历史、不改变草稿的模型与权限配置。

模型默认可覆盖；未配置时回退输入框当前选中的模型，保证开箱即用。

# 产品语义

- 入口位于输入框底部工具栏、发送按钮左侧的 Sparkles 图标按钮（`TID_PROMPT_OPTIMIZE`）。桌面、Web、手机和远程 workspace 共用同一组件；按钮只在 true composer 内渲染，只读/分享等无提交能力的展示位不提供入口。
- 可用条件：
  - 草稿正文 `trim()` 后为空：按钮保持可点击，点击不进入 loading、不发起优化请求，只 toast 提示「请先输入提示词」；tooltip 同样说明该原因。
  - 当前不是运行中/停止态（走现有 `disabled` / `runtimeBlocked` 门禁）；不满足时按钮禁用。
  - 草稿不含结构化上下文：无附件、无 @mention 节点、无代码评论、无网页元素引用、无 PPTX/元素引用、无会话选择引用、无插件 UI 上下文；不满足时按钮禁用并通过 tooltip 说明原因。
- 正文非空且其余条件满足时，点击后按钮进入 loading；期间再次点击取消本次请求（AbortSignal），正文保持原文，toast 提示已取消。
- 成功：优化结果直接替换正文（`inputApiRef.setText` + `updateText` + 走同一草稿持久化路径），编辑器保持可编辑、光标留在正文末尾；不自动发送、不写 prompt history、不产生会话消息或模型轨迹的对话轮次。
- 撤销：成功后记录本次 `{ before, after }`。仅在当前正文仍等于 `after` 时允许撤销，撤销把正文恢复为 `before`；用户已编辑过正文则不再提供撤销，避免覆盖用户输入。撤销入口为结果 toast 的撤销动作，并保持一次优化只对应一次撤销。
- 失败（模型不可用、请求失败、超时、空输出）：toast 展示错误，正文保持原文，按钮恢复可用。
- 优化结果只做保守清洗：`trim()`，去掉整段被代码围栏包裹的外层（```lang ... ```）；不去除、不重排正文中的 markdown、mention 或命令文本（可用条件已保证草稿不含结构化节点）。
- 优化输出语言与原文一致，不翻译。
- 请求期间用户继续输入不取消优化；成功后若正文自请求开始已被修改（revision 变化），放弃回写并提示，禁止覆盖用户新输入。
- 移动 Web 端不因优化成功强制聚焦输入框（避免触控设备拉起键盘）；桌面端保持原有聚焦规则。

# 模型配置

- 配置项：`AppSettings.promptOptimizationModelSelection?: ModelSelection`，持久化在目标 Host 的 `setting.json`。
- 设置入口：设置 → 智能体（现有 ACP 设置 section）内新增「提示词优化」区块，使用 `ModelConfigSelect`；提供「跟随当前对话模型」清除动作，清除后写空值/删除字段。区块不依赖 ACP crud 能力，`settings.acp.unsupported` 时仍然可用；模型候选来自当前 workspace 所属 Host 的 `ModelSelectionView`。
- 解析顺序：
  1. 配置的 `promptOptimizationModelSelection` 在当前 Registry 视图中可执行 → 使用它；
  2. 否则回退输入框当前模型（草稿 `draftConfig.modelSelection`，已有会话取会话配置）；
  3. 都不可用 → 不发起请求，toast 提示模型不可用。
- 配置读取使用当前 workspace 所属 Host 的设置服务，保证远程 workspace 下「配置来源」与 `generateWorkspaceText` 的执行 Host 一致；无 workspace 时回退本机 Host。

# 状态所有者

- 正文与草稿：所有者不变，仍为 `ConversationComposer`（Lexical 编辑器 + `updateText` + `composerDraftStore`）。优化只通过编辑器 handle 读取/替换，不新增草稿字段、不新增持久化键。
- 优化请求的本地状态：`PromptOptimizeButton` 组件内 `idle | loading`、AbortController、最近一次 `{ before, after }` 与优化开始时的草稿 revision。不进入全局 store，不跨 composer scope 保留；scope 切换时取消未完成请求并清空撤销记录。
- 模型配置：`AppSettings` 唯一所有者；UI 只读写该字段，不缓存第二份选择。
- 请求执行：`zcodeAgentService.generateWorkspaceText({ querySource: "prompt_optimization" })`，由目标 Host 的 CLI 创建模型并调用；UI 不直接持有 provider client。

# 事件顺序

```text
点击优化
  UI: 校验正文是否非空；空正文 -> toast「请先输入提示词」，结束（不进入 loading、不发请求）
  -> 校验纯文本（无附件/@mention/代码评论/元素引用/会话选择/插件上下文）+ 非运行中
  -> 解析 selection：AppSettings.promptOptimizationModelSelection（有效） ?? 输入框当前模型
  -> 无可用 selection：toast 错误，结束
  -> 记录 before=正文、revision=r0，进入 loading
  -> agentService.generateWorkspaceText({
       workspacePath, workspaceIdentity, selection,
       prompt: buildPromptOptimizationPrompt(before),
       querySource: "prompt_optimization",
       maxOutputTokens, signal, requestTimeoutMs,
     })
  -> CLI workspace/generateText：套用 auxiliaryModelOptions（最低 reasoning + 输出预算上限）
  -> 成功:
       - 若草稿 revision != r0 或 scope 已切换：丢弃结果，toast 提示正文已变化
       - 否则 sanitize(text) 非空 -> inputApiRef.setText(optimized) + updateText(optimized)
       - 记录 { before, after }，toast 展示「已优化」+ 撤销动作
  -> 取消: abort；CLI 收到 workspace/cancelGenerateText；正文不变，toast「已取消」
  -> 失败/超时/空输出: toast 错误，正文不变
  -> 最终: loading 结束，按钮恢复可用

撤销（toast action）
  -> 仅当当前正文 == after：setText(before) + updateText(before)
  -> 否则忽略并清理撤销记录
```

# 接口

- 新增模块 `packages/ui/src/v4/composer/prompt-optimize/`（架构登记为 `prompt-optimize`，ui 层）：
  - 纯函数：`buildPromptOptimizationPrompt(text, locale)`、`sanitizeOptimizedPrompt(text)`、`resolvePromptOptimizationAvailability(params)`、`resolvePromptOptimizationSelection(params)`。
  - 展示件：`PromptOptimizeButton`（图标按钮、loading、tooltip 文案、loading 中取消）。
- `LexicalChatInputHandle` 新增 `hasPromptMentions(): boolean`（遍历编辑器状态中的 `PromptMentionNode`），只读判定，不改编辑语义。
- `ConversationComposer` 在 `submitControlNode` 中挂载按钮，传入：正文 getter、替换回调、富上下文布尔值、模型解析输入、`zcodeAgentService`、`workspacePath/workspaceIdentity`、撤销记录管理。
- 协议/服务：不新增 RPC；复用 `workspace/generateText` 与 `workspace/cancelGenerateText`。CLI 侧把 `prompt_optimization` 加入 `auxiliaryModelOptions` 白名单（与 `git_commit_message`、`input_prediction` 同级）。
- 设置：`appSettingsObjectSchema` / `appSettingsPatchSchema` 同步新增字段；ACP 设置页新增区块与 5 个 locale 文案；`settings-search` 按现有索引规则按需登记。

# 验收场景

1. 纯文本非空草稿 → 点击优化 → loading → 成功替换正文；toast 提供撤销；撤销后恢复原文。
2. 优化成功前用户继续输入（revision 变化）→ 结果不回写，正文保持用户新输入，toast 提示已放弃。
3. 请求中再次点击按钮 → 请求取消，正文不变，toast 提示已取消。
4. 空草稿或仅空白 → 点击优化按钮 → 不进入 loading、不发起请求，toast 提示「请先输入提示词」，正文保持为空；按钮 tooltip 同样说明需先输入。
5. 草稿含附件、@mention、代码评论、网页元素、PPTX 引用或会话选择引用 → 按钮禁用，tooltip 说明原因。
6. 运行中/停止态 → 按钮不可用，不发起请求。
7. 设置 → 智能体配置固定模型 → 请求使用该模型；清除配置 → 回退输入框当前模型。
8. 模型请求失败/超时/空输出 → toast 错误，正文不变，按钮恢复。
9. 桌面、Web、手机远控、远程 workspace：按钮可见性与请求 Host 正确；手机端成功后不强制拉起键盘。
10. 优化成功后直接发送：发送内容为优化后的正文，模型/权限/附件等配置不受影响。

# 边界与不变量

- 优化不新增会话消息、不写 prompt history、不改变草稿的组织意图（项目/worktree/定时等）。
- 撤销只能撤销「最近一次、且正文未被修改」的优化；禁止把撤销记录写入持久化。
- 不引入超时掩盖同步问题：请求超时只终止本次优化，不改变正文与草稿状态。
- `desktop-continuous` 与 `web-remote-replayable` 的流/恢复语义不受影响；本功能是一次性请求，不进入会话流。

# 验证记录

- 2026-11-30 静态验证：`pnpm typecheck` 通过；`pnpm lint` 通过（无 error，既有 warnings 未新增）；`pnpm architecture:check --changed` 剩余 17 条均为改动前基线（无 `prompt-optimize` 相关新增违规）。
- 2026-11-30 空正文点击行为：spec、模块 CONTRACT 与实现同步改为「空正文按钮保持可点击，点击只 toast『请先输入提示词』，不进入 loading、不发请求」；`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`（7 条均为改动前基线）通过。新增 E2E 候选 `conversation-session/composer/manual-review/pending/conversation-session-prompt-optimize-empty-input.test.ts`（PO-EMPTY01），`e2e:fixture:check` 通过；本机 Windows 实际运行 5 次，1 次因缺 fixture 走 capture 被 before-session 拦下，补 fixture 后 4 次均停在 WebDriver `POST /session` 超时，未执行到断言。同机既有正式 spec `conversation-session-v4-input-control` 对照运行也停在 `POST /session`，判定为本机 E2E 基础设施问题。运行时证据待补，未标注为已覆盖。
- CLI 回归：`apps/zcode-cli/packages/core/tests/workspace-generate-text-streaming.test.ts` 20 项通过，含新增 `prompt_optimization` 辅助档位断言。
- 未执行：Electron E2E 与浏览器运行时验收（需要人工启动桌面 app 并配置真实模型）。验收场景 1–10 待人工按本文执行；未宣称已进入 Docker/CI suite。
