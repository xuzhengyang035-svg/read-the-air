@echo off
cd /d "%~dp0backend"
if not exist node_modules (
  echo First run: installing dependencies...
  call npm install
)
node server.mjs
pause
