[@研发-本地codex](mention://agent/c6e37713-a52b-4656-aeb5-c7d18398607e) 请对以下改动做 CR（同机 worktree，只读审查，不要 commit/push，结论回复到本 issue）。

## 背景

用户诉求：新建任务草稿「定时执行一次」排期成功后，能持续看到什么时候执行（原实现只有转瞬即逝的 toast）。spec：`docs/ui/draft-composer-scheduled-task.md`。

## 审查位置

- worktree：`D:\workspace\ZCode-draft-schedule-feedback`，分支 `feat/draft-schedule-feedback`（基于 feat/acp-agent `eae15e31`），改动未提交，`git diff` + 未跟踪新文件即全部改动。

## 改动清单

**A. 功能改动（反馈胶囊）**
- `packages/ui/src/v4/composer/DraftScheduleFeedbackCapsule.tsx`（新）：排期成功后顶栏胶囊，首帧用 createAutomation 响应，挂载/focus/非终态 30s 经 listAutomations 回源；paused/completed/failed 跟随展示；回源 miss 自动隐藏；「查看」跳自动化主视图、「关闭」仅隐藏。
- `packages/ui/src/app-shell/WorkspaceShellLayout.tsx`：会话级指针 state + 胶囊渲染，key=automationId 保证新排期覆盖时重挂载。
- `packages/ui/src/v4/composer/DraftScheduleButton.tsx`：onScheduled 回调；成功 toast 改用创建响应 nextRunAt（权威），不再回显用户所选时刻。
- `packages/shared/src/test-ids.ts`、5 个 i18n locale、spec 验收场景 7-10。
- `packages/ui/src/draft-schedule/`（新模块四产物）+ `architecture-policy.yaml` 登记 draft-schedule 模块（精确 root 模式，同 conversation-user-input-presentation）。
- E2E `packages/desktop/test/e2e/automations/schedule/draft-scheduled-task.test.ts` 新增胶囊全生命周期用例。

**B. 基线 E2E 阻塞修复（与功能无关，单独审查）**
- `packages/desktop/src/main/desktopDataBaseDirBootstrap.ts`：`resolvePlusDevUserDataDir()` 原无条件调用 `app.getPath("appData")`，E2E 覆盖 USERPROFILE 到全新 home 时抛 "Failed to get 'appData' path"，主模块加载失败、窗口不创建，所有桌面 E2E 卡在 session 创建。改为仅 Plus Dev 身份求值（plan 对非 Plus Dev 提前返回，不用该路径）。

## 已执行验证

- E2E：`draft-scheduled-task.test.ts` 2 passing（主路径 + 胶囊时间展示/查看/暂停跟随/删除自动消失/关闭≠删除）。
- `pnpm typecheck` 通过；`pnpm lint` 0 errors（542 条基线告警，改动区域无新增 hooks 诊断）。
- 架构检查：16 条违规全部为分支基线（已逐一核对 HEAD 已有），本次净增 0。
- 改动文件 oxfmt 通过；全仓 fmt:check 因 autocrlf CRLF 基线全量失败（环境问题）。

## CR 重点

1. 胶囊状态所有权：shell 只持指针+首帧投影、回源为权威——有无第二份调度事实或回环风险；effect 依赖与清理（cancelled 守卫、focus 监听、终态停轮询）。
2. key 重挂载语义与回源失败时保留首帧的取舍。
3. toast/胶囊统一 nextRunAt 后，跨年目标仍会提前执行（已知边界，建议 1 未修，显示已 truthful）——是否有更小的收敛建议。
4. B 项修复对 Plus Dev 打包身份行为是否完全等价。
5. E2E 断言是否语言无关、用例间状态恢复（startDraftFromProject）是否稳健。