@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH. Please install Node.js 22+ from https://nodejs.org/ first.
  pause
  exit /b 1
)
if not exist "node_modules\three" (
  echo Installing three dependency...
  call npm ci --ignore-scripts
  if errorlevel 1 (
    echo [ERROR] npm ci failed. Check network connection.
    pause
    exit /b 1
  )
)
echo Starting Room Canvas on http://127.0.0.1:4181/ (floor 1) and http://127.0.0.1:4182/ (floor 2)
start "Room Canvas Floor 1 4181" cmd /k "set PORT=4181&& node server.mjs --studio"
start "Room Canvas Floor 2 4182" cmd /k "set PORT=4182&& node server.mjs --floor2 --studio"
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:4181/"
endlocal
