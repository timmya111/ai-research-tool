#!/usr/bin/env bash
# Start Cloudflare tunnel → Next http://127.0.0.1:3333 and record the public base URL.
#
# Static hostname: set CLOUDFLARE_TUNNEL_TOKEN (Zero Trust → Networks → Tunnels → token)
#   and configure a public hostname in the Cloudflare dashboard (e.g. profiles.example.com).
#   Optionally set CLOUDFLARE_PUBLIC_BASE=https://profiles.example.com so UI/API know the name.
#
# Rotating hostname: omit token → quick tunnel; URL scraped into public_base_url.txt.
set -euo pipefail

LR="${HOME}/.grok/long-running-background-tasks"
BIN="${CLOUDFLARED_BIN:-${HOME}/.local/bin/cloudflared}"
ORIGIN="${CLOUDFLARE_TUNNEL_ORIGIN:-http://127.0.0.1:3333}"
LOG="${LR}/cloudflared_gemini_tunnel.log"
PIDF="${LR}/cloudflared_gemini_tunnel.pid"
BASE_FILE="${LR}/cloudflare_public_base_url.txt"
MODE_FILE="${LR}/cloudflare_tunnel_mode.txt"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

mkdir -p "$LR"

# Soft-load token / public base from app .env.local when present
if [[ -f "${ROOT}/.env.local" ]]; then
  set -a
  # shellcheck disable=SC1091
  source <(grep -E '^(CLOUDFLARE_|RESEARCH_PUBLIC_)' "${ROOT}/.env.local" | sed 's/\r$//' || true)
  set +a
fi

if [[ ! -x "$BIN" ]]; then
  if command -v cloudflared >/dev/null 2>&1; then
    BIN="$(command -v cloudflared)"
  else
    echo "missing cloudflared at $BIN" >&2
    exit 1
  fi
fi

if [[ -f "$PIDF" ]]; then
  old="$(tr -d ' \n' <"$PIDF" 2>/dev/null || true)"
  if [[ -n "$old" ]] && kill -0 "$old" 2>/dev/null; then
    echo "already running pid=${old}" >&2
    exit 0
  fi
  rm -f "$PIDF"
fi

write_base() {
  local url="$1"
  local mode="$2"
  url="${url%/}"
  printf '%s\n' "$url" >"$BASE_FILE"
  printf '%s\n' "$mode" >"$MODE_FILE"
  echo "public_base=${url} mode=${mode}" >&2
}

TOKEN="${CLOUDFLARE_TUNNEL_TOKEN:-}"
PUBLIC_BASE="${CLOUDFLARE_PUBLIC_BASE:-${RESEARCH_PUBLIC_BASE:-}}"

if [[ -n "$TOKEN" ]]; then
  echo "mode=named-token origin=${ORIGIN}" >&2
  : >"$LOG"
  nohup "$BIN" tunnel run --token "$TOKEN" >>"$LOG" 2>&1 &
  echo $! >"$PIDF"
  disown || true
  if [[ -n "$PUBLIC_BASE" ]]; then
    write_base "$PUBLIC_BASE" "named-token"
  else
    write_base "https://(set CLOUDFLARE_PUBLIC_BASE to your static hostname)" "named-token"
  fi
  exit 0
fi

if [[ -f "${HOME}/.cloudflared/config.yml" ]] || [[ -f "${HOME}/.cloudflared/config.yaml" ]]; then
  echo "mode=named-config origin=${ORIGIN}" >&2
  : >"$LOG"
  nohup "$BIN" tunnel run >>"$LOG" 2>&1 &
  echo $! >"$PIDF"
  disown || true
  if [[ -n "$PUBLIC_BASE" ]]; then
    write_base "$PUBLIC_BASE" "named-config"
  else
    write_base "https://(configure hostname in Cloudflare DNS + set CLOUDFLARE_PUBLIC_BASE)" "named-config"
  fi
  exit 0
fi

echo "mode=quick-tunnel origin=${ORIGIN} (hostname rotates each start)" >&2
: >"$LOG"
nohup "$BIN" tunnel --url "$ORIGIN" >>"$LOG" 2>&1 &
echo $! >"$PIDF"
disown || true

# Wait briefly for trycloudflare Visit URL
url=""
for _ in $(seq 1 40); do
  sleep 0.5
  url="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG" 2>/dev/null | tail -1 || true)"
  if [[ -n "$url" ]]; then
    break
  fi
  if [[ -f "$PIDF" ]] && ! kill -0 "$(tr -d ' \n' <"$PIDF")" 2>/dev/null; then
    echo "quick tunnel exited early — see $LOG" >&2
    exit 1
  fi
done

if [[ -n "$url" ]]; then
  write_base "$url" "quick"
else
  write_base "" "quick-pending"
  echo "tunnel started but Visit URL not yet in log — check $LOG" >&2
fi
exit 0
