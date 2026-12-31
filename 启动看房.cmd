@echo off
setlocal
cd /d "%~dp0"
if exist "E:\Dev\Node\node.exe" (
  "E:\Dev\Node\node.exe" tools\preview.js --open --house
) else (
  node tools\preview.js --open --house
)
if errorlevel 1 pause
