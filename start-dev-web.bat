@echo off
REM ============================================================
REM  ZCode Web 开发服务启动脚本
REM  后端 :3031（与官网 ZCode 的 3030 并存） + 前端 :5173
REM  用法: 双击或命令行运行此文件
REM ============================================================
set PATH=C:\Users\LuYi\AppData\Local\mise\installs\node\24.14.0;C:\Users\LuYi\AppData\Local\mise\installs\pnpm\10.33.2;%PATH%
set NODE_OPTIONS=
set NODE_ENV=development
set npm_config_script_shell=powershell.exe
REM 存储隔离由 scripts/dev-isolated-home-run.mjs 统一注入独立 dev home，
REM 这里不再指向已安装 ZCode 的数据目录，避免 dev 运行污染本机正式数据。
cd /d d:\workspace\ZCode
call pnpm.cmd dev:web
