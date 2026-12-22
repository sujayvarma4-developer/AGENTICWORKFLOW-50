@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is needed. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
if not exist node_modules call npm install --no-fund
call npm start
pause
