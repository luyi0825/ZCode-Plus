import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS, SETTINGS_SECTION_GROUPS } from "@/settings/settingsPageConfig.js";
import { resolveSettingsSection } from "@/lib/settingsNavigation.js";

describe("settingsPageConfig", () => {
  it("「插件市场」导航项位于「子智能体」下方、「插件」(已安装管理)之前", () => {
    // 2026-11-28 需求:插件市场入口从侧边栏移到设置导航「子智能体」下方。
    // 「插件市场」(商店主视图入口)与「插件」(已安装插件管理分区)是两个功能,顺序不可互换。
    const ids = SETTINGS_SECTIONS.map((section) => section.id);
    const subagentsIndex = ids.indexOf("subagents");
    const pluginStoreIndex = ids.indexOf("pluginStore");
    const pluginIndex = ids.indexOf("plugin");
    expect(subagentsIndex).toBeGreaterThanOrEqual(0);
    expect(pluginStoreIndex).toBe(subagentsIndex + 1);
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

  it("陈旧的 pluginStore 分区意图归一化回落,不会停留在无内容渲染的分区", () => {
    // 导航项点击即跳主视图;若持久化/意图里残留 pluginStore,解析时回落 general,避免白屏。
    expect(resolveSettingsSection("pluginStore")).toBe("general");
    expect(resolveSettingsSection("pluginStore", "modelProvider")).toBe("modelProvider");
  });
});
