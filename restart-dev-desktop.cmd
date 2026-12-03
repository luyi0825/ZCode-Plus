@echo off
rem Quick restart for the ZCode dev desktop app.
rem   restart-dev-desktop.cmd          restart
rem   restart-dev-desktop.cmd stop     stop only
rem   restart-dev-desktop.cmd status   show state
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-dev-desktop.ps1" %*
exit /b %errorlevel%
