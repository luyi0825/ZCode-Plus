# ZCode 项目跨会话记忆

## 运行环境

- Node.js / pnpm 不在系统 PATH 中，通过 mise 安装：
  - Node: `%LOCALAPPDATA%\mise\installs\node\24.14.0\node.exe`
  - pnpm: `%LOCALAPPDATA%\mise\installs\pnpm\10.33.2\pnpm.cmd`
  - mise shims 不可直接使用（`mise` 主程序不在 PATH），需用 installs 下的真实路径。
- IDE (JetBrains CodeBuddy 插件) 注入 `NODE_OPTIONS=--require node-language-shim.cjs`，其中 safe-delete shim 会拦截 `fs.unlink`/`fs.rm`，破坏 tsup/vite 的临时文件清理。启动 dev 服务前必须清除 `NODE_OPTIONS`。
- Windows cmd 不识别单引号，pnpm 脚本中使用单引号（如 `tsup --onSuccess 'node dist/entry-http.js'`）会失败。需设置 `npm_config_script_shell=powershell.exe`。
- 用户数据目录为 `D:\soft-data\zcode`（桌面应用 settings 中 `dataBaseDir` 配置），启动 web dev server 时必须设 `ZCODE_DATA_BASE_DIR=D:\soft-data\zcode`，否则 server 默认读 `C:\Users\LuYi\.zcode` 导致 session 不可见。`setting.json` 始终写在 homedir（设计行为）。
- 启动 dev:web 的推荐方式：双击或命令行运行 `d:\workspace\ZCode\start-dev-web.bat`，内含全部环境修正（PATH、NODE_OPTIONS 清除、script-shell、ZCODE_DATA_BASE_DIR 写死）。

## 开发命令

| 用途 | 命令 |
|------|------|
| Web 开发（后端 + 前端） | `pnpm dev:web` → :3030 + :5173 |
| 仅后端 | `pnpm dev:server` → :3030 |
| 桌面应用 | `pnpm dev:desktop` |
| CLI 源码开发 | `pnpm --filter @zcode/cli dev` |
| 类型检查 | `pnpm typecheck` |
| Lint | `pnpm lint` / `pnpm lint:fix` |
| 工作区新鲜度检查 | `node scripts/check-workspace-freshness.mjs` |
