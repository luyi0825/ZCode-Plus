// 任务列表（task-lifecycle 扩展）：运行中任务的徽标必须显示「处理中」。
// 规格：docs/task-lifecycle/spec.md §1.6（2026-11-30 修订：运行时证据 = 实时活动优先，
// 无实时活动才回退 meta.status 终态镜像）。修复根因：meta.status 只在终态收敛写入
// （task-facts 仅按 lastOutcome 落 completed/error），运行相位按设计不写 tasks-index；
// 旧实现仅按 meta.status 派生，运行中任务恒显示「待确认」（首轮）或「待审核」（非首轮）。
// 候选用例：受控流维持运行窗口 → 页内徽标 in_progress + 「执行中」文案 →
// Stop 收口后徽标必须退出 in_progress（终态镜像接管，具体落点由 terminal 语义决定）。
import { join } from "node:path";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  clickV4Stop,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

const MARKER = "E2E_TASK_STATUS_RUNNING_BADGE";
// fixture 固定生成的标题；标题 sidecar 是可选事实，行定位同时接受 marker 回退。
const SEEDED_TITLE = "Task Status Running Badge E2E";

async function openTaskStatusPage() {
  const navigation = $('[data-testid="sidebar-primary-navigation"]');
  await navigation.waitForDisplayed();
  const taskStatus = navigation.$('[data-testid="task-status-sidebar-open"]');
  await taskStatus.waitForDisplayed();
  await taskStatus.click();
  const page = $('[data-testid="task-status-page"]');
  await page.waitForDisplayed();
  return page;
}

async function findTargetRow() {
  const rows = await $$('[data-testid="task-status-row"]');
  for (const row of rows) {
    const text = await row.getText();
    if (text.includes(MARKER) || text.includes(SEEDED_TITLE)) return row;
  }
  return null;
}

describe("任务列表：运行中任务徽标显示处理中", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("TSBADGE01：运行中无人工记录任务徽标=处理中，收口后退出处理中", async function () {
    this.timeout(150_000);
    await prepareV4ConversationE2E();
    await sendV4Prompt(
      `E2E_SLOW_STREAM ${MARKER}: Reply with exactly "upstream-e2e-ok" and no other text.`,
    );
    await waitForV4Pane(
      (snapshot) => snapshot.canStop,
      "首轮未进入 controlled streaming，运行窗口未建立",
      30_000,
    );

    await openTaskStatusPage();
    // 修复回归点：运行相位（sessions-index 实时活动）必须让无记录任务派生 in_progress；
    // 旧实现此处派生 pending_confirm（首轮 meta.status 尚无终态）。
    await browser.waitUntil(
      async () => {
        const row = await findTargetRow();
        if (!row) return false;
        return (
          await row
            .$('[data-testid="task-lifecycle-badge"][data-status="in_progress"]')
            .isExisting()
        );
      },
      { timeout: 30_000, timeoutMsg: "运行中任务未显示处理中徽标" },
    );
    const runningRow = await findTargetRow();
    expect(runningRow).toBeTruthy();
    // 行内运行时文案同步采用实时活动口径（zh-CN 为「执行中」）；文案 key 由 hint 决定。
    expect(
      await runningRow!.$('[data-testid="task-status-row-runtime"]').isExisting(),
    ).toBe(true);
    await browser.saveScreenshot(
      join(process.env.ZCODE_E2E_ARTIFACT_DIR!, "task-status-running-badge.png"),
    );

    // 回对话页收口（Stop 是真实用户操作），徽标必须退出 in_progress。
    const back = $('[data-testid="desktop-top-nav-back"]');
    await back.waitForDisplayed();
    await back.click();
    await clickV4Stop();
    await waitForV4Pane((snapshot) => !snapshot.canStop, "Stop 未完成", 30_000);

    await openTaskStatusPage();
    await browser.waitUntil(
      async () => {
        const row = await findTargetRow();
        if (!row) return false;
        return !(
          await row
            .$('[data-testid="task-lifecycle-badge"][data-status="in_progress"]')
            .isExisting()
        );
      },
      { timeout: 30_000, timeoutMsg: "收口后徽标仍停留在处理中" },
    );
  });
});
