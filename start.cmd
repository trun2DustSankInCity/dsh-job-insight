@echo off
setlocal
cd /d "%~dp0service"
set "PORT=8787"
set "CLIENT_DIST=%~dp0service\portal-dist"
where node >nul 2>nul
if %ERRORLEVEL%==0 (
  node index.js
) else (
  echo 未找到 Node.js。请通过 DSH 插件入口启动「职业洞察」，或安装 Node.js 22+ 后重试。
  pause
)
