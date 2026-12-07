/**
 * 启动早期「数据根 + 设置文件」决策的纯函数。
 * 独立于 electron 与运行时环境，便于工程单测覆盖身份隔离规则；
 * 调用方（desktopDataBaseDirBootstrap）负责读取 env、注入 ZCODE_SETTINGS_FILE 与 setDataBaseDir。
 */
import { join } from "node:path";

export interface EarlyDataBaseDirPlanInput {
  /** 是否为 Plus Dev 身份（编译期 flavor=plus-dev 且已打包）。 */
  plusDev: boolean;
  /** Plus Dev 的 Electron userData 目录：设置文件与默认数据根都归属这里。 */
  plusDevUserDataDir: string;
  /** 所有身份共用的 bootstrap 设置文件（`~/.zcode/v2/setting.json`）。 */
  sharedSettingsFile: string;
  /** 读取指定设置文件的 dataBaseDir 字段；文件缺失或损坏返回 null。 */
  readDataBaseDir: (settingsFile: string) => string | null;
}

export interface EarlyDataBaseDirPlan {
  /** 启动早期要注入的数据根；null 表示沿用默认（HOME）。 */
  dataBaseDir: string | null;
  /** 非空时必须注入 ZCODE_SETTINGS_FILE，让设置读写按身份隔离。 */
  settingsFileOverride: string | null;
}

/**
 * Plus Dev 的设置文件放在自己的 userData 而不是数据根内：切换数据目录后设置仍在原处，
 * 且永不写入所有身份共用的 `~/.zcode/v2/setting.json`——那里的 dataBaseDir 是全局开关，
 * 一旦被开发实例改写，正式版下次启动会跟着切走数据根。
 */
export function resolveEarlyDataBaseDirPlan(
  input: EarlyDataBaseDirPlanInput,
): EarlyDataBaseDirPlan {
  if (!input.plusDev) {
    return {
      dataBaseDir: input.readDataBaseDir(input.sharedSettingsFile),
      settingsFileOverride: null,
    };
  }
  const settingsFile = join(input.plusDevUserDataDir, "setting.json");
  return {
    dataBaseDir: input.readDataBaseDir(settingsFile) ?? join(input.plusDevUserDataDir, "data"),
    settingsFileOverride: settingsFile,
  };
}
