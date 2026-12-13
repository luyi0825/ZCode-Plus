import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS, SETTINGS_SECTION_GROUPS } from "@/settings/settingsPageConfig.js";
import { resolveSettingsSection } from "@/lib/settingsNavigation.js";

describe("settingsPageConfig", () => {
  it("「Bot」紧随「子智能体」，「插件市场」位于「Bot」之后、「插件」(已安装管理)之前", () => {
    // 2026-11-28 需求:插件市场入口从侧边栏移到设置导航「子智能体」下方。
    // 「插件市场」(商店主视图入口)与「插件」(已安装插件管理分区)是两个功能,顺序不可互换。
    // Agent Bot（docs/agent-bot-design.md §8.3.1）:「Bot」紧随「子智能体」，排在两者之间。
    const ids = SETTINGS_SECTIONS.map((section) => section.id);
    const subagentsIndex = ids.indexOf("subagents");
    const agentBotIndex = ids.indexOf("agentBot");
    const pluginStoreIndex = ids.indexOf("pluginStore");
    const pluginIndex = ids.indexOf("plugin");
    expect(subagentsIndex).toBeGreaterThanOrEqual(0);
    expect(agentBotIndex).toBe(subagentsIndex + 1);
    expect(pluginStoreIndex).toBe(agentBotIndex + 1);
    expect(pluginIndex).toBe(pluginStoreIndex + 1);
  });

  it("「插件市场」只在 Agent 能力组出现一次,且用独立 i18n key", () => {
    const agentCapabilities = SETTINGS_SECTION_GROUPS.find(
      (group) => group.id === "agentCapabilities",
    );
    const storeEntries = agentCapabilities?.sections.filter(
      (section) => section.id === "pluginStore",
    );
    expect(storeEntries).toHaveLength(1);
    expect(storeEntries?.[0]?.titleId).toBe("settings.pluginStore.title");
  });

  it("pluginStore 是可停留分区:旧 id 兼容归一化不影响它", () => {
    // 2026-11-28 需求澄清:插件市场与其他分区一致的左右结构,内嵌在设置页内容区,
    // 点击不退出设置层;因此它是合法可停留分区,不做归一化回落。
    expect(resolveSettingsSection("pluginStore")).toBe("pluginStore");
    expect(resolveSettingsSection("pluginStore", "modelProvider")).toBe("pluginStore");
  });
});
