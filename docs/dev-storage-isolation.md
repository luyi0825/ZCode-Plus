# dev/源码运行的存储隔离（dev 独立 home）

## 目标与口径

dev/源码运行（`dev:web`、`dev:server`、`dev:desktop:*`、远控/remote-prod dev 入口、
`start-dev-web.bat`）不得读写本机已安装 ZCode 的默认数据。口径为 **dev 独立 home**：
dev 入口在拉起运行时之前注入一组独立 home 环境变量，使所有默认存储解析落到 dev home；
已安装 ZCode 的目录（真实 `~/.zcode`、其 `setting.json` 指向的数据根、Electron `ZCode` userData）
不被 dev 运行触碰。

## 环境变量与优先级

统一由 `scripts/dev-isolated-home-env.mjs` 的 `resolveDevIsolatedHomeEnv()` 计算并注入：

| 键                          | 值       | 用途                                                                                             |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `ZCODE_DEV_ISOLATED_HOME`   | `1`      | 标记本进程树已隔离；已为 `1` 时函数返回空对象，防止嵌套包装把 realHome 误读成 devHome            |
| `ZCODE_DEV_HOME`            | 可选覆盖 | 显式指定 dev home；缺省 `<realHome>/.zcode-dev-home`                                             |
| `HOME` / `USERPROFILE`(win) | devHome  | 让 `homedir()`、setting.json bootstrap、CLI 硬编码 `~/.zcode/...` 路径、AGENTS.md 全部落 devHome |
| `ZCODE_DATA_BASE_DIR`       | devHome  | services `getDataBaseDir()` 的 env 优先级层                                                      |
| `ZCODE_DESKTOP_HOME_DIR`    | devHome  | Electron `app.setPath("home")`（desktopRuntimeEnv）                                              |
| `ZCODE_REAL_HOME`           | realHome | 真实用户 home；供外部 ACP agent 子进程还原登录态目录（docs/acp-agent-backend.md §4.2）           |

realHome 解析优先级：`ZCODE_REAL_HOME` > `HOME` > `USERPROFILE` > `homedir()`。
注入时 `mkdirSync(devHome, { recursive: true })` 保证目录存在。

存储解析优先级不变（packages/services/src/paths.ts）：
`setDataBaseDir()` > `ZCODE_DATA_BASE_DIR` > `HOME`/`homedir()`。dev 下 setting.json bootstrap
读的是 devHome 内的 `setting.json`（初始不存在 → 回落到 env devHome），因此不会把已安装
setting.json 里的数据根（如自定义 D 盘目录）带进 dev。

## 入口清单

- `dev:web` / `dev:server`：经 `scripts/dev-isolated-home-run.mjs <command...>` 包装 spawn。
- `dev:desktop:test|prod|bytecode`：`scripts/dev-desktop-env.mjs` 的 run env 合并隔离 env。
- `dev:web-remote-control` 的 desktop 分支：`scripts/dev-web-remote-control-desktop.mjs`。
- `dev:desktop:remote-prod`：`scripts/dev-desktop-remote-prod.mjs`；其显式指定的生产
  remote-assets-cache 只读复用保留，业务数据仍隔离。
- `start-dev-web.bat`：不再设置指向已安装数据根的 `ZCODE_DATA_BASE_DIR`，隔离交给包装脚本。
- 纯前端 dev（`dev:docs`、`dev:web-share:*`、vite web）不写 ZCode 数据，不注入。

Electron userData 无需额外隔离：未打包 dev 的 app name 为 `ZCode Dev`
（desktopRuntimeEnv.runtimeApplicationName），userData 天然与已安装 `ZCode` 分离。

## 外部 ACP agent 的真实 home

隔离只针对 ZCode 自身存储。外部 ACP agent（qodercli 等）的凭据/配置在真实用户 home，
故 `createAcpClient` spawn 时用 `ZCODE_REAL_HOME` 还原 HOME/USERPROFILE(win)，注册表
`config.env` 仍最后覆盖。ACP 升级/安装命令同样使用该 home，避免外部 agent 把新版安装到
devHome 而注册命令仍指向真实 home 的旧二进制。非隔离运行（无该键）保持继承 env 不变。

## 验收场景

1. 隔离包装下启动运行时：`getDataBaseDir()`/`homedir()`/setting.json bootstrap 路径均等于 devHome；
   devHome/.zcode/v2 产生数据，真实 `~/.zcode` 与已安装数据根无新增写入。
2. 嵌套包装（已 `ZCODE_DEV_ISOLATED_HOME=1`）不二次改写 home。
3. ACP spawn/升级：隔离环境下子进程 HOME/USERPROFILE=realHome；无 `ZCODE_REAL_HOME` 时继承当前 HOME
   （adapters tests/acp/connection.test.ts）；qodercli update 更新真实 home 安装，不在 devHome 生成新版。
4. 门禁：`pnpm typecheck`、`pnpm lint`、CLI adapters 测试、`pnpm architecture:check --changed`。
