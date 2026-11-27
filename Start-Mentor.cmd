@echo off
title CODE HERO Mentor
cd /d "%~dp0mentor"
rem VS Code sometimes sets this, and it stops Electron from opening a window.
set "ELECTRON_RUN_AS_NODE="
if not exist "node_modules\electron\dist\electron.exe" (
  echo First run: installing the floating window app. This downloads about 100 MB, one time only...
  call npm install
)
start "" "node_modules\electron\dist\electron.exe" .
