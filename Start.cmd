@echo off
setlocal
cd /d "%~dp0"
set "RUN=node"
if exist "runtime\node.exe" set "RUN=%CD%\runtime\node.exe"
"%RUN%" server.mjs %*
if errorlevel 1 pause
