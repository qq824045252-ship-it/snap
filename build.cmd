@echo off
rem nshsnap: package the Windows app and refresh dist\nshsnap-win64. Implementation: build.ps1.
rem (ASCII only: cmd.exe reads this file in the OEM code page.)
rem
rem   build.cmd              close running windows, package, refresh dist\nshsnap-win64 + zip
rem   build.cmd -NoClose     do not close them (the copy fails while the exe is in use)

setlocal
set "PSHost="
where pwsh >nul 2>nul && set "PSHost=pwsh"
if not defined PSHost set "PSHost=powershell"

"%PSHost%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0build.ps1" %*
exit /b %ERRORLEVEL%
