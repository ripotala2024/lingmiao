@echo off
setlocal enableextensions
title Lingmiao - Fix memory service (bun cache / worker deps)

rem ============================================================
rem  Fix the claude-mem memory service when it fails to start with:
rem    - ENOENT reading ...\.bun\install\cache\zod@...\v3\index.cjs
rem    - sidebar "memory management" -> "program not found"
rem
rem  Root cause: bun's GLOBAL install cache got corrupted/partial, so
rem  the worker's node_modules links to a broken zod and crashes on
rem  require('zod/v3'). The plugin only auto-retries when `bun install`
rem  itself fails; a "successful" install over a broken cache is not
rem  self-healed. This script clears both so the next Claude Code
rem  launch reinstalls clean deps.
rem
rem  Idempotent. Restart Claude Code afterwards (no reboot needed).
rem ============================================================

echo.
echo ============================================================
echo   Lingmiao - Fix memory service deps
echo ============================================================
echo.

set "BUN_CACHE=%USERPROFILE%\.bun\install\cache"
set "AIB_ROOT=%USERPROFILE%\.claude\plugins\cache\lingmiaoai\aib"
set "PS=powershell -NoProfile -ExecutionPolicy Bypass -Command"

rem ---------- 0) check bun exists ----------
where bun >nul 2>&1
if not %errorlevel%==0 (
  echo [WARN] 'bun' not found in PATH.
  echo        Run Lingmiao app -^> environment init -^> "Bun runtime" first,
  echo        or: npm install -g bun
  echo.
)

rem ---------- 1) stop running worker so files unlock ----------
echo [1/4] Stopping claude-mem worker (so node_modules unlocks)...
%PS% "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'worker-service' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('      killed worker PID ' + $_.ProcessId) } catch {} }"
if exist "%USERPROFILE%\.claude-mem\worker.pid" del /f /q "%USERPROFILE%\.claude-mem\worker.pid" >nul 2>&1
ping -n 3 127.0.0.1 >nul 2>&1
echo.

rem ---------- 2) clear corrupted bun global cache ----------
echo [2/4] Clearing bun global install cache...
if exist "%BUN_CACHE%" (
  rmdir /s /q "%BUN_CACHE%" >nul 2>&1
  if exist "%BUN_CACHE%" ( echo       [!] cache NOT fully cleared ^(some files locked^) ) else ( echo       bun cache cleared )
) else (
  echo       bun cache already empty
)
echo.

rem ---------- 3) delete worker node_modules (all aib versions) ----------
echo [3/4] Removing worker node_modules under every aib version...
if exist "%AIB_ROOT%" (
  %PS% "$root = '%AIB_ROOT%'; $found = $false; Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | ForEach-Object { $nm = Join-Path $_.FullName 'mcp\claude-mem\node_modules'; if (Test-Path $nm) { $found = $true; try { Remove-Item -LiteralPath $nm -Recurse -Force -ErrorAction Stop; Write-Host ('      removed ' + $_.Name + '\...\node_modules') } catch { Write-Host ('      [!] failed to remove ' + $nm + ' : ' + $_.Exception.Message) } } }; if (-not $found) { Write-Host '      no worker node_modules found (nothing to clean)' }"
) else (
  echo       aib cache dir not found - is the plugin installed?
)
echo.

rem ---------- 4) done ----------
echo [4/4] Done.
echo.
echo ============================================================
echo   Next steps:
echo     1. Restart Claude Code.
echo     2. On first launch the Setup hook runs 'bun install' once
echo        (may take up to ~2 min) to rebuild worker dependencies.
echo     3. Then the memory service / sidebar should work.
echo ============================================================
echo.
pause
endlocal
