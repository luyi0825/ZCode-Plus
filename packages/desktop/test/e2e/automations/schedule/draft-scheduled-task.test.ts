import {
  TID_AUTOMATION_CARD,
  TID_AUTOMATIONS_LIST,
  TID_AUTOMATIONS_OPEN,
  TID_DRAFT_SCHEDULE_BUTTON,
  TID_DRAFT_SCHEDULE_CONFIRM,
  TID_DRAFT_SCHEDULE_DATETIME_INPUT,
  TID_V4_COMPOSER_INPUT,
} from "@zcode/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { sel } from "#e2e/helpers/selectors";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";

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
});
