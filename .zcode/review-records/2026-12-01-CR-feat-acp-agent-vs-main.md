# CR 审核记录：feat/acp-agent vs main

- **日期**：2026-12-01
- **评审工作流**：Code-Review-Flow（run `dwfrun-d749e580-ec37-4e36-9b7c-8bd600313adb`）：三路并行（OCR / 调用链路 / 代码规范）→ 去噪裁决（本会话逐条对照真实代码与实跑命令复核）→ 本记录
- **范围**：`git diff main`，511 文件 +50686/−1842；工作区 clean，评审对象全部为已提交内容（HEAD = `e8f83c57`，实质代码提交为 `aca7c1b1`：fix(network) 自定义 CA + managed worktree 合并功能）
- **判定汇总**：真实 **16 条**（P1×3、P2×8、P3×5）+ **1 条门禁修正新发现**（规范路声称通过的架构检查实测 FAIL）；噪声 4 项剔除
- **与前次记录关系**：本记录 #2/#6/#7/#10/#11/#12/#16 为 [2026-11-29 记录](2026-11-29-CR-feat-acp-agent-vs-main.md) B1/B2/B7/C5/C4/C2/C3 的**再确认**（代码形状逐条复验仍存在）；前次 A1 的 24 条架构违规已消除，本次实测仅剩 1 条新违规

## 门禁实测（本轮逐条亲自执行）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `mise exec -- pnpm typecheck` | ✅ exit 0，无错误输出 |
| Lint | `mise exec -- pnpm lint` | ✅ 0 errors / 555 warnings（与两路 lane 声称一致） |
| 架构检查 | `pnpm architecture:check --changed` | ❌ exit 1：**max-file-lines `ReviewCenterPage.tsx` 822 > 800（new:1）**；规范路「✅ violations 0」的声明与实测相反 |
| 工程测试 | `pnpm test:engineering packages/ui/test/settingsPageConfig.test.ts` | ❌ exit 1 "No test files found"（复现 F3/C-3） |
| oxlint 单文件 | `pnpm exec oxlint packages/ui/src/v4/ConversationComposer.tsx` | ❌ 命中 `acpThoughtLevels changes every render`（:3039，定义 :2780） |
| 证书检验 | `openssl x509 -in xx00.crt/xx01.crt -noout -subject -issuer -enddate` | 见 B-3 |

## A. 门禁阻塞

- **A1 架构违规 1 条（新）**：`ReviewCenterPage.tsx` 822 行超 800 上限（`pnpm architecture:check --changed` exit 1，violations 1 / baseline 0 / new 1）。需拆分或申请 baseline 豁免后再合。规范路 CR 报「架构检查 ✅ 通过」为**误报**，以本实测为准。

## B. 高优先级（P1，必须修）

- **B-1 effort 切换重启连接后 runtime 持已关闭连接**（调用链路 C1，本轮完整链路证实）：`this.connection =` 仅 `session-runtime.ts:182/204/271`（start 与错误清理）三处赋值；backend-config ports 接线（`session-runtime.ts:136-141`）只有 `getConnection: () => this.connection`，**无 setter**。`switchReasoningEffort`（`backend-config.ts:263-282`）创建 next 连接 → initialize/loadSession → capture → **close 旧连接（:279）**，全程未回写 runtime。之后 sendInput（`:507` `this.connection.prompt(...)`）必 reject → failActiveTurn，会话报废；cancel（`:518`）同样打到已关闭连接。对照 start() 内同款重 spawn（`:204` 显式 `this.connection = flagged`）此处漏赋值。对无 thought_level configOption 的 effort flag 型 agent 必现。修复方向：ports 增加 setConnection（或由 runtime 接管 next 连接）。代码级证据充分，运行时未复现。
- **B-2 parseOriginInfo 端口 URL / GitLab 子组解析错 owner/repo**（C2+前次 B1 合并）：`pullRequestService.ts:75-91`——`:78` `replace(/:/, "/")` 只替换首个冒号，`:91` 取 segments[1]/[2]。实推：`ssh://git@host:2222/owner/repo.git` → owner=`2222`、repo=`owner`；GitLab 子组 `group/sub/repo.git` → owner=`group`、repo=`sub`。下游 `gitlabCliProvider.ts:20-22` `encodeProjectPath` 拼 `owner%2Frepo` 作项目标识，两类仓库（自建实例带端口、子组嵌套）MR 列表/评论/发布全打错项目。修复：端口仅作 URL 分隔处理（SCP 冒号才是路径分隔）；子组取除 host 外最后一段为 repo、其余为 owner。
- **B-3 内部 CA 证书提交进仓库根**（F1/C5 合并）：`openssl x509` 实证 xx00.crt subject `CN=ai_proxy_two_years` ← issuer `Xiaomi Intermediate CA`（至 2028-09-15）；xx01.crt 即 `Xiaomi Intermediate CA` 本体（issuer Xiaomi Root CA，至 2050-10-21）。`git ls-files` 确认两者已跟踪，全仓无代码引用。内部中间 CA 入库即外发内部基础设施信息，且扩大本地信任面；与 `aca7c1b1` 自定义 CA 修复相关，疑似本地调试产物误提交（`loadTlsCaCertificates` 已支持文件配置路径）。建议移出仓库。

