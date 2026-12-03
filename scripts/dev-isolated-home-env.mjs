// dev/源码运行统一注入独立 home：setting.json bootstrap、.zcode 数据根、cli/db、凭据、
// 遥测与 Electron home 全部落到 devHome，避免污染本机已安装 ZCode 的数据。
// 外部 ACP agent 子进程仍需真实 home 复用其登录态，故同时下发 ZCODE_REAL_HOME。
// 口径与优先级见 docs/dev-storage-isolation.md。
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const ZCODE_DEV_ISOLATED_HOME_ENV = "ZCODE_DEV_ISOLATED_HOME";
export const ZCODE_DEV_HOME_ENV = "ZCODE_DEV_HOME";
export const ZCODE_REAL_HOME_ENV = "ZCODE_REAL_HOME";

export function resolveDevIsolatedHomeEnv(env = process.env) {
  // 已隔离的进程树里不再二次计算，否则 realHome 会被误读成 devHome。
  if (env[ZCODE_DEV_ISOLATED_HOME_ENV]?.trim() === "1") {
    return {};
  }

  const realHome =
    env[ZCODE_REAL_HOME_ENV]?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  const devHome = env[ZCODE_DEV_HOME_ENV]?.trim() || join(realHome, ".zcode-dev-home");
  mkdirSync(devHome, { recursive: true });

  return {
    HOME: devHome,
    ...(process.platform === "win32" ? { USERPROFILE: devHome } : {}),
    ZCODE_DATA_BASE_DIR: devHome,
    ZCODE_DESKTOP_HOME_DIR: devHome,
    [ZCODE_REAL_HOME_ENV]: realHome,
    [ZCODE_DEV_ISOLATED_HOME_ENV]: "1",
  };
}
