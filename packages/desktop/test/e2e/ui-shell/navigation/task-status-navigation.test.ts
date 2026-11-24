import { join } from "node:path";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// 任务状态扩展导航回归（docs/task-lifecycle/spec.md §4.1/§4.7）：
// 菜单可见、打开高亮、页面渲染、后退回到对话；插件市场入口不受影响。
describe("任务状态扩展导航", () => {
  before(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
  });

  it("TSNAV01：任务状态菜单可打开页面并后退，插件市场入口保持可用", async () => {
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
        const navigation = $('[data-testid="sidebar-primary-navigation"]');
        await navigation.waitForDisplayed();
        const taskStatus = navigation.$('[data-testid="task-status-sidebar-open"]');
        await taskStatus.waitForDisplayed();
        // 回归：原有插件市场入口仍在且可打开。
        const plugins = navigation.$('[data-testid="plugin-store-sidebar-open"]');
        expect(await plugins.isDisplayed()).toBe(true);

        await taskStatus.click();
        await browser.waitUntil(
          async () => (await taskStatus.getAttribute("aria-pressed")) === "true",
        );
        const page = $('[data-testid="task-status-page"]');
        await page.waitForDisplayed();
        await browser.saveScreenshot(
          join(process.env.ZCODE_E2E_ARTIFACT_DIR!, `task-status-${theme}-${locale}.png`),
        );

        // 后退回到对话主视图（与 plugin-store 同款语义）。
        const back = $('[data-testid="desktop-top-nav-back"]');
        await back.waitForDisplayed();
        await back.click();
        await browser.waitUntil(
          async () => (await taskStatus.getAttribute("aria-pressed")) === "false",
        );
        expect(await page.isDisplayed()).toBe(false);

        // 前进可回到任务状态页（spec §4.1 历史回放语义，CR F9 补断言）。
        const forward = $('[data-testid="desktop-top-nav-forward"]');
        await forward.waitForDisplayed();
        await forward.click();
        await browser.waitUntil(
          async () => (await taskStatus.getAttribute("aria-pressed")) === "true",
        );
        expect(await page.isDisplayed()).toBe(true);
        await back.click();
        await browser.waitUntil(
          async () => (await taskStatus.getAttribute("aria-pressed")) === "false",
        );

        // 回归：插件市场仍可打开并高亮。
        await plugins.click();
        await browser.waitUntil(
          async () => (await plugins.getAttribute("aria-pressed")) === "true",
        );
        expect(await taskStatus.getAttribute("aria-pressed")).toBe("false");
        await back.click();
        await browser.waitUntil(
          async () => (await plugins.getAttribute("aria-pressed")) === "false",
        );
      }
    }
  });
});
