import { join } from "node:path";
import {
  TID_AGENT_BOT_MANAGE_OPEN,
  TID_AGENT_BOT_MANAGE_VIEW,
  TID_AGENT_BOT_NEW,
  TID_AGENT_BOT_NEW_GROUP,
  TID_AGENT_BOT_SIDEBAR_SECTION,
  TID_SETTINGS_AGENT_BOT_ENABLED,
} from "@zcode/shared/test-ids";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { sel } from "#e2e/helpers/selectors";

// Agent Bot 管理视图（docs/agent-bot-design.md §8.3，验收场景 12）：
// 「Bot 会话」组头的 sliders 图标是唯一入口；视图列出 Bot 与群聊两段，页头有新建入口，视图内不出现全局设置。
describe("Agent Bot 管理视图", () => {
  before(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
  });

  it("ABNAV01：侧栏 Bot 管理入口打开 Bot 管理视图，视图内没有全局设置", async () => {
    for (const theme of ["zai-light", "zai-dark"]) {
      for (const locale of ["zh-CN", "en-US"]) {
        await browser.execute(
          (theme, locale) => {
            const actions = (
              window as typeof window & {
                __testActions?: {
                  setTheme(value: string): void;
                  setLocale(value: string): void;
                };
              }
            ).__testActions;
            if (!actions) throw new Error("缺少界面测试入口");
            actions.setTheme(theme);
            actions.setLocale(locale);
          },
          theme,
          locale,
        );

        const section = $(sel(TID_AGENT_BOT_SIDEBAR_SECTION));
        await section.waitForDisplayed();
        const open = section.$(sel(TID_AGENT_BOT_MANAGE_OPEN));
        await open.waitForDisplayed();

        await open.click();
        await browser.waitUntil(async () => (await open.getAttribute("aria-pressed")) === "true");
        const view = $(sel(TID_AGENT_BOT_MANAGE_VIEW));
        await view.waitForDisplayed();

        // 页头的两个新建入口；窄屏下只显示图标，这里只断言按钮存在。
        expect(await view.$(sel(TID_AGENT_BOT_NEW)).isDisplayed()).toBe(true);
        expect(await view.$(sel(TID_AGENT_BOT_NEW_GROUP)).isDisplayed()).toBe(true);
        // 全局设置只在「设置 › Agent 能力 › Bot」，这个视图里不能出现功能总开关。
        expect(await view.$(sel(TID_SETTINGS_AGENT_BOT_ENABLED)).isExisting()).toBe(false);
        await browser.saveScreenshot(
          join(process.env.ZCODE_E2E_ARTIFACT_DIR!, `agent-bot-manage-${theme}-${locale}.png`),
        );

        // 顶部返回回到会话主视图（与任务状态、插件市场同款语义）。
        const back = $('[data-testid="desktop-top-nav-back"]');
        await back.waitForDisplayed();
        await back.click();
        await browser.waitUntil(async () => (await open.getAttribute("aria-pressed")) === "false");
        expect(await view.isDisplayed()).toBe(false);
      }
    }
  });
});
