@echo off
setlocal enableextensions
title Lingmiao - Clean legacy claude-mem (thedotmack)

rem ============================================================
rem  Clean claude-mem@thedotmack leftovers.
rem  The memory service now ships inside the aib plugin. The legacy
rem  thedotmack worker keeps running from the old path and its
rem  uvx/python child processes spawn WITHOUT windowsHide, so a
rem  conhost black window keeps popping up on Windows.
rem  This script cleans it once and for all:
rem    1) kill the worker (and children) pointing at marketplaces\thedotmack
rem    2) unregister the thedotmack marketplace via the claude CLI
rem       (so Claude Code will not self-heal / re-clone it)
rem    3) remove the thedotmack marketplace dir and plugin cache
rem    4) self-check and report
rem  Idempotent: safe to re-run; only touches thedotmack, never the
rem  aib-bundled worker. Restart Claude Code afterwards (no reboot).
rem ============================================================

echo.
echo ============================================================
echo   Lingmiao - Clean legacy claude-mem (thedotmack)
echo ============================================================
echo.

set "MP_DIR=%USERPROFILE%\.claude\plugins\marketplaces\thedotmack"
set "CACHE_DIR=%USERPROFILE%\.claude\plugins\cache\thedotmack"
set "WORKER_PID=%USERPROFILE%\.claude-mem\worker.pid"
set "PS=powershell -NoProfile -ExecutionPolicy Bypass -Command"

rem ---------- 1) kill thedotmack worker + its child processes ----------
echo [1/4] Stopping legacy thedotmack worker processes...
%PS% "$t = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'marketplaces\\thedotmack' }; if (-not $t) { Write-Host '      no thedotmack worker found' } else { foreach ($w in $t) { Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $w.ProcessId } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('      killed child PID ' + $_.ProcessId) } catch {} }; try { Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('      killed worker PID ' + $w.ProcessId) } catch {} } }"
%PS% "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'chroma-mcp==0.2.6' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('      killed stray chroma PID ' + $_.ProcessId) } catch {} }"

if exist "%WORKER_PID%" (
  del /f /q "%WORKER_PID%" >nul 2>&1
  echo       cleared worker.pid ^(aib-bundled worker will respawn^)
)
echo.

rem give the OS a moment to release file handles before deleting dirs
ping -n 3 127.0.0.1 >nul 2>&1

rem ---------- 2) unregister marketplace via official CLI ----------
echo [2/4] Unregistering thedotmack marketplace and plugin...
where claude >nul 2>&1
if %errorlevel%==0 (
  call claude plugin uninstall claude-mem@thedotmack >nul 2>&1
  echo       uninstall claude-mem@thedotmack ^(done/not installed^)
  call claude plugin marketplace remove thedotmack
) else (
  echo       [WARN] 'claude' CLI not found in PATH - skipped official unregister.
  echo       Install Claude Code CLI first, or the marketplace may be re-cloned.
)
echo.

rem ---------- 3) delete dirs ----------
echo [3/4] Deleting thedotmack directory and cache...
if exist "%MP_DIR%" (
  rmdir /s /q "%MP_DIR%" >nul 2>&1
  if exist "%MP_DIR%" ( echo       [!] marketplace dir NOT deleted ^(still locked^) ) else ( echo       marketplace dir deleted )
) else ( echo       marketplace dir already absent )
if exist "%CACHE_DIR%" (
  rmdir /s /q "%CACHE_DIR%" >nul 2>&1
  if exist "%CACHE_DIR%" ( echo       [!] cache dir NOT deleted ) else ( echo       cache dir deleted )
) else ( echo       cache dir already absent )
echo.

rem ---------- 4) self-check ----------
echo [4/4] Self-check:
set "DIRTY=0"
if exist "%MP_DIR%"    ( echo       [x] marketplace dir still present & set "DIRTY=1" ) else ( echo       [ok] marketplace dir clean )
if exist "%CACHE_DIR%" ( echo       [x] cache dir still present & set "DIRTY=1" ) else ( echo       [ok] cache dir clean )

%PS% "$km = Join-Path $env:USERPROFILE '.claude\plugins\known_marketplaces.json'; if ((Test-Path $km) -and ((Get-Content $km -Raw) -match 'thedotmack')) { Write-Host '      [x] known_marketplaces.json still has thedotmack'; exit 1 } else { Write-Host '      [ok] CC marketplace registry clean (no self-heal)' }"
if errorlevel 1 set "DIRTY=1"

%PS% "if (Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'marketplaces\\thedotmack' }) { Write-Host '      [x] thedotmack worker still running'; exit 1 } else { Write-Host '      [ok] no thedotmack worker process' }"
if errorlevel 1 set "DIRTY=1"

echo.
echo ============================================================
if "%DIRTY%"=="0" (
  echo   DONE: thedotmack leftovers fully removed.
  echo   Please restart Claude Code ^(no reboot needed^).
) else (
  echo   NOTE: some leftovers remain. Close Claude Code and all
  echo   terminals, then re-run this script. If the marketplace dir
  echo   keeps reappearing, make sure the latest Lingmiao app is installed.
)
echo ============================================================
echo.
pause
endlocal
