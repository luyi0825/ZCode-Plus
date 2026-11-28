/**
 * 构建期开关：为真时安装包使用 Preview 身份，而后端环境仍由 `ZCODE_ENV` 单独决定。
 * 典型用法是 `ZCODE_ENV=production ZCODE_PREVIEW_IDENTITY=1`，得到一个连接生产后端、
 * 可与正式版并排安装的 `ZCode Preview`。
 */
export const ZCODE_PREVIEW_IDENTITY_ENV = "ZCODE_PREVIEW_IDENTITY";

const PRODUCTION_IDENTITY = Object.freeze({
  flavor: "production",
  appId: "dev.zcode.app",
  productName: "ZCode",
  linuxExecutableName: "zcode",
  linuxPackageName: "zcode",
  cuaHelperInstallVariant: null,
});

const PREVIEW_IDENTITY = Object.freeze({
  flavor: "preview",
  appId: "dev.zcode.app.preview",
  productName: "ZCode Preview",
  linuxExecutableName: "zcode-preview",
  linuxPackageName: "zcode-preview",
  cuaHelperInstallVariant: "preview",
});

// ZCode Plus：与正式版/Preview 均可并排安装的第三个身份（2026-11-28 新增）。
// appId、Linux 包名、Electron 数据目录全部独立，互不覆盖。
const PLUS_IDENTITY = Object.freeze({
  flavor: "plus",
  appId: "dev.zcode.app.plus",
  productName: "ZCode Plus",
  linuxExecutableName: "zcode-plus",
  linuxPackageName: "zcode-plus",
  cuaHelperInstallVariant: "plus",
});

// ZCode Plus Dev：Plus 系的日常开发自装身份（2026-11-28 新增）。
// 典型组合是 `ZCODE_PLUS_DEV_IDENTITY=1 ZCODE_ENV=test`：连接测试后端、产物名带 _TEST，
// 与正式 ZCode Plus 并存安装，开发调试不会污染正式版数据。
const PLUS_DEV_IDENTITY = Object.freeze({
  flavor: "plus-dev",
  appId: "dev.zcode.app.plus.dev",
  productName: "ZCode Plus Dev",
  linuxExecutableName: "zcode-plus-dev",
  linuxPackageName: "zcode-plus-dev",
  cuaHelperInstallVariant: "plus-dev",
});

export const desktopProductIdentities = Object.freeze({
  production: PRODUCTION_IDENTITY,
  preview: PREVIEW_IDENTITY,
  plus: PLUS_IDENTITY,
  "plus-dev": PLUS_DEV_IDENTITY,
});

function normalizeDesktopZCodeEnv(env) {
  return env.ZCODE_ENV?.trim().toLowerCase() === "production" ? "production" : "test";
}

/**
 * 构建期开关：为真时安装包使用 Plus 身份（ZCode Plus，独立并存）。
 * 与 `ZCODE_PREVIEW_IDENTITY` 互斥：两个身份开关同时为 1 时构建期直接失败，避免打出歧义包。
 */
export const ZCODE_PLUS_IDENTITY_ENV = "ZCODE_PLUS_IDENTITY";

/**
 * 构建期开关：为真时安装包使用 Plus Dev 身份（ZCode Plus Dev，连接测试后端的开发自装身份）。
 * 与 `ZCODE_PREVIEW_IDENTITY` / `ZCODE_PLUS_IDENTITY` 互斥：多个开关同时为 1 时构建期直接失败。
 */
export const ZCODE_PLUS_DEV_IDENTITY_ENV = "ZCODE_PLUS_DEV_IDENTITY";

/**
 * 开关只有一种开启拼写 `1`（`0` / 空 = 关闭），与 CI workflow 规则和 release 门的
 * `$ZCODE_PREVIEW_IDENTITY == "1"` 精确比较保持同一套语义。其它拼写在构建期直接失败，
 * 避免 `true` 之类在 YAML 路由层漏匹配、却在脚本层被当成开启，把 Preview 包打进生产验收目录。
 */
export function isPreviewIdentityRequested(env = process.env) {
  const value = env[ZCODE_PREVIEW_IDENTITY_ENV]?.trim() ?? "";
  if (value === "1") {
    return true;
  }
  if (value === "" || value === "0") {
    return false;
  }
  throw new Error(
    `invalid ${ZCODE_PREVIEW_IDENTITY_ENV}=${env[ZCODE_PREVIEW_IDENTITY_ENV]}; expected 1 or 0`,
  );
}

