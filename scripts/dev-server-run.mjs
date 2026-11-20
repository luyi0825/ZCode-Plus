// Bug 修复：原 dev 脚本用 `&&` 串联且 onSuccess 带单引号——Windows PowerShell 5.1
// 不认 `&&`，cmd.exe 不剥单引号，两种 script-shell 下都启动失败（bat 的 server 侧
// 因此起不来）。这里用 Node 直接串联 ensure 构建与 tsup watch，不依赖 shell 分隔符。
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, "../packages/server");

const ensure = spawnSync(
  process.execPath,
  [resolve(here, "build-windows-runtime-host.mjs"), "--if-windows", "--ensure"],
  { stdio: "inherit", cwd: serverRoot },
);
if (ensure.status !== 0) process.exit(ensure.status ?? 1);

const require = createRequire(resolve(serverRoot, "package.json"));
const tsupPkgPath = require.resolve("tsup/package.json");
const tsupBin = JSON.parse(readFileSync(tsupPkgPath, "utf8")).bin;
const tsupCli = resolve(dirname(tsupPkgPath), typeof tsupBin === "string" ? tsupBin : tsupBin.tsup);

// 端口分离：本机已安装的官网 ZCode 占用默认 3030，fork dev 链默认改用 3031，
// 两者可并存；PORT 显式覆盖时 server 与 vite 代理（读同一环境变量）保持一致。
const devPort = process.env.PORT?.trim() || "3031";

const child = spawn(
  process.execPath,
  [tsupCli, "--watch", "--onSuccess", "node dist/entry-http.js"],
  { stdio: "inherit", cwd: serverRoot, env: { ...process.env, PORT: devPort } },
);
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));