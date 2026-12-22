@echo off
setlocal
cd /d "%~dp0"
set "RUN=node"
if exist "runtime\node.exe" set "RUN=%CD%\runtime\node.exe"
"%RUN%" --input-type=module -e "import {ips} from './server.mjs'; console.log(ips().join('\n'))"
set /p "LAN=Type the Windows Wi-Fi IPv4 address listed above: "
set "MINUTES_LAN=%LAN%"
call Start.cmd
