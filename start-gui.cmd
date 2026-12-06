@echo off
REM Agent Pi - launch the desktop GUI.
REM Double-click this, or right-click -> Send to -> Desktop to make a shortcut.
REM
REM The exe cannot live here: it needs its 40+ DLLs and resources\ beside it.
REM This finds it, wherever the build put it.

setlocal
set "HERE=%~dp0"
set "APP=%HERE%dist\win-unpacked\Agent Pi.exe"

if exist "%APP%" goto run

REM Fall back to an installed copy.
set "APP=%LOCALAPPDATA%\Programs\Agent Pi\Agent Pi.exe"
if exist "%APP%" goto run

echo Agent Pi is not built yet.
echo.
echo Build it with:
echo   cd desktop
echo   npm.cmd run dist
echo.
pause
exit /b 1

:run
REM start "" detaches, so no console window lingers behind the app.
start "" "%APP%"
exit /b 0
