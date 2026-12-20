@echo off
chcp 65001 >nul
rem 定位到本脚本所在目录（项目根），不写死绝对路径
cd /d "%~dp0"

rem 清掉某些终端可能注入的环境变量，避免 Electron 被当普通 Node 跑、或子进程环境被污染
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "CODEBUDDY_SAFE_DELETE_BULK_GUARD="
set "CODEBUDDY_SAFE_DELETE_SANDBOX="

rem 先编译再启动，保证改完代码一点就是最新的
call npm run build
if errorlevel 1 (
  echo [LaunchDeck] compile failed, see output above
  pause
  exit /b 1
)

start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0"
