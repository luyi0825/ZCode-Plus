import { join } from "node:path";
import {
  TID_SETTINGS_AGENT_BOT,
  TID_SETTINGS_AGENT_BOT_DATA_DIR,
  TID_SETTINGS_AGENT_BOT_ENABLED,
  TID_SETTINGS_AGENT_BOT_MEMORY_EVOLUTION,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@zcode/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { sel } from "#e2e/helpers/selectors";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// 设置页「Bot」分区（docs/agent-bot-design.md §8.3.1）：
// 位于「Agent 能力」组、紧随「子智能体」，页面承载功能总开关、记忆自动进化开关、进化模型、进化思考程度、进化频率、新建 Bot 使用的智能体与数据目录（只读）。
describe("设置页 Agent Bot 分区", () => {
  after(async () => {
    await clearAppData();
  });

  beforeEach(async () => {
    // 上一个用例可能停在设置页，先真实关闭遮挡层再进入本用例。
    const back = $(sel(TID_SETTINGS_BACK_BUTTON));
    if (await back.isDisplayed()) await back.click();
    await prepareV4ConversationE2E({ skipProvider: true });
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
  });

  it("ABSET01：「Bot」紧跟「子智能体」，页面出现总开关与数据目录", async () => {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15000 });
    await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });

    const groupSections = await browser.execute(() => {
      const group = document.querySelector(
        '[aria-labelledby="settings-sidebar-group-agentCapabilities"]',
      );
      if (!group) return null;
      return Array.from(group.querySelectorAll<HTMLElement>("[data-settings-section-nav]")).map(
        (item) => item.dataset.settingsSectionNav ?? "",
      );
    });
    expect(groupSections).not.toBeNull();
    const subagentsIndex = groupSections?.indexOf("subagents") ?? -1;
    expect(subagentsIndex).toBeGreaterThanOrEqual(0);
    expect(groupSections?.[subagentsIndex + 1]).toBe("agentBot");

    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "agentBot"), {
      timeout: 15000,
      timeoutMsg: "设置页没有出现「Bot」分区入口",
    });
    const content = $(sel(TID_SETTINGS_AGENT_BOT));
    await content.waitForDisplayed({ timeout: 15000 });
    // 三项内容：功能总开关、记忆自动进化开关、数据目录（只读）。进化模型、进化思考程度、进化频率与新建 Bot 使用的智能体是下拉框，这里不断言。
    expect(await content.$(sel(TID_SETTINGS_AGENT_BOT_ENABLED)).isDisplayed()).toBe(true);
    expect(await content.$(sel(TID_SETTINGS_AGENT_BOT_MEMORY_EVOLUTION)).isDisplayed()).toBe(true);
    expect(await content.$(sel(TID_SETTINGS_AGENT_BOT_DATA_DIR)).isExisting()).toBe(true);
    await browser.saveScreenshot(
      join(process.env.ZCODE_E2E_ARTIFACT_DIR!, "agent-bot-settings-page.png"),
    );
  });
});
