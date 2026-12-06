@echo off
REM Agent Pi - double-click to start.
REM This opens a terminal agent, not a windowed app. For the GUI, build the
REM installer in desktop\ (see docs\DESKTOP.md).
REM
REM ASCII only: a .cmd file is read in the console codepage, where a UTF-8
REM em dash arrives as mojibake.

cd /d "%~dp0"

REM Its own repository is what it reads and rewrites.
set "AGENT_PI_SELF_ROOT=%~dp0"
if "%AGENT_PI_SELF_ROOT:~-1%"=="\" set "AGENT_PI_SELF_ROOT=%AGENT_PI_SELF_ROOT:~0,-1%"

REM Autonomy: none ^| own ^| all. See CHARTER.md.
if not defined AGENT_PI_SELF_COMMIT set "AGENT_PI_SELF_COMMIT=own"

where pi >nul 2>nul
if errorlevel 1 (
  echo Pi is not installed yet. Run this first:
  echo   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
  pause
  exit /b 1
)

echo Starting Agent Pi  [autonomy: %AGENT_PI_SELF_COMMIT%]
echo   /pi-status  what it is    ^|  /soul /heart  who it is
echo   /diary      how it has changed itself
echo.
pi %*
