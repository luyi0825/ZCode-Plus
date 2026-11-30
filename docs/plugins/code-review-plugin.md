# code-review 内置插件

> 状态：P1 已实现（2026-11-29）。上位规格：[代码评审设计](../git/code-review-menu-design.md)、[插件发布](./plugin-publishing.md)；词条遵循 [CONTEXT.md](../../CONTEXT.md)（内置插件 / Official Marketplace）。
> 关联实现：`apps/zcode-cli/packages/code-review-plugin/`、`useCodeReviewPluginGate`（`packages/ui/src/hooks/`）。

## 1. 定位

CR 的「触发 + 规则」层以**内置插件**（`code-review@zcode-plugins-official`，纯内容型 commands + skills，默认启用）分发；数据、编排与审查中心页面留在核心仓库，按本插件 enabled 状态门控。插件关闭 = CR 独占入口消失；服务常驻不摘除（插件运行时可启停，连接层 flag 不跟随）。

组件清单（P1）：

| 组件 | 作用 |
| --- | --- |
| `commands/cr.md` | `/cr` 窗口内就地评审：当前会话跑评审，产出 `::code-comment`。命令文本只引用技能，不自带底线副本（见 §3） |
| `skills/zcode-code-review/SKILL.md` | 评审提示词**唯一来源**：只读约束、变更获取方式、判断口径与 `::code-comment` 输出契约；`/cr`、托管评审会话与「帮我评审」类请求共用。技能名带 `zcode-` 前缀，避免与用户 / 第三方插件的通用 `code-review` 同名遮蔽 |

P3 计划（未实现）：档位技能（quick / deep / security）、历史发现去重 MCP。**设计否决记录**：不提供 `agents/reviewer.md` 评审子代理档——CR 的 agent 选择统一收口在 `CrConfig`（acp/model/thinking）与工作流步骤配置，不引入第二套评审 agent 指定入口（2026-11-29 用户裁决）。

## 2. 门控语义

- **门控范围 = CR 独占入口**：侧栏「审查」按钮、`workspaceMainView === "review"` 主视图（含其内部的发起 / 评审链接弹层）、GitActionMenu「评审」组。三处共用 `useCodeReviewPluginGate`（订阅 `usePluginManagementStore`，与 Computer Use 输入框入口同模式；启停的乐观更新 + 广播刷新使门控实时生效）。
- **不在门控范围**：GitPane / 「查看变更 / 查看分支差异」/ quickPick「添加审查标签」——它们是 Git 变更视图，非 CR 独占。评审服务（reviewScope / reviewHistory / pullRequest）与连接层 flag 不随插件摘除。
- **判定规则**：插件在 `plugins/list` 中且 `enabled === false` → 隐藏；`enabled === true` → 显示。插件不在列表且**当前 workspace 投影已知**（store 已成功初始化且 workspacePath/Identity 匹配，即已被卸载）→ 隐藏；投影未知（未初始化 / 服务缺失 / 读取失败，对应旧 Host）→ 按显示处理（与旧 Host 降级口径一致，fail-open）。
- 插件包与 UI 分属两端版本节奏：远端 Agent 版本较旧未 seed 本插件时按上述 fail-open 显示，功能可用性仍由评审服务自身降级兜底。

## 3. 底线单源（2026-11-30 收口）

只读约束、`::code-comment` 输出协议与收敛规则（只报确定问题、锚定 diff 新增行、同根因合并、只报 P0–P2、上限 10 条、单条 body ≤300 字）**只持有在 `SKILL.md` 一处**：

- `/cr` 就地评审：命令文本经 `skills: zcode-code-review` 前置声明加载技能，正文只引用技能、不再手抄规则副本（旧「双份维护」纪律废止）。
- 托管评审会话（审查中心 / Git 中心发起）：核心不再注入提示词常量（`REVIEW_SYSTEM_PROMPT` / `CODE_COMMENT_OUTPUT_SPEC` 已删除）；首条输入 = 技能指向 + 纯事实块（不含 diff 文本，变更由 agent 按目标形态自行获取，见上位规格 §12）。
- 契约钉死：工程测试读取 `SKILL.md` 断言 `::code-comment` 指令格式与底线关键词在场——解析器依赖该格式，措辞可改、格式漂移直接失败。

## 4. 会话策略与边界

- 就地评审（`/cr`）：权限跟随当前会话，无 guarded 模式强制，只读靠 `SKILL.md` 约束（命令文本引用技能）——与托管路径（后台 guarded 会话）的取舍在命令说明中明示；想要强制只读走审查中心发起。
- 托管路径（审查中心 / Git 中心发起）：行为不变（createSession + guarded + 登记 reviewHistory）。
- 就地产出的 `::code-comment` 发现项 P1 仅在会话内展示；「导入本会话发现项」到审查中心归 P2（未实现）。
- 发现已落 reviewHistory 的会话不可由插件重复登记（唯一所有者是 Host，插件不写评审历史）。

## 5. 版本与分发

纯内容型（无 MCP / 无 runtime 产物 / `requiresRuntime: false`）。版本四处对齐：插件 `package.json` / `.zcode-plugin/plugin.json` / `official-plugin-definitions.ts` / `sea-official-plugin-assets.mjs`（build-sea 测试钉住）。登记点五处：definitions、`DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`（bootstrap 单测机械对照）、SEA 资产、desktop agent bundle、server 远端包名单。`requiredSeedPaths` 钉住 `commands/cr.md` 与 `skills/zcode-code-review/SKILL.md`。

## 6. 验收

1. 插件默认启用：`/cr` 命令与 code-review 技能可用；侧栏「审查」按钮与 GitActionMenu 评审组可见。
2. 设置中停用插件：三处 CR 独占入口即时消失（含正停留在 review 主视图时回落 chat）；重新启用即时恢复。GitPane 与「查看变更」不受影响。
3. 卸载（恢复内置）后插件不在 `plugins/list`：三处入口隐藏；恢复内置后回到默认启用态。
4. `/cr` 就地评审产出 `::code-comment`，收敛规则生效（新增行锚定、P0–P2、≤10 条）。
5. 托管路径评审输出与就地路径遵守 `SKILL.md` 同一收敛口径（单源，契约测试钉住指令格式）。
