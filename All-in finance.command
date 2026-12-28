#!/bin/zsh
# Double-click to open All-in finance on a Mac. Close this window when you are done.
cd "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
stop() { echo "$1"; read -k 1 "?Press any key to close."; exit 1; }
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; then
  open "https://nodejs.org/en/download"
  stop "All-in finance needs Node.js 22.18 or newer. Install it from the page that just opened, then open this again."
fi
if [ ! -d node_modules/hyperformula ] || [ ! -d node_modules/tesseract.js-core ]; then
  echo "Getting ready. This happens only the first time and needs internet…"
  npm ci --omit=dev --no-audit --no-fund || stop "It could not be prepared. Check the internet connection and open this again."
fi
node app/server.ts --open || stop "The app stopped."
