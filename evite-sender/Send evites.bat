@echo off
setlocal
title Evite sender
cd /d "%~dp0"

if not exist "%~dp0server.js" goto :notunzipped

where node >nul 2>nul
if errorlevel 1 if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul
if errorlevel 1 goto :nonode

echo.
echo   Getting the WhatsApp helper ready. The first time, this takes a minute or two.
echo.
set PUPPETEER_SKIP_DOWNLOAD=1
set PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=1
call npm install whatsapp-web.js@latest --no-audit --no-fund --ignore-scripts --loglevel=error
if errorlevel 1 goto :noupdate
goto :run

:noupdate
if not exist "node_modules\whatsapp-web.js\package.json" goto :noinstall
echo   Could not check for a newer WhatsApp helper. Using the one already here.

:run
node server.js %*
if errorlevel 1 pause
goto :eof

:notunzipped
echo.
echo   This file was started from inside the zip file.
echo   Right-click the zip file, choose Extract All, then open the new folder and start this file from there.
echo.
pause
goto :eof

:nonode
echo.
echo   The evite sender needs Node.js, a free program, installed once.
echo   Its download page is opening now. Download the version marked LTS and install it with the default choices.
echo   Then double-click this file again.
echo.
start "" "https://nodejs.org/en/download"
pause
goto :eof

:noinstall
echo.
echo   The WhatsApp helper could not be downloaded. Check the internet connection, then double-click this file again.
echo.
pause
goto :eof
