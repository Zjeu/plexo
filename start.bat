@echo off
setlocal
cd /d "%~dp0"
title Plexo - build .exe

echo ============================================
echo   Plexo: build the Windows installer (.exe)
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [!] Node.js 22 or newer is required. Get it from https://nodejs.org
  pause
  exit /b 1
)

echo [1/3] Installing dependencies...
call npm ci
if errorlevel 1 goto :failed

echo.
echo [2/3] Building the app...
call npm run build
if errorlevel 1 goto :failed

echo.
echo [3/3] Packaging the installer...
call npx electron-builder --win --x64 --publish never
if errorlevel 1 goto :failed

echo.
echo Done. Your installer is in the "dist" folder:
dir /b dist\*.exe
start "" "%~dp0dist"
pause
exit /b 0

:failed
echo.
echo [!] The build failed. Scroll up to see why.
pause
exit /b 1
