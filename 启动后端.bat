@echo off
chcp 65001 >nul
cd /d "%~dp0backend"
if not exist node_modules (
  echo 第一次运行：正在安装依赖…
  call npm install
)
node server.mjs
pause
