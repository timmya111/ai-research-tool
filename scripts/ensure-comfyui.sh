#!/usr/bin/env bash
# Soft-ensure ComfyUI sidecar on COMFYUI_PORT (default 8188).
# Soft-fail when SKIP_COMFYUI_ENSURE=1 or setup missing so Next still boots.
set -u

PORT="${COMFYUI_PORT:-8188}"
ORIGIN="${COMFYUI_ORIGIN:-http://127.0.0.1:${PORT}}"
ORIGIN="${ORIGIN%/}"
RUN_SCRIPT="${COMFYUI_RUN_SCRIPT:-${HOME}/.grok/long-running-background-tasks/run_comfyui.sh}"
LOG_DIR="${HOME}/.grok/long-running-background-tasks"
LOG="${LOG_DIR}/comfyui_ensure.log"
mkdir -p "$LOG_DIR"

log() { echo "[comfyui-ensure] $(date -Is) $*" | tee -a "$LOG" >&2; }

if [[ "${SKIP_COMFYUI_ENSURE:-0}" == "1" ]]; then
  log "SKIP_COMFYUI_ENSURE=1 — not starting"
  exit 0
fi

if curl -fsS -o /dev/null --max-time 2 "${ORIGIN}/" 2>/dev/null; then
  log "already ready at ${ORIGIN}/"
  exit 0
fi

if [[ ! -f "$RUN_SCRIPT" ]]; then
  log "missing $RUN_SCRIPT — skip"
  exit 0
fi

log "starting via $RUN_SCRIPT"
set +e
bash "$RUN_SCRIPT"
rc=$?
set -e
if [[ $rc -ne 0 ]]; then
  log "start exited ${rc} — app continues without ComfyUI"
  exit 0
fi

if curl -fsS -o /dev/null --max-time 2 "${ORIGIN}/" 2>/dev/null; then
  log "ready at ${ORIGIN}/"
else
  log "started but not healthy yet"
fi
exit 0
