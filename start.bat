@echo off
chcp 65001 >nul
title Stream Relay
cd /d "%~dp0"
set "NODE=node"
if exist "runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
"%NODE%" --version >nul 2>&1
if errorlevel 1 (
  echo Node.js fehlt. Bitte von https://nodejs.org installieren und erneut starten.
  echo Node.js is missing. Please install it from https://nodejs.org and start again.
  pause
  exit /b 1
)
set "FEHLT="
for %%f in (ffmpeg ffprobe mediamtx) do if not exist "bin\%%f.exe" set "FEHLT=1"
if defined FEHLT "%NODE%" scripts\setup.mjs
if errorlevel 1 (
  pause
  exit /b 1
)
"%NODE%" scripts\launch.mjs
if errorlevel 1 pause