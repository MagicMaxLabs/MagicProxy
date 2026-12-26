@echo off
REM Double-click to install MagicProxy (registers the bundled Windows companion).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
echo.
pause
