@echo off
rem nshsnap native app: incremental build + launch. Implementation: run.ps1.
rem (ASCII only: cmd.exe reads this file in the OEM code page.)
rem
rem   run.cmd                  build only what changed, then open the window
rem   run.cmd -Force           rebuild host exe and UI bundle unconditionally
rem   run.cmd -NoBuild         launch what is already built
rem   run.cmd -Close           close running windows first
rem   run.cmd -Trace           host prints per-frame timings
rem   run.cmd -WindowSize 1440x900

setlocal
set "PSHost="
where pwsh >nul 2>nul && set "PSHost=pwsh"
if not defined PSHost set "PSHost=powershell"

"%PSHost%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" %*
exit /b %ERRORLEVEL%
