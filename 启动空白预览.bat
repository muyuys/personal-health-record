@echo off
setlocal
python -X utf8 "%~dp0Tools\start_local.py" --empty
if errorlevel 1 pause
