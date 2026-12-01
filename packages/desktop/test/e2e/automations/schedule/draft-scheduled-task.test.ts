import {
  TID_AUTOMATION_ACTION_DELETE,
  TID_AUTOMATION_ACTION_TOGGLE,
  TID_AUTOMATION_CARD,
  TID_AUTOMATION_CARD_MENU,
  TID_AUTOMATIONS_LIST,
  TID_AUTOMATIONS_OPEN,
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_DRAFT_SCHEDULE_BUTTON,
  TID_DRAFT_SCHEDULE_CONFIRM,
  TID_DRAFT_SCHEDULE_DATETIME_INPUT,
  TID_DRAFT_SCHEDULE_FEEDBACK,
  TID_DRAFT_SCHEDULE_FEEDBACK_DISMISS,
  TID_DRAFT_SCHEDULE_FEEDBACK_VIEW,
  TID_TASK_NEW_BUTTON,
  TID_V4_COMPOSER_INPUT,
} from "@zcode/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  DEFAULT_WORKSPACE,
  hoverTestIdByWebDriver,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { sel } from "#e2e/helpers/selectors";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";

/**
 * 新建任务「定时执行一次」端到端（docs/ui/draft-composer-scheduled-task.md）。
 *
 * 只验证 UI 排期路径与本地 sqlite 回显：draft 正文 → 顶栏时钟按钮 → 弹层选时刻 →
 * 创建一次性 automation → 正文清空 → 定时任务列表出现卡片。到点执行链路由
 * automations/schedule 既有用例覆盖，这里不等待 20s 轮询调度器。
 */

/** 与 draftScheduleTime.formatDateTimeLocalValue 相同的 datetime-local value 格式。 */
function formatLocalDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