/** 与 isPreviewIdentityRequested 同一套拼写语义；非法值构建期失败。 */
export function isPlusIdentityRequested(env = process.env) {
  const value = env[ZCODE_PLUS_IDENTITY_ENV]?.trim() ?? "";
  if (value === "1") {
    return true;
  }
  if (value === "" || value === "0") {
    return false;
  }
  throw new Error(
    `invalid ${ZCODE_PLUS_IDENTITY_ENV}=${env[ZCODE_PLUS_IDENTITY_ENV]}; expected 1 or 0`,
  );
}

/** 与 isPlusIdentityRequested 同一套拼写语义；非法值构建期失败。 */
export function isPlusDevIdentityRequested(env = process.env) {
  const value = env[ZCODE_PLUS_DEV_IDENTITY_ENV]?.trim() ?? "";
  if (value === "1") {
    return true;
  }
  if (value === "" || value === "0") {
    return false;
  }
  throw new Error(
    `invalid ${ZCODE_PLUS_DEV_IDENTITY_ENV}=${env[ZCODE_PLUS_DEV_IDENTITY_ENV]}; expected 1 or 0`,
  );
}

/**
 * 产品身份（flavor）与后端环境（`ZCODE_ENV`）是两个轴：
 * - `ZCODE_ENV=test` 一律是 Preview，测试后端不能顶着正式 `ZCode` 身份覆盖用户的正式安装；
 * - `ZCODE_ENV=production` 默认是正式身份，显式 `ZCODE_PREVIEW_IDENTITY=1` 时改用 Preview 身份；
 * - `ZCODE_PLUS_IDENTITY=1` 改用 Plus 身份，与 Preview 请求互斥（同时为 1 构建期失败）；
 * - `ZCODE_PLUS_DEV_IDENTITY=1` 改用 Plus Dev 身份，与前两个开关互斥（同时为 1 构建期失败）。
 * 未知 `ZCODE_ENV` 继续按 test 处理，和共享层 normalizeZCodeEnv 的 fail-safe 默认值一致。
 */
export function resolveDesktopProductFlavor(env = process.env) {
  const plusRequested = isPlusIdentityRequested(env);
  const plusDevRequested = isPlusDevIdentityRequested(env);
  const previewRequested = isPreviewIdentityRequested(env);
  if (Number(plusRequested) + Number(plusDevRequested) + Number(previewRequested) > 1) {
    throw new Error(
      `${ZCODE_PREVIEW_IDENTITY_ENV}, ${ZCODE_PLUS_IDENTITY_ENV} and ${ZCODE_PLUS_DEV_IDENTITY_ENV} are mutually exclusive; set only one to 1`,
    );
  }
  if (plusRequested) {
    return "plus";
  }
  if (plusDevRequested) {
    return "plus-dev";
  }
  if (previewRequested) {
    return "preview";
  }
  return normalizeDesktopZCodeEnv(env) === "production" ? "production" : "preview";
}

export function resolveDesktopProductIdentity(env = process.env) {
  return desktopProductIdentities[resolveDesktopProductFlavor(env)];
}

/**
 * 产物文件名后缀标记的是后端环境而不是身份：`_TEST` 只出现在测试后端的安装包上。
 * 生产后端的 Preview 包靠 productName（`ZCode Preview-<version>-...`）与正式包区分。
 */
export function resolveDesktopArtifactSuffix(env = process.env) {
  return normalizeDesktopZCodeEnv(env) === "test" ? "_TEST" : "";
}

/**
 * 返回 Windows Shell 使用的 AppUserModelId。
 *
 * 打包态必须复用 electron-builder 的 appId，否则快捷方式里的 AUMID、开始菜单索引
 * 和运行中的 Electron 进程会被 Windows 视为三个不同的应用。开发态继续保留旧身份，
 * 避免本地调试快捷方式和正式/Preview 安装包互相污染。
 */
export function resolveWindowsAppUserModelIdForFlavor(flavor, runtime = { isPackaged: true }) {
  if (runtime.isPackaged === false) {
    return "cn.aminer.zcode";
  }
  return desktopProductIdentities[
    flavor === "preview" || flavor === "plus" || flavor === "plus-dev" ? flavor : "production"
  ].appId;
}

export function resolveWindowsAppUserModelId(env = process.env, runtime = { isPackaged: true }) {
  return resolveWindowsAppUserModelIdForFlavor(resolveDesktopProductFlavor(env), runtime);
}
