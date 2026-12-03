# code-review-gate

一页以内。只写类型与测试表达不了的三样：模块存在的意图、不变量、与其它模块的交集在哪个 hook 点处理。

## 意图

CR 插件门控：`code-review@zcode-plugins-official` 的 enabled 状态决定 CR 独占入口（侧栏「审查」、review 主视图、GitActionMenu 评审组）是否渲染（docs/plugins/code-review-plugin.md §2）。

## 不变量

- 插件状态唯一所有者是 pluginManagementStore（全局单例）；本模块只读投影，不写、不建第二份事实。
- 判定 fail-open：插件缺席且投影未知（未初始化 / 服务缺失 / 读取失败 / 旧运行时未 seed）时按可见处理，不因门控隐藏既有功能。
- 插件在列表中 → enabled 即门控值；缺席且已知投影 → 仅 restorableBuiltins（已卸载）判定隐藏。
- 返回值随插件启停的乐观更新 + 广播刷新实时变化；消费方不缓存。

## 与其它模块的交集

- 状态经 `ui` 基座（`@/store/pluginManagementStore`、`@/hooks/useServices`）订阅 Host 的 `IPluginManagementService`。
- 插件 id 常量来自 `@zcode/shared`（`ZCODE_CODE_REVIEW_OFFICIAL_PLUGIN_ID`）。
- 消费方：App / app-shell（未受管基座）直接 import 公共入口；git-action-menu 在 module requires 中声明本模块。
