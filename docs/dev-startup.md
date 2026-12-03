# dev 启动规范（2026-11-20 用户要求增补）

适用范围：所有 dev/源码运行的启动、重启与排障操作，包括 Agent 代为重启服务。
存储隔离的机制与 env 口径见 [dev 存储隔离](dev-storage-isolation.md)；本文规定**启动入口与操作禁令**。

## 唯一入口

| 场景                | 入口                                            | 说明                                                                 |
| ------------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| Web 全栈（默认）    | `pnpm dev:web`                                  | 经 `dev-isolated-home-run.mjs` 注入隔离 home；后端 3031 + 前端 5173  |
| 仅后端              | `pnpm dev:server`                               | 同一隔离包装；端口 3031                                              |
| 桌面                | `pnpm dev:desktop` / `dev:desktop:test|prod`    | `dev-desktop-env.mjs` 合并隔离 env                                   |
| Windows 双击        | `start-dev-web.bat`                             | 等价 `pnpm dev:web`，工具链 PATH 以脚本内 mise 安装路径为准          |

工具链：Node/pnpm 版本以 `mise.toml` 为准。shell PATH 缺失时按 `start-dev-web.bat` 的口径补
mise 安装路径（`…/mise/installs/node/<ver>`、`…/mise/installs/pnpm/<ver>`），不得改用系统杂散 node。

## 禁令

1. **不得启动或复用已安装 ZCode**：不运行安装目录（如 `D:\soft\zcode`）的可执行文件，
   不把已安装应用的进程当作 dev 服务，不杀/占用已安装应用的端口（默认 3030）。
2. **不得用真实 home 起 dev 服务**：禁止绕过隔离包装直接跑
   `pnpm --filter @zcode/server dev` / `pnpm --filter @zcode/web dev` 等裸入口，
   禁止把 `ZCODE_DATA_BASE_DIR`/`HOME` 指向已安装数据根。dev 与已安装应用共写同一
   sqlite/setting.json 会互相污染（2026-11-20 曾因此被用户纠正）。
3. **不得以"保留用户数据可见"为由绕过隔离**：dev home（默认 `~/.zcode-dev-home`）数据
   独立于已安装应用，dev 环境里项目/任务/连接需自行建立，这是设计预期而非缺陷；
   需要已安装数据时由用户自行在已安装应用操作，Agent 不混用两边。

## 重启流程（Agent 代操作时）

1. 先按命令行识别 dev 进程树（`entry-http.js`、`tsup --watch`（packages/server）、
   `vite`（packages/web）、`concurrently`、`dev-isolated-home-run.mjs`），**只杀 dev 进程**；
   已安装 ZCode、MiCO、编辑器语言服务等一律不动。
2. 用「唯一入口」detached 拉起（如 `Start-Process cmd /c pnpm dev:web`，日志重定向到
   仓库外，如 `C:\tmp\zcode-dev-web.log`），不依赖会话生命周期。
3. 验证：`Get-NetTCPConnection` 确认 3031/5173 监听；日志中 setting.json 写入路径必须
   落在 dev home（`.zcode-dev-home`），出现真实 `~/.zcode` 即视为起错，立即停止纠正。

## 端口约定

- 3031：dev 后端（`scripts/dev-server-run.mjs` 默认，`PORT` 可覆盖，vite 代理读同一 env）。
- 5173：dev 前端 vite。
- 3030：已安装 ZCode 默认端口，dev 不占用、不重启、不杀。
