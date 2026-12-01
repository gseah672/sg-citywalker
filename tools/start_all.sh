#!/bin/bash
# One step to use the app: starts the router and the page, then opens the page in the browser.
# macOS: double-click "SG Citywalker.command" in the repo folder. It runs this script.
# Stop both with Ctrl+C, or close the window.
# Usage (from anywhere in the repo): bash tools/start_all.sh
#   Another page port:        PORT=5175 bash tools/start_all.sh
#   Do not open the browser:  NO_OPEN=1 bash tools/start_all.sh
set -euo pipefail
. "$(dirname "$0")/lib.sh"

PORT=${PORT:-5173}
case "$PORT" in ''|*[!0-9]*) die "PORT must be a number." ;; esac
URL="http://localhost:$PORT"
LOG="$ENG/router.log"
VITE="$ROOT/app/node_modules/.bin/vite"

# Stops only what this script started. A router or page that already ran stays.
pids=""
stop_all() {
  trap - EXIT INT TERM HUP
  [ -n "$pids" ] && echo "Stopping..."
  for p in $pids; do kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap stop_all EXIT
trap 'exit 130' INT TERM HUP

[ -x "$VITE" ] || die "The page is not installed yet. Run step 4 of SETUP.md (tools/update_data.sh) first."

open_page() {
  [ -n "${NO_OPEN:-}" ] && return 0
  if [ "$(uname)" = Darwin ]; then open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 || true
  else echo "Open $URL in your browser."
  fi
}
# Our page answers with its title. Another program on the port does not.
page_up() { curl -s -m 2 "$URL/" 2>/dev/null | grep -q "SG Citywalker"; }

# 1. The router
if router_running; then
  echo "The router already runs. Using it."
else
  echo "Starting the router (about 10 s; log: engine/router.log)..."
  bash "$ROOT/tools/start_router.sh" > "$LOG" 2>&1 &
  rp=$!; pids="$pids $rp"
  n=0
  until router_running; do
    kill -0 "$rp" 2>/dev/null || { tail -n 15 "$LOG" >&2; die "The router stopped. See engine/router.log."; }
    n=$((n + 1)); [ "$n" -le 120 ] || die "The router did not start in 120 s. See engine/router.log."
    sleep 1
  done
  echo "Router ready."
fi

# 2. The page
if page_up; then
  echo "The page already runs at $URL. Opening it."
else
  (cd "$ROOT/app" && exec "$VITE" --port "$PORT" --clearScreen false) &
  vp=$!; pids="$pids $vp"
  n=0
  until page_up; do
    kill -0 "$vp" 2>/dev/null || die "The page did not start. See the message above. If the page already runs on another port, use that one (only one page can run per repo folder). If another program uses port $PORT, run: PORT=5175 bash tools/start_all.sh"
    n=$((n + 1)); [ "$n" -le 60 ] || die "The page did not start in 60 s."
    sleep 1
  done
fi
open_page

if [ -z "$pids" ]; then
  echo "Nothing new was started. You can close this window."
  exit 0
fi
echo
echo "SG Citywalker runs at $URL"
echo "To stop: press Ctrl+C, or close this window."
# Waits until a part stops by itself (or Ctrl+C). Then the trap stops the other part.
while :; do
  for p in $pids; do kill -0 "$p" 2>/dev/null || { echo "A part stopped (process $p)."; exit 1; }; done
  sleep 2
done
