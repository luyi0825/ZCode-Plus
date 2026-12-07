import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import { setDataBaseDir, ZCODE_SETTINGS_FILE_ENV } from "@zcode/services/node";
import { ZCODE_CREDENTIALS_FILE_ENV } from "@zcode/shared/credential-security";
import { resolveEarlyDataBaseDirPlan } from "./desktopDataBaseDirPlan.js";
import { isPlusDevPackagedRuntime, runtimeApplicationName } from "./desktopRuntimeEnv.js";

export function resolveBootstrapSettingsFile(homePath: string = homedir()): string {
  return join(homePath, ".zcode", "v2", "setting.json");
}

export function extractBootstrapDataBaseDir(rawValue: unknown): string | null {
  if (!rawValue || typeof rawValue !== "object") {
    return null;
  }

  const dataBaseDir = (rawValue as { dataBaseDir?: unknown }).dataBaseDir;
  if (typeof dataBaseDir !== "string") {
    return null;
  }

  const trimmed = dataBaseDir.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readBootstrapDataBaseDirFromDisk(
  settingsFile: string = resolveBootstrapSettingsFile(),
): string | null {
  if (!existsSync(settingsFile)) {
    return null;
  }

  try {
    const raw = readFileSync(settingsFile, "utf-8");
    return extractBootstrapDataBaseDir(JSON.parse(raw));
  } catch {
    return null;
  }
}

function resolvePlusDevUserDataDir(): string {
  // 早期 app.getPath("userData") 还没按产品身份 setPath，这里显式按身份拼 appData 下的目录，
  // 与 desktopRuntimeEnv 的 runtimeUserDataPath 同一套命名规则。
  return join(app.getPath("appData"), runtimeApplicationName);
}

export function applyEarlyDataBaseDirBootstrap(): string | null {
  // Bug 原因（评审 CR-01）：ZCODE_CREDENTIALS_FILE 是 Source Server Core 的进程装配，凭据路径解析
  // 会优先采用它。Desktop 从设置了该变量的 shell / launchctl 环境启动时，Main cipher、Host 凭据服务
  // 与 Agent 会整体改用外部指定的凭据库（例如 Server 自有库）。Desktop 不是该变量的合法来源，
  // 在任何凭据读写方创建、Host fork 之前删除一次，Main、Host 与 Agent 都只用 Desktop 数据根。
  delete process.env[ZCODE_CREDENTIALS_FILE_ENV];
  // 设置文件覆盖同样只允许 Desktop 身份决定；先清掉 shell 注入值，避免外部环境重定向生产设置。
  delete process.env[ZCODE_SETTINGS_FILE_ENV];
  const plan = resolveEarlyDataBaseDirPlan({
    plusDev: isPlusDevPackagedRuntime,
    // Bug 原因：app.getPath("appData") 在目录不存在时抛错（E2E 把 USERPROFILE 覆盖到全新
    // home 且 beforeSession 会重置该目录）。非 Plus Dev 身份在 plan 里提前返回、根本不用
    // 这个路径（见 resolveEarlyDataBaseDirPlan），此前无条件求值会让主模块加载期抛
    // "Failed to get 'appData' path"，窗口不创建，所有桌面 E2E 卡在 session 创建。
    // 改为仅 Plus Dev 身份求值，其余身份传空串，行为与原 plan 完全一致。
    plusDevUserDataDir: isPlusDevPackagedRuntime ? resolvePlusDevUserDataDir() : "",
    sharedSettingsFile: resolveBootstrapSettingsFile(),
    readDataBaseDir: readBootstrapDataBaseDirFromDisk,
  });
  if (plan.settingsFileOverride) {
    // Plus Dev：设置（含 dataBaseDir 全局开关）写在身份自己的 userData 下，
    // 绝不触碰所有身份共用的 ~/.zcode/v2/setting.json，否则会把正式版数据根一起切走。
    process.env[ZCODE_SETTINGS_FILE_ENV] = plan.settingsFileOverride;
  }
  if (plan.dataBaseDir) {
    // 启动早期就把 dataBaseDir 注入进来，避免 logger / crashReporter 先按默认 HOME 建目录，
    // 导致后续再切换到自定义目录时，日志和 crash dump 落在两套路径里。
    setDataBaseDir(plan.dataBaseDir);
  }
  return plan.dataBaseDir;
}