describe("新建任务定时执行一次 E2E", () => {
  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      console.info(
        "[draft schedule diagnosis]",
        await browser.execute(() => document.body.innerText),
      );
    }
  });
  after(async () => {
    await clearAppData();
  });

  it("草稿正文排期后清空并出现在定时任务列表", async function () {
    this.timeout(150000);

    await prepareConversationE2E();

    // 1) 空正文时入口禁用：写好首条消息才可定时。
    const trigger = await $(sel(TID_DRAFT_SCHEDULE_BUTTON));
    await trigger.waitForDisplayed({ timeout: 15000, timeoutMsg: "草稿顶栏没有定时执行入口" });
    expect(await trigger.getAttribute("disabled")).not.toBeNull();

    // 2) 写入正文后入口启用（≤40 字符保证标题不截断，便于列表回显断言）。
    const promptText = `E2E_DRAFT_SCHEDULE_${Date.now()}`;
    await $(sel(TID_V4_COMPOSER_INPUT)).click();
    await browser.keys(promptText);
    await browser.waitUntil(async () => trigger.isEnabled(), {
      timeout: 10000,
      timeoutMsg: "草稿输入文本后定时执行入口没有启用",
    });

    // 3) 打开弹层，填未来时刻并确认排期。
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_BUTTON, {
      timeoutMsg: "定时执行入口不可点击",
    });
    await waitForTestIdByDom(TID_DRAFT_SCHEDULE_DATETIME_INPUT, {
      timeoutMsg: "定时执行弹层没有出现",
    });
    const target = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await setInputValueByTestIdDom(
      TID_DRAFT_SCHEDULE_DATETIME_INPUT,
      formatLocalDateTimeLocalValue(target),
      { timeoutMsg: "目标时刻输入框不可写入" },
    );
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_CONFIRM, {
      timeoutMsg: "确认排期按钮不可点击",
    });

    // 4) 排期成功后正文清空，入口回到禁用态。
    await browser.waitUntil(async () => !(await trigger.isEnabled()), {
      timeout: 15000,
      timeoutMsg: "排期成功后草稿正文没有被清空",
    });

    // 5) 定时任务列表出现一次性卡片，标题为正文首行。
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, {
      timeoutMsg: "侧栏没有出现定时任务入口",
    });
    await waitForTestIdByDom(TID_AUTOMATIONS_LIST, {
      timeoutMsg: "没有进入定时任务列表",
    });
    await browser.waitUntil(
      async () => {
        const titles = await browser.execute((cardTid) => {
          return Array.from(document.querySelectorAll<HTMLElement>("[data-testid]"))
            .filter((item) => item.dataset.testid === cardTid)
            .map((item) => item.textContent?.trim() ?? "");
        }, TID_AUTOMATION_CARD);
        return titles.some((text) => text.includes(promptText));
      },
      {
        timeout: 15000,
        timeoutMsg: `定时任务列表没有回显排期卡片：${promptText}`,
      },
    );
  });

  it("排期后反馈胶囊展示执行时间，跟随暂停/删除并可关闭", async function () {
    this.timeout(180000);

    // 上一用例停在自动化主视图；全局「新建任务」会开出未绑定工作区的草稿（选择项目），
    // prepareConversationE2E 的工作区就绪检查无法通过。改从侧栏项目行新建，草稿直接绑定
    // 默认工作区（与 automations-workflows-hub 等用例同一恢复模式）。
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await prepareConversationE2E();

    // 1) 排期成功后反馈胶囊立即出现并含目标时刻（H:MM 跨语言共通），不随 toast 消失。
    const promptText = `E2E_DRAFT_FEEDBACK_${Date.now()}`;
    await $(sel(TID_V4_COMPOSER_INPUT)).click();
    await browser.keys(promptText);
    await browser.waitUntil(async () => $(sel(TID_DRAFT_SCHEDULE_BUTTON)).isEnabled(), {
      timeout: 10000,
      timeoutMsg: "定时执行入口没有启用",
    });
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_BUTTON, { timeoutMsg: "定时执行入口不可点击" });
    await waitForTestIdByDom(TID_DRAFT_SCHEDULE_DATETIME_INPUT, {
      timeoutMsg: "定时执行弹层没有出现",
    });
    await setInputValueByTestIdDom(
      TID_DRAFT_SCHEDULE_DATETIME_INPUT,
      formatLocalDateTimeLocalValue(new Date(Date.now() + 2 * 60 * 60 * 1000)),
      { timeoutMsg: "目标时刻输入框不可写入" },
    );
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_CONFIRM, { timeoutMsg: "确认排期按钮不可点击" });
    await waitForTestIdByDom(TID_DRAFT_SCHEDULE_FEEDBACK, {
      timeoutMsg: "排期成功后没有出现反馈胶囊",
    });
    await browser.waitUntil(
      async () => /\d{1,2}:\d{2}/.test(await readTestIdText(TID_DRAFT_SCHEDULE_FEEDBACK)),
      { timeout: 10000, timeoutMsg: "反馈胶囊没有展示执行时间" },
    );
    expect(await readFeedbackLifecycle()).toBe("active");

    // 2) 「查看」进入自动化主视图并可见对应卡片。
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_FEEDBACK_VIEW, {
      timeoutMsg: "反馈胶囊没有查看入口",
    });
    await waitForTestIdByDom(TID_AUTOMATIONS_LIST, { timeoutMsg: "查看没有进入定时任务列表" });
    await browser.waitUntil(
      async () => (await automationCardTitles()).some((text) => text.includes(promptText)),
      { timeout: 15000, timeoutMsg: `定时任务列表没有回显排期卡片：${promptText}` },
    );

    // 3) 暂停（等菜单文案翻转证明写库完成）后回草稿，胶囊挂载回源跟随到 paused。
    await hoverTestIdByWebDriver(TID_AUTOMATION_CARD, { timeoutMsg: "卡片不可悬停" });
    await clickTestIdByWebDriver(TID_AUTOMATION_CARD_MENU, {
      timeoutMsg: "卡片操作菜单没有出现",
    });
    const toggleLabelBefore = await readTestIdText(TID_AUTOMATION_ACTION_TOGGLE);
    await clickTestIdByDom(TID_AUTOMATION_ACTION_TOGGLE, { timeoutMsg: "卡片菜单没有暂停项" });
    await hoverTestIdByWebDriver(TID_AUTOMATION_CARD, { timeoutMsg: "暂停后卡片不可悬停" });
    await clickTestIdByWebDriver(TID_AUTOMATION_CARD_MENU, {
      timeoutMsg: "暂停后重新打开卡片菜单失败",
    });
    await browser.waitUntil(
      async () => {
        const now = await readTestIdText(TID_AUTOMATION_ACTION_TOGGLE);
        return now.length > 0 && now !== toggleLabelBefore;
      },
      { timeout: 10000, timeoutMsg: "暂停状态没有切换" },
    );
    await clickTestIdByDom(TID_TASK_NEW_BUTTON, { timeoutMsg: "侧栏新建任务按钮不可点击" });
    await waitForTestIdByDom(TID_DRAFT_SCHEDULE_FEEDBACK, {
      timeoutMsg: "回到草稿后反馈胶囊消失",
    });
    await browser.waitUntil(async () => (await readFeedbackLifecycle()) === "paused", {
      timeout: 10000,
      timeoutMsg: "暂停后反馈胶囊没有跟随到 paused",
    });

    // 4) 列表删除后回草稿，胶囊回源 miss 自动消失。
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有定时任务入口" });
    await waitForTestIdByDom(TID_AUTOMATIONS_LIST, { timeoutMsg: "没有进入定时任务列表" });
    await hoverTestIdByWebDriver(TID_AUTOMATION_CARD, { timeoutMsg: "卡片不可悬停" });
    await clickTestIdByWebDriver(TID_AUTOMATION_CARD_MENU, {
      timeoutMsg: "卡片操作菜单没有出现",
    });
    await clickTestIdByDom(TID_AUTOMATION_ACTION_DELETE, { timeoutMsg: "卡片菜单没有删除项" });
    await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, { timeoutMsg: "删除二次确认没有出现" });
    await browser.waitUntil(
      async () => !(await automationCardTitles()).some((text) => text.includes(promptText)),
      { timeout: 15000, timeoutMsg: "删除后卡片仍然存在" },
    );
    await clickTestIdByDom(TID_TASK_NEW_BUTTON, { timeoutMsg: "侧栏新建任务按钮不可点击" });
    await browser.waitUntil(async () => !(await $(sel(TID_DRAFT_SCHEDULE_FEEDBACK)).isExisting()), {
      timeout: 10000,
      timeoutMsg: "任务删除后反馈胶囊没有自动消失",
    });

    // 5) 再排期一次验证「关闭」仅隐藏胶囊、不删除任务。
    const secondPrompt = `E2E_DRAFT_FEEDBACK_DISMISS_${Date.now()}`;
    await $(sel(TID_V4_COMPOSER_INPUT)).click();
    await browser.keys(secondPrompt);
    await browser.waitUntil(async () => $(sel(TID_DRAFT_SCHEDULE_BUTTON)).isEnabled(), {
      timeout: 10000,
      timeoutMsg: "第二次排期入口没有启用",
    });
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_BUTTON, { timeoutMsg: "定时执行入口不可点击" });
    await waitForTestIdByDom(TID_DRAFT_SCHEDULE_DATETIME_INPUT, {
      timeoutMsg: "定时执行弹层没有出现",
    });
    await setInputValueByTestIdDom(
      TID_DRAFT_SCHEDULE_DATETIME_INPUT,
      formatLocalDateTimeLocalValue(new Date(Date.now() + 2 * 60 * 60 * 1000)),
      { timeoutMsg: "目标时刻输入框不可写入" },
    );
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_CONFIRM, { timeoutMsg: "确认排期按钮不可点击" });
    await waitForTestIdByDom(TID_DRAFT_SCHEDULE_FEEDBACK, {
      timeoutMsg: "第二次排期后没有出现反馈胶囊",
    });
    await clickTestIdByDom(TID_DRAFT_SCHEDULE_FEEDBACK_DISMISS, {
      timeoutMsg: "反馈胶囊没有关闭入口",
    });
    await browser.waitUntil(async () => !(await $(sel(TID_DRAFT_SCHEDULE_FEEDBACK)).isExisting()), {
      timeout: 10000,
      timeoutMsg: "关闭后反馈胶囊没有消失",
    });
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有定时任务入口" });
    await waitForTestIdByDom(TID_AUTOMATIONS_LIST, { timeoutMsg: "没有进入定时任务列表" });
    await browser.waitUntil(
      async () => (await automationCardTitles()).some((text) => text.includes(secondPrompt)),
      { timeout: 15000, timeoutMsg: "关闭胶囊不应删除任务，但列表没有第二张卡片" },
    );
  });
});

/** 读取某个 test id 元素的可见文本（语言无关的时间断言）。 */
async function readTestIdText(currentTestId: string): Promise<string> {
  return browser.execute((tid) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
      (item) => item.dataset.testid === tid,
    );
    return el?.textContent?.trim() ?? "";
  }, currentTestId);
}

/** 读取反馈胶囊 data-lifecycle（语言无关的状态断言）。 */
async function readFeedbackLifecycle(): Promise<string> {
  return browser.execute((tid) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
      (item) => item.dataset.testid === tid,
    );
    return el?.getAttribute("data-lifecycle") ?? "";
  }, TID_DRAFT_SCHEDULE_FEEDBACK);
}

/** 当前列表里所有定时任务卡片的文本（含标题）。 */
async function automationCardTitles(): Promise<string[]> {
  return browser.execute((cardTid) => {
    return Array.from(document.querySelectorAll<HTMLElement>("[data-testid]"))
      .filter((item) => item.dataset.testid === cardTid)
      .map((item) => item.textContent?.trim() ?? "");
  }, TID_AUTOMATION_CARD);
}
