#!/usr/bin/env bash
# Soft-ensure LAN HTTPS (Caddy → Next :3333).
# Soft-fail when SKIP_CADDY_ENSURE=1, binaries missing, or bind fails so Next still boots.
set -u

PORT="${RESEARCH_HTTPS_PORT:-443}"
RUN_SCRIPT="${CADDY_RUN_SCRIPT:-${HOME}/.grok/long-running-background-tasks/run_caddy_lan_https.sh}"
LOG_DIR="${HOME}/.grok/long-running-background-tasks"
LOG="${LOG_DIR}/caddy_ensure.log"
mkdir -p "$LOG_DIR"

log() { echo "[caddy-ensure] $(date -Is) $*" | tee -a "$LOG" >&2; }

if [[ "${SKIP_CADDY_ENSURE:-0}" == "1" ]]; then
  log "SKIP_CADDY_ENSURE=1 — not starting"
  exit 0
fi

probe="https://127.0.0.1:${PORT}/"
if curl -kfsS -o /dev/null --max-time 2 "$probe" 2>/dev/null; then
  log "already ready at ${probe}"
  exit 0
fi

if [[ ! -f "$RUN_SCRIPT" ]]; then
  log "missing $RUN_SCRIPT — run scripts/setup-lan-https.sh first; skip"
  exit 0
fi

if [[ ! -x "${CADDY_BIN:-$HOME/.local/bin/caddy}" ]]; then
  log "caddy binary missing — run scripts/setup-lan-https.sh first; skip"
  exit 0
fi

log "starting via $RUN_SCRIPT (port ${PORT})"
set +e
bash "$RUN_SCRIPT"
rc=$?
set -e
if [[ $rc -ne 0 ]]; then
  # Runner exits 1 when HTTPS probe fails because Next is not up yet; Caddy may still be running.
  if curl -kfsS -o /dev/null --max-time 2 "$probe" 2>/dev/null \
    || { [[ -f "${LOG_DIR}/caddy_lan_https.pid" ]] && kill -0 "$(tr -d ' \n' <"${LOG_DIR}/caddy_lan_https.pid")" 2>/dev/null; }; then
    log "Caddy process up (probe may wait for Next on :3333)"
    exit 0
  fi
  log "start exited ${rc} — app continues without HTTPS (try RESEARCH_HTTPS_PORT=8443 or setcap on caddy)"
  exit 0
fi

if curl -kfsS -o /dev/null --max-time 2 "$probe" 2>/dev/null; then
  log "ready at ${probe}"
else
  log "Caddy started; HTTPS probe pending until Next answers on :3333"
fi
exit 0
