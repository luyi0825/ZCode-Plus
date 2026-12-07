import { describe, expect, it } from "vitest";

import { resolveEarlyDataBaseDirPlan } from "@desktop/main/desktopDataBaseDirPlan.js";

const plusDevUserDataDir = "C:\\Users\\tester\\AppData\\Roaming\\ZCode Plus Dev";
const sharedSettingsFile = "C:\\Users\\tester\\.zcode\\v2\\setting.json";

describe("启动早期数据根与设置文件决策", () => {
  it("非 Plus Dev 身份只读共享 bootstrap 设置文件，不覆盖设置文件路径", () => {
    const plan = resolveEarlyDataBaseDirPlan({
      plusDev: false,
      plusDevUserDataDir,
      sharedSettingsFile,
      readDataBaseDir: (file) => (file === sharedSettingsFile ? "D:\\data\\production" : null),
    });

    expect(plan.dataBaseDir).toBe("D:\\data\\production");
    expect(plan.settingsFileOverride).toBeNull();
  });

  it("共享设置缺失时沿用默认 HOME 数据根", () => {
    const plan = resolveEarlyDataBaseDirPlan({
      plusDev: false,
      plusDevUserDataDir,
      sharedSettingsFile,
      readDataBaseDir: () => null,
    });

    expect(plan.dataBaseDir).toBeNull();
    expect(plan.settingsFileOverride).toBeNull();
  });

  it("Plus Dev 隔离设置文件到自己的 userData，默认数据根也在该目录下", () => {
    const read = (file: string) => {
      // 关键：即使共享文件里有 dataBaseDir，Plus Dev 也不得采用。
      return file === sharedSettingsFile ? "D:\\data\\production" : null;
    };
    const plan = resolveEarlyDataBaseDirPlan({
      plusDev: true,
      plusDevUserDataDir,
      sharedSettingsFile,
      readDataBaseDir: read,
    });

    expect(plan.settingsFileOverride).toBe(`${plusDevUserDataDir}\\setting.json`);
    expect(plan.dataBaseDir).toBe(`${plusDevUserDataDir}\\data`);
  });

  it("Plus Dev 自己的设置里改过数据目录时采用该值，设置文件仍指向自己", () => {
    const plan = resolveEarlyDataBaseDirPlan({
      plusDev: true,
      plusDevUserDataDir,
      sharedSettingsFile,
      readDataBaseDir: (file) =>
        file === `${plusDevUserDataDir}\\setting.json` ? "E:\\dev-data" : "D:\\data\\production",
    });

    expect(plan.dataBaseDir).toBe("E:\\dev-data");
    expect(plan.settingsFileOverride).toBe(`${plusDevUserDataDir}\\setting.json`);
  });
});
