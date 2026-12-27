@echo off
setlocal
python -X utf8 "%~dp0Tools\start_local.py"
if errorlevel 1 pause
