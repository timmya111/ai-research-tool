#!/usr/bin/env bash
# Durable watcher: hydrate profiles when .data/*-deeds mirrors gain new docs.
set -euo pipefail
# Prefer explicit APP; else repo next to this script; else common host paths.
if [[ -z "${APP:-}" ]]; then
  if [[ -f "$(cd "$(dirname "$0")/.." && pwd)/scripts/watch-deed-hydrate.mjs" ]]; then
    APP="$(cd "$(dirname "$0")/.." && pwd)"
  elif [[ -f "$HOME/Dev/webDev/ai-research-tool/scripts/watch-deed-hydrate.mjs" ]]; then
    APP="$HOME/Dev/webDev/ai-research-tool"
  else
    echo "Set APP to the ai-research-tool repo root" >&2
    exit 1
  fi
fi
DIR="${DEED_HYDRATE_DIR:-$HOME/.grok/long-running-background-tasks}"
JOB=watch_deed_hydrate
PIDF="$DIR/${JOB}.pid"
LOG="$DIR/${JOB}.log"
STATUS="$DIR/${JOB}.status"
NODE_BIN="${NODE_BIN:-$(command -v node)}"
mkdir -p "$DIR"
cd "$APP"
if [[ ! -f "$APP/scripts/watch-deed-hydrate.mjs" ]]; then
  echo "missing $APP/scripts/watch-deed-hydrate.mjs" >&2
  exit 1
fi

if [[ -f "$PIDF" ]]; then
  old=$(tr -d ' \n' <"$PIDF" || true)
  if [[ -n "${old:-}" ]] && kill -0 "$old" 2>/dev/null; then
    echo "RUNNING pid=$old" | tee "$STATUS"
    exit 0
  fi
fi

: >"$LOG"
export PROFILES_BUSY_TIMEOUT_MS="${PROFILES_BUSY_TIMEOUT_MS:-120000}"
export DEED_HYDRATE_POLL_MS="${DEED_HYDRATE_POLL_MS:-120000}"
setsid nohup bash -c "
  export PATH=\"$(dirname "$NODE_BIN"):\$PATH\"
  export PROFILES_BUSY_TIMEOUT_MS=\"$PROFILES_BUSY_TIMEOUT_MS\"
  export DEED_HYDRATE_POLL_MS=\"$DEED_HYDRATE_POLL_MS\"
  cd \"$APP\"
  echo RUNNING > \"$STATUS\"
  echo \"\$(date -Iseconds) BEGIN watch-deed-hydrate\" | tee -a \"$LOG\"
  \"$NODE_BIN\" scripts/watch-deed-hydrate.mjs >>\"$LOG\" 2>&1
  ec=\$?
  echo \"\$(date -Iseconds) END exit=\$ec\" | tee -a \"$LOG\"
  echo FAILED > \"$STATUS\"
  rm -f \"$PIDF\"
" >/dev/null 2>&1 &
echo $! >"$PIDF"
echo "STARTED pid=$(cat "$PIDF") log=$LOG"
