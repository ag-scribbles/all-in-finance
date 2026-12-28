@echo off
rem Double-click to open All-in finance on Windows. Close this window when you are done.
cd /d "%~dp0"
node -e "const [a,b]=process.versions.node.split(String.fromCharCode(46)).map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)" 2>nul
if errorlevel 1 (
  start "" "https://nodejs.org/en/download"
  echo All-in finance needs Node.js 22.18 or newer. Install it from the page that just opened, then open this again.
  pause
  exit /b 1
)
if not exist node_modules\tesseract.js-core (
  echo Getting ready. This happens only the first time and needs internet...
  call npm ci --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo It could not be prepared. Check the internet connection and open this again.
    pause
    exit /b 1
  )
)
node app/server.ts --open
pause
