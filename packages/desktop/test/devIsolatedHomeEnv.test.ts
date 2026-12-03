import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDevIsolatedHomeEnv } from "../../../scripts/dev-isolated-home-env.mjs";

const createdDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("dev 独立 home 注入（docs/dev-storage-isolation.md）", () => {
  it("默认 devHome=realHome/.zcode-dev-home，覆盖全部存储 home 键并建目录", () => {
    const realHome = tempDir("zcode-real-home-");
    const env = resolveDevIsolatedHomeEnv({ HOME: realHome });
    const devHome = join(realHome, ".zcode-dev-home");
    expect(env.HOME).toBe(devHome);
    expect(env.ZCODE_DATA_BASE_DIR).toBe(devHome);
    expect(env.ZCODE_DESKTOP_HOME_DIR).toBe(devHome);
    expect(env.ZCODE_REAL_HOME).toBe(realHome);
    expect(env.ZCODE_DEV_ISOLATED_HOME).toBe("1");
    expect(existsSync(devHome)).toBe(true);
    if (process.platform === "win32") {
      expect(env.USERPROFILE).toBe(devHome);
    } else {
      expect(env.USERPROFILE).toBeUndefined();
    }
  });

  it("ZCODE_DEV_HOME 显式覆盖 devHome，realHome 仍保留", () => {
    const realHome = tempDir("zcode-real-home-");
    const devHome = tempDir("zcode-dev-home-");
    const env = resolveDevIsolatedHomeEnv({ HOME: realHome, ZCODE_DEV_HOME: devHome });
    expect(env.HOME).toBe(devHome);
    expect(env.ZCODE_REAL_HOME).toBe(realHome);
  });

  it("已隔离进程树不二次注入，避免 realHome 被误读成 devHome", () => {
    const devHome = tempDir("zcode-dev-home-");
    expect(resolveDevIsolatedHomeEnv({ ZCODE_DEV_ISOLATED_HOME: "1", HOME: devHome })).toEqual({});
  });

  it("realHome 优先级：ZCODE_REAL_HOME > HOME > USERPROFILE", () => {
    const devHome = tempDir("zcode-dev-home-");
    expect(
      resolveDevIsolatedHomeEnv({
        ZCODE_REAL_HOME: "/explicit-real",
        HOME: "/home",
        USERPROFILE: "/profile",
        ZCODE_DEV_HOME: devHome,
      }).ZCODE_REAL_HOME,
    ).toBe("/explicit-real");
    expect(
      resolveDevIsolatedHomeEnv({ HOME: "/home", USERPROFILE: "/profile", ZCODE_DEV_HOME: devHome })
        .ZCODE_REAL_HOME,
    ).toBe("/home");
    expect(
      resolveDevIsolatedHomeEnv({ USERPROFILE: "/profile", ZCODE_DEV_HOME: devHome })
        .ZCODE_REAL_HOME,
    ).toBe("/profile");
  });
});
