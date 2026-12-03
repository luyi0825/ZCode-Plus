// 通用 dev 启动包装：先注入独立 home（dev-isolated-home-env.mjs），再 spawn 目标命令；
// server / web / CLI 子进程继承隔离 env，已安装 ZCode 的数据目录不被触碰。
import { spawn } from "node:child_process";
import { resolveDevIsolatedHomeEnv } from "./dev-isolated-home-env.mjs";
import { withPinnedNodePath } from "./mise-toolchain-env.mjs";
import { quoteArgsForWindowsShell } from "./spawn-command.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("Usage: node scripts/dev-isolated-home-run.mjs <command> [args...]");
  process.exit(1);
}

const spawnArgs = process.platform === "win32" ? quoteArgsForWindowsShell(args) : args;
const child = spawn(command, spawnArgs, {
  env: withPinnedNodePath({ ...process.env, ...resolveDevIsolatedHomeEnv() }, process.execPath),
  stdio: "inherit",
  // Windows .cmd/.bat（pnpm.cmd、concurrently.cmd）需要 shell:true。
  shell: process.platform === "win32",
});
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  process.exit(signal ? 1 : (code ?? 1));
});
