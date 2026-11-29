# code-review-plugin

ZCode 官方内置插件（`code-review@zcode-plugins-official`，纯内容型：commands + skills）。

- `/cr` 命令：在当前会话就地发起只读代码评审，产出 `::code-comment` 结构化发现项。
- `code-review` 技能：评审流程与判断口径，`/cr` 与「帮我评审」类请求复用。

契约（门控语义、底线同源、版本与分发）见 `docs/plugins/code-review-plugin.md`；上位设计见 `docs/git/code-review-menu-design.md`。版本四处对齐：本包 `package.json`、`.zcode-plugin/plugin.json`、`official-plugin-definitions.ts`、`sea-official-plugin-assets.mjs`。