## C. 中优先级（P2，应修）

- **C-1 applyMergeScene 缺 is-ancestor 守卫，update-ref 可回退分支**（调用链路 C3）：`gitWorktreeMerge.ts:592-599` 未检出分支路径直接 `update-ref refs/heads/<target> sceneHead`，无祖先校验；对照 FF 路径 `:243-256` **有** `merge-base --is-ancestor` 守卫；`ai-merge.ts:229-239` finalizeAiMerge 只挡 `scene.merging`（MERGE_HEAD 在场），不排除现场 HEAD 反向缺提交。AI 在现场执行过 reset/checkout 类操作后点「完成合入」可把目标分支静默回退（仅 reflog 可救）。建议同款加 is-ancestor 检查后再 update-ref。
- **C-2 turn 代次防护只有 null 检查**（调用链路 C4）：`session-runtime.ts:585-587` 守卫 `if (!turn) return`，与 `:586` 注释声称的「终态后迟到 chunk/update 不得回填新 turn」不符；`sendInput` `:439` 同步置新 turn 后经多次 store await 才 prompt（`:507`），期间到达的上一轮迟到事件（agent 端 turn_end 后补发后台任务更新）会按新 turnId 归档。缺 turn 代次标识比对。
- **C-3 GitHub 行级回复 id 类型错配**（前次 B2 再确认）：`useReviewDetailActions.ts:141` `id: comment.discussionId ?? comment.commentId`；discussionId 来自 `githubCliProvider.ts:362`/:189 = GraphQL reviewThread **节点 id**；回复端点 `githubCliProvider.ts:435-436` 要求数字顶层评论 id；`useReviewCenter.ts:776-783` 原样透传（`:780` 注释自述期望「GitHub 顶层评论 id」）。GitHub 行级评论回复必失败。
- **C-4 GraphQL 查询字符串插值 owner/repo**（前次 B7 再确认）：`githubCliProvider.ts:337` 插值实码；同文件 `resolveDiscussion`（`:381-390`）已示范变量化 `-f thread=...`，应统一。
- **C-5 版本回退 4.0.0→0.0.1 + npm lockfile 入库**（F2）：`node -p` 当前 `0.0.1` vs `git show main:package.json` `4.0.0`；package-lock.json（npm 格式，`"name": "zcode", "version": "0.0.1"`）已被 git 跟踪，本仓库用 pnpm。疑似误执行 npm install 产物：回退版本字段并删除 lockfile。
- **C-6 新增测试未接入门禁**（F3）：`packages/ui/test/settingsPageConfig.test.ts` 不在 `scripts/engineering-test-files.json`（grep 命中 0）；`vitest.config.ts:65` 附近 engineering project `include: engineeringTestFiles`；实跑 `pnpm test:engineering` 该文件报 "No test files found"（exit 1 复现）。该测试永远不会被 `test:engineering` / `:affected` 执行，需加入注册表。
- **C-7 本地/机器文件入库**（F6，较前次 C5 扩大）：`git ls-files` 实证：`notes.md`、`hello.txt`（提交 `eda33ce7`/`7222f7e8`）、`bash.exe.stackdump`、`.typecheck-run.log`、`.codebuddy/`、`.mico/`、`.openidea/`、`package-lock.json`、`start-dev-web.bat`（`:7` 硬编码 `C:\Users\LuYi\...` mise 路径、`:13` `d:\workspace\ZCode`）。建议清理 + .gitignore 兜底。
- **C-8 hook 层硬编码中文绕过 i18n**（前次 C4 再确认）：`useReviewDetailActions.ts:93/96/100/202/209/268/282-283` 实码确认（「本地克隆目录已不可用…」「修复 Git 评论问题」「已回复原线程并 Resolve」等）。

