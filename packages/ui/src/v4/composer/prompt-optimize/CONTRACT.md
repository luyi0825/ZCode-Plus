# prompt-optimize

Composer 提示词优化的 UI 模块（`docs/ui/composer-prompt-optimize.md`）。

- `useComposerPromptOptimization(options)`：状态机唯一 owner。持有 `idle | loading`、当前请求的 `operationId`、撤销记录与草稿 revision；正文与草稿仍归 Composer。
- `PromptOptimizeButton`：纯展示件；请求中显示 Spinner 并作为取消入口；空正文仍可点击，点击由状态机 toast 提示需先输入；其余不可用原因禁用并以 `title` 说明。
- `domain/promptOptimize.ts`：`buildPromptOptimizationPrompt`、`sanitizeOptimizedPrompt`、`resolvePromptOptimizationAvailability`、`resolvePromptOptimizationSelection`，纯函数。
- 请求：`zcodeAgentService.generateWorkspaceText({ querySource: "prompt_optimization", operationId })`；取消调用 `cancelWorkspaceGenerateText({ operationId })`。UI 经 RPC 不能传 AbortSignal。

不变量：

- 结果回写前必须同时满足：请求仍是最新（operationId 未变）、草稿 revision 未变、scope 未切换；否则丢弃结果，禁止覆盖用户新输入。
- 撤销只在当前正文仍等于优化结果时生效；用户已编辑则清理撤销记录。
- 优化不发送消息、不写 prompt history、不改草稿配置；不新增持久化。
- 优化请求的可用条件：正文非空、无结构化上下文（附件/@mention/代码评论/元素引用/会话选择/插件上下文）、非运行中、有可执行模型。空正文时按钮仍可点击，但点击只 toast 提示且不发起请求。
- 模型解析：设置里的 `promptOptimizationModelSelection`（可执行时）→ 输入框当前模型（可执行时）→ 不可用。
- 请求超时 60s，只终止本次优化，不改变正文与草稿状态。
