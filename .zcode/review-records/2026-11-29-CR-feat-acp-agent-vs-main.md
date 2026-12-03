# CR 审核记录：feat/acp-agent vs main

- **日期**：2026-11-29
- **评审工作流**：Code-Review-Flow（run `dwfrun-3cbd0c7a`）：三路并行（OCR 风格 / 调用链路 / 代码规范）→ 消噪评估（本会话逐条复核）→ 本记录
- **范围**：`git diff main`，394 个文件 +39169/−1647，含未提交改动；评审期间工作区持续变动（违规数 16→24 漂移可证）
- **判定汇总**：真实 **15 组**（含 1 门禁阻塞）、噪声 2 条、存疑 1 条、未逐条复现但引证可信约 10 组

## 门禁实测（第 4 步亲自执行）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `mise exec -- pnpm typecheck` | ✅ exit 0 |
| 架构检查 | `mise exec -- pnpm architecture:check --changed` | ❌ exit 1，**24 条新增违规** |
| Lint | 未复跑 | 两路 lane 实测一致：0 errors / 556 warnings（存量） |

## A. 门禁阻塞（推送必被 verify:pre-push 拦下）

- **A1 架构违规 24 条**：`AcpDefaultAgentConfig.tsx`（ui-implementation-import、深导入 `@/acp-composer-model/*` ×3、未声明依赖 provider/services）；`CommitMessageConfigSection.tsx`（同型 ×8）；`packages/shared/src/preinstalled-tools/contract.ts` 306 行超 300 上限；unmanaged-new-file ×6（`desktopDataBaseDirPlan.ts`、`ZCodePlusAccentBadge.tsx`、`appLogoAsset.ts`、`DraftScheduleButton.tsx`、`composerDraftScheduleContext.ts`、`draftScheduleTime.ts`）。

## B. 功能缺陷（高，按建议修复顺序）

- **B1 端口/子组解析断裂（M-1，两路独立发现）**：`parseOriginInfo`（`pullRequestService.ts:51,67`）——`replace(/:/,"/")` 把 `host:port` 切进 owner（node 复刻：`https://gitlab.example.com:8443/owner/repo.git` → owner=`8443`）；子组 `group/sub/repo` 取 `segments[2]` 得 repo=`sub`。键往返 `pullRequestRepoKey ↔ parseRemoteReviewRepoKey`（`shared/pull-request/index.ts:358-391`）与 `crConfigScopeFromKey`（`crConfigStore.ts:45,63-73`）同构：带端口 hostname 进出后 hostname 丢端口、owner 污染为 `8443:group/sub`（node 复刻实证）。测试缺口：`pullRequestRemoteKeys.test.ts` 仅覆盖无端口 hostname。
- **B2 GitHub 行级回复必失败（M-3，两路独立）**：回复目标取 `discussionId ?? commentId`（`useReviewDetailActions.ts:90`、`:199-204`），而 `discussionId` 是 GraphQL reviewThread node id（`githubCliProvider.ts:186-191`），回复端点 `pulls/{n}/comments/{inReplyTo}/replies`（`:434-437`）要求数字顶层评论 id。
- **B3 effort 切换后连接不接管**：`backend-config.ts:263-279` 新连接 initialize/loadSession 后 close 旧连接，`next` 从未装回；runtime 仅 `session-runtime.ts:182/204/271` 赋值 `this.connection`，`createConnection`（`:277-294`）只构造不赋值 → 之后 sendInput 走已关闭连接。与 `start()` 路径（`:204` 显式赋值）不一致。代码级证据充分，运行时未复现。
- **B4 修复会话 cwd 错位**：`handleFixConfirm` 算出 `fixWorkspace = detailObj.workspacePath`（`useReviewDetailActions.ts:112-117`），但 `useReviewFixLauncher` 连接与 workspaceId 用 hook 闭包捕获的页面级 workspace（`useReviewFixLauncher.ts:68-73,86-99`）→ 对非当前工作区仓库发起修复跑错目录（Host 侧 cwd 链路 `workspace.ts:26-44` 为 lane 追踪）。
- **B5 本地自建实例详情/发布缺 host env（M-2+#7）**：`resolveCliTarget` 本地分支 `ctx:{}`（`pullRequestService.ts:197-212`），而 list/getCurrent 有注入（`:281/:301`）→ 拉文件/评论/发布/resolve 打到默认 github.com/gitlab.com；`publishDraft` 只传 workspacePath（`useReviewCenter.ts:616-621`）与 `useFindingPublisher`（`:70-71` 带 repo）不一致。
- **B6 行级落位双校验缺位（M-4）**：`anchorableLines/isLineAnchorable` 在 `packages/ui/src` 零消费（grep 实证）；顶层行级评论 `commit_id` 直接用 `ref.headSha`（`githubCliProvider.ts:441`）；锚被拒降级发生在请求之后（`useFindingPublisher.ts:74-86`）。CONTRACT.md §6.6 要求编排层校验。
- **B7 GraphQL owner/repo 插值（M-5）**：`githubCliProvider.ts:337` 字符串插值进 query；同文件 `resolveDiscussion`（`:384-388`）已正确用变量，应统一。
- **B8 published 状态机三方矛盾（M-6）**：`reviewHistory.ts:60-72` 注释「唯一出口是 open」vs 转换表允许全部终态+fixing/recheck vs 设计 §10.4 仅 `open→published`、§10.5 依赖不重复计数（`docs/git/code-review-menu-design.md:488,526,528`）。
- **B9 评审只读约束未闭环（M-7）**：`REVIEW_TOOL_DENYLIST`（`reviewPrompt.ts:10`）无任何下发点（grep 实证；`useReviewSessionLauncher.ts:11` 自述 v4 payload 不支持）→ 外部 diff 全文进首条输入，仅剩 prompt 一道防线，应挂跟踪单。

