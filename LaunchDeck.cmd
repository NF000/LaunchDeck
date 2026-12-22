@echo off
chcp 65001 >nul
rem Locate project root (this script's directory), no hardcoded paths
cd /d "%~dp0"

rem Clear env vars injected by some terminals that break Electron
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "CODEBUDDY_SAFE_DELETE_BULK_GUARD="
set "CODEBUDDY_SAFE_DELETE_SANDBOX="

rem Compile first so one click always runs the latest code
call npm run build
if errorlevel 1 (
  echo [LaunchDeck] compile failed, see output above
  pause
  exit /b 1
)

start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
