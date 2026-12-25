#!/usr/bin/env bash
# Soft-ensure Cloudflare tunnel → Next :3333 for Gemini / external fetchers.
# Soft-fail when skipped or binary missing so `pnpm dev` still boots.
#
# Modes (first match wins):
#   1) CLOUDFLARE_TUNNEL_TOKEN  — named tunnel (static hostname from Cloudflare Zero Trust)
#   2) ~/.cloudflared/config.yml with a tunnel — named tunnel via local config
#   3) else quick tunnel — rotating https://*.trycloudflare.com (URL written to public_base file)
#
# Env:
#   SKIP_CLOUDFLARE_TUNNEL_ENSURE=1  — do not start
#   CLOUDFLARE_TUNNEL_TOKEN=…        — prefer static named tunnel
#   CLOUDFLARE_TUNNEL_ORIGIN=http://127.0.0.1:3333
#   CLOUDFLARE_PUBLIC_BASE=https://profiles.example.com  — optional override recorded for UI/API
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_SCRIPT="${CLOUDFLARE_TUNNEL_RUN_SCRIPT:-${HOME}/.grok/long-running-background-tasks/run_cloudflare_gemini_tunnel.sh}"
LOG_DIR="${HOME}/.grok/long-running-background-tasks"
LOG="${LOG_DIR}/cloudflare_tunnel_ensure.log"
mkdir -p "$LOG_DIR"

log() { echo "[cf-tunnel-ensure] $(date -Is) $*" | tee -a "$LOG" >&2; }

# Soft-load .env.local so CLOUDFLARE_TUNNEL_TOKEN works without exporting in the shell.
if [[ -f "${ROOT}/.env.local" ]]; then
  set -a
  # shellcheck disable=SC1091
  source <(grep -E '^(CLOUDFLARE_|SKIP_CLOUDFLARE_|RESEARCH_PUBLIC_)' "${ROOT}/.env.local" | sed 's/\r$//' || true)
  set +a
fi

if [[ "${SKIP_CLOUDFLARE_TUNNEL_ENSURE:-0}" == "1" ]]; then
  log "SKIP_CLOUDFLARE_TUNNEL_ENSURE=1 — not starting"
  exit 0
fi

if [[ ! -f "$RUN_SCRIPT" ]]; then
  # Prefer repo runner when LRBT copy is missing
  if [[ -f "${ROOT}/scripts/run-cloudflare-gemini-tunnel.sh" ]]; then
    RUN_SCRIPT="${ROOT}/scripts/run-cloudflare-gemini-tunnel.sh"
  else
    log "missing $RUN_SCRIPT — skip"
    exit 0
  fi
fi

BIN="${CLOUDFLARED_BIN:-${HOME}/.local/bin/cloudflared}"
if [[ ! -x "$BIN" ]]; then
  if command -v cloudflared >/dev/null 2>&1; then
    BIN="$(command -v cloudflared)"
  else
    log "cloudflared binary missing — skip (install to ~/.local/bin/cloudflared)"
    exit 0
  fi
fi

PIDF="${LOG_DIR}/cloudflared_gemini_tunnel.pid"
if [[ -f "$PIDF" ]]; then
  old="$(tr -d ' \n' <"$PIDF" 2>/dev/null || true)"
  if [[ -n "$old" ]] && kill -0 "$old" 2>/dev/null; then
    log "already running pid=${old}"
    exit 0
  fi
fi

log "starting via $RUN_SCRIPT"
set +e
bash "$RUN_SCRIPT"
rc=$?
set -e
if [[ $rc -ne 0 ]]; then
  if [[ -f "$PIDF" ]] && kill -0 "$(tr -d ' \n' <"$PIDF")" 2>/dev/null; then
    log "tunnel process up (ensure exit ${rc})"
    exit 0
  fi
  log "start exited ${rc} — app continues without public tunnel"
  exit 0
fi

log "tunnel ensure finished"
exit 0
