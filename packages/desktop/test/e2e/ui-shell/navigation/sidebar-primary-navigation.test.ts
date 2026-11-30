import { join } from "node:path";
import { TID_AUTOMATIONS_OPEN, TID_TASK_NEW_BUTTON } from "@zcode/shared/test-ids";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

describe("桌面侧栏主导航", () => {
  before(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
  });

  // 2026-11-28：侧边栏「插件市场」按钮移除，插件市场统一经设置页「插件」分区进入
  // （docs/plugin-capabilities-settings.md 验收 2）；本用例只保留自动化入口的导航语义。
  // 2026-11-30：侧栏整行「新建任务」按钮移除，入口收敛为顶部浮层右侧图标
  // （docs/ui/workspace-sidebar-navigation.md）。
  it("SNAV01：桌面保留自动化入口及导航，新建任务只在顶部浮层，插件市场不再有侧栏直达按钮", async () => {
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
        const automation = navigation.$(`[data-testid="${TID_AUTOMATIONS_OPEN}"]`);
        await automation.waitForDisplayed();
        // 新建任务入口不在侧栏导航区，收敛到顶部浮层右侧图标。
        expect(
          await navigation.$(`[data-testid="${TID_TASK_NEW_BUTTON}"]`).isExisting(),
        ).toBe(false);
        const overlayNewTask = $(`[data-testid="${TID_TASK_NEW_BUTTON}"]`);
        await overlayNewTask.waitForDisplayed();
        expect(
          await navigation.$('[data-testid="plugin-store-sidebar-open"]').isExisting(),
        ).toBe(false);
        await automation.click();
        await browser.waitUntil(
          async () => (await automation.getAttribute("aria-pressed")) === "true",
        );
        // 主视图入口选中互斥：切到任务状态后自动化选中态清除。
        const taskStatus = navigation.$('[data-testid="task-status-sidebar-open"]');
        await taskStatus.click();
        await browser.waitUntil(
          async () => (await taskStatus.getAttribute("aria-pressed")) === "true",
        );
        expect(await automation.getAttribute("aria-pressed")).toBe("false");
        await browser.saveScreenshot(
          join(process.env.ZCODE_E2E_ARTIFACT_DIR!, `sidebar-navigation-${theme}-${locale}.png`),
        );
      }
    }
  });
});