## D. 低优先级 / 跟踪（P3）

- **D-1** 评论接口 `per_page=100` 无翻页（`githubCliProvider.ts:310/319` 单次调用无分页循环；GitLab 侧有循环）。
- **D-2** `ConversationComposer.tsx` `acpThoughtLevels` 不稳定 memo 依赖（F8；oxlint 实跑命中 `:3039` 依赖每渲染变化，定义 `:2780`；分支新增）。
- **D-3** 巨型组件（F9）：`SavedWorkflowEditorStepCard.tsx` 928 / `SavedWorkflowEditor.tsx` 818 / `WorkflowPlusGroup.tsx` 644 / `TaskStatusPage.tsx` 565（`wc -l` 实证）；StepCard 已带带说明的 `oxlint-disable` 与拆分计划 → 跟踪项。
- **D-4** 三条新 TODO（F10）：git-action-menu contract、review-center CONTRACT.md 与 contract.example.ts（`git diff main...HEAD -U0` 实证恰 3 条，均有 scope 标注）→ 跟踪项。
- **D-5** translator 注释漂移（F5/前次 C3 再确认）：`translator.ts:61-64` 注释称 `config_option_update` 不在契约内返回 null，`:139-140` 实返 `config_options`。注释或实现改一处。

## E. 噪声（已排除，不入修复清单）

1. **OCR 路整条输出**：内容为运行状态叙述（「文件分组阶段…预计 20–60 分钟」），零发现。**最终定性（23:35 补记）**：ocr 进程（22:14 启动，`--timeout 120`）运行约 78 分钟后退出，输出文件与 `Temp/ocr*` 目录零产物零日志——OCR 路确认**静默失败、零产出**（dev home 的 LLM 链路端到端未通），本轮不因它改判任何条目；修好 ocr 后如需 OCR 视角再单独补审。
2. **「typecheck 首次 exit 2（陈旧构建产物 tsbuildinfo 误报）」**：本轮直跑 `pnpm typecheck` 干净通过（exit 0），该中间态无法复现，属环境噪声，不立条。
3. **「check-workspace-freshness 失败」**：本仓库 remote 为 upstream/fork、无 origin，环境限制非代码问题。
4. **「architecture:check ✅ 通过（violations 0）」**：与实测相反，已升级为 A1；规范路该条门禁声明不可信。
5. 调用链路自报的附注「registry version 拼入 `npm install -g`（shell:true）注入面」：该路自己未立条（与 npx 分发同信任级），维持不立条，留档备查。

## F. 未覆盖（如实声明）

- B-1/C-1/C-3 均为静态代码链证实（赋值点/端口接线/端点契约），未做运行时复现；E2E/浏览器验收未跑。
- 555 条 lint 警告的新旧归属未逐条复核（oxlint 单文件验证仅覆盖 D-2）。
- 调用链路自报的浅扫区（`AcpAgentsSection.tsx`、`useReviewSessionLauncher.ts`、reviewHistory/reviewScope 等）本轮同样未逐行复核。
- 前次记录 B3/B4/B5/B6/B8/B9 中未被三路重新命中的条目本次未逐条复验（今日 #C-1/B-1 例外，已独立证实）。

## 结论

去噪后剩 **3 条 P1（effort 切换丢连接、origin 解析错、CA 证书入库）+ 8 条 P2 + 5 条 P3/跟踪 + 1 条门禁阻塞（架构 822 行）**；三路合成的门禁结论中 typecheck/lint 经实测成立，architecture「通过」为误报（实测 FAIL）。前次（2026-11-29）记录的 A1 24 条架构违规已消除，B1/B2/B7/C2/C3/C4/C5 七条在本分支仍存在。