## C. 次要（Minor/P2，均实证）

- C1 `limitOutput` 单位混用 + 截断后置（`cliRunner.ts:29-34`）
- C2 GH 评论 `per_page=100` 无翻页（`githubCliProvider.ts:310,319,337`；GitLab 侧有 30 页循环）
- C3 translator 注释漂移（`translator.ts:61-64` 说返回 null，`:139-140` 实返 `config_options`）
- C4 hook 层硬编码中文绕过 i18n（`useReviewCenter.ts:335,612` 等 ~10 处；5 locale × 49 条 `reviewCenter.*` key 已齐平）
- C5 本地/机器文件入库（`git ls-files` 实证）：`.typecheck-run.log`、`.codebuddy/memory/*`、`.mico/cr-request-draft-schedule.md`、`.openidea/.gitignore`、`start-dev-web.bat`（`:7,13` 硬编码 `C:\Users\LuYi\...` 与 `d:\workspace\ZCode`）；建议 `bash.exe.stackdump` 进 .gitignore

## D. 噪声（已排除，不入修复清单）

- D1 「typecheck 失败 + acpAgentRegistry.ts:205 TS 错误」（调用链路）：实测 exit 0 通过，当前代码已是窄化保真写法（`:202-207`），无法复现（运行期间工作区被编辑，随后已修正的可能性最大）
- D2 「fmt:check 全仓 9734 文件格式问题」（规范）：CRLF 检出产物，分支新文件内容干净
- D3 「分支新增 1 条 react-hooks 告警（ConversationComposer.tsx:2962）」（规范）：scoped oxlint 未能复现，存疑待全量 lint 复核

## E. 未逐条复现（lane 引证具体，修复时顺手确认）

N-3 缓存无上限、N-4 `client.ts` Windows `shell:true` 注入面/孤儿进程、N-5 `draftScheduleTime` 滚转日期、N-7 同步 IO、N-8 `fixDiff` 记整仓 diff、N-9 零变更守卫只查 `repos.length===0`、#8 GitLab 翻页对照、#10 `resolveCrConfig` 合并方向（后位覆盖前位）、#11 遗留小项、建议 1-4（键解析收敛到 shared / npx 供应链确认 / diff 分节头 / spec 回写）。

## 建议合入顺序

A1 架构违规 → B1（附端口/子组测试）→ B2 → B3 → B4 → B5 → B6/B7/B8/B9 → C → E 项确认。
