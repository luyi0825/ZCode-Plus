# review-center

一页以内。只写类型与测试表达不了的三样：模块存在的意图、不变量、与其它模块的交集在哪个 hook 点处理。

## 意图

左侧导航「审查」主视图：评审记录、发现项与状态标注、评论草稿与发布到 PR、按仓库浏览 PR。

## 不变量

- 记录、草稿、findingId 的唯一所有者是 Host 服务（`IReviewHistoryService`）；页面只做投影，不缓存第二份事实。
- 按仓库左列的唯一事实源是仓库注册表（2026-12-04 裁决）：列表 = 用户添加的清单，本地探测只用于身份合并点亮本地处理能力（`reviewCenterModel.buildRepoGroups` 纯函数组装），不自动立卡。
- 发现项只从评审会话消息回填一次：`record.findings` 非空就不再解析（幂等）。
- 评论发布永远由人确认；发布成功后才删草稿，失败保留可重试。
- 发布链路只在桌面本机 base attachment 注册（`reviewCollaborationServices`）；web / 远程显示不可用说明，不伪造空列表。

## 与其它模块的交集

- 评审发起在 `git-action-menu`（选择器 + launcher）；发起成功后 launcher 调 `registerReview` 登记记录。
- 会话原文经 `IZCodeSessionService.readSessionMessages` 读取；`::code-comment` 解析复用 `lib/assistantCodeComment`，不新增指令格式。

TODO(review-center): 补发布资格按 `ReviewTarget.source` 的完整矩阵（本地来源仅 PR 级）与 PR head 漂移拦截。
