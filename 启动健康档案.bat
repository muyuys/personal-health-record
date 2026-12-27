@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title 健康档案 · 本机服务
if not defined HEALTH_CONFIG if not defined HEALTH_DB_PATH if exist "%~dp0config\local.toml" set "HEALTH_CONFIG=%~dp0config\local.toml"
rem HEALTH_CONFIG 从调用者环境继承，并相对于调用者的工作目录解析。
rem 使用脚本的绝对位置，避免切换目录后把相对配置或测试库指向别处。
rem 默认通过本机 Magpie 转发；已设置的环境变量优先。
if not defined HEALTH_AI_URL set "HEALTH_AI_URL=http://127.0.0.1:3425/v1/chat/completions"
if not defined HEALTH_AI_MODEL set "HEALTH_AI_MODEL=workbuddy/glm-5.3-flash"
rem 服务就绪后再开浏览器，避免打开一个「无法访问」的白页
if not defined PORT set "PORT=8765"
if "%~1"=="" start /b "" cmd /c "timeout /t 3 >nul && start http://127.0.0.1:%PORT%/"
if exist "%~dp0server\.venv\Scripts\python.exe" (
  "%~dp0server\.venv\Scripts\python.exe" "%~dp0server\health_server.py" %*
) else (
  python "%~dp0server\health_server.py" %*
)
set "HEALTH_EXIT=%ERRORLEVEL%"
echo.
echo   服务已停止。关掉这个窗口即可。
pause
exit /b %HEALTH_EXIT%
