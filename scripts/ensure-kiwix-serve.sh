#!/usr/bin/env bash
# Idempotent: if kiwix-serve already answers on KIWIX_PORT, exit 0.
# Prefer native LR runner (~/.grok/.../run_kiwix_serve.sh), then Docker wikipedia-zim-serve.sh.
# Soft-fail (exit 0) when SKIP_KIWIX_ENSURE=1, runners missing, or ZIM absent so Next still boots.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${KIWIX_PORT:-8765}"
ORIGIN="${KIWIX_SERVE_ORIGIN:-${RESEARCH_KIWIX_ORIGIN:-http://127.0.0.1:${PORT}}}"
ORIGIN="${ORIGIN%/}"
NAME="${KIWIX_CONTAINER:-kiwix-wikipedia}"
NATIVE_RUN="${KIWIX_NATIVE_RUN_SCRIPT:-${HOME}/.grok/long-running-background-tasks/run_kiwix_serve.sh}"
DOCKER_RUN="${KIWIX_RUN_SCRIPT:-${ROOT}/scripts/wikipedia-zim-serve.sh}"
ZIM_DIR="${KIWIX_ZIM_DIR:-${ROOT}/.data/wikipedia}"
LOG_DIR="${KIWIX_LOG_DIR:-${HOME}/.grok/long-running-background-tasks}"
LOG="${LOG_DIR}/kiwix_ensure.log"

mkdir -p "$LOG_DIR"

log() {
  echo "[kiwix-ensure] $(date -Is) $*" | tee -a "$LOG" >&2
}

if [[ "${SKIP_KIWIX_ENSURE:-0}" == "1" ]]; then
  log "SKIP_KIWIX_ENSURE=1 — not starting"
  exit 0
fi

if curl -fsS -o /dev/null --max-time 2 "${ORIGIN}/" 2>/dev/null; then
  log "already ready at ${ORIGIN}/"
  exit 0
fi

# Prefer native kiwix-serve (setsid nohup) when the LR runner exists.
if [[ -f "$NATIVE_RUN" ]]; then
  log "starting via $NATIVE_RUN"
  set +e
  bash "$NATIVE_RUN"
  rc=$?
  set -e
  if curl -fsS -o /dev/null --max-time 3 "${ORIGIN}/" 2>/dev/null; then
    log "ready at ${ORIGIN}/"
    exit 0
  fi
  log "native start exited ${rc}; probe still failing — trying Docker fallback if available"
fi

# Container running but not healthy yet — wait briefly before restarting
if command -v docker >/dev/null 2>&1 && docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null | grep -q true; then
  log "container ${NAME} running; waiting for health…"
  for _ in $(seq 1 20); do
    if curl -fsS -o /dev/null --max-time 2 "${ORIGIN}/" 2>/dev/null; then
      log "ready at ${ORIGIN}/"
      exit 0
    fi
    sleep 1
  done
  log "container up but unhealthy — restarting"
fi

if ! command -v docker >/dev/null 2>&1; then
  log "docker not found and native probe failed — wiki offline"
  exit 0
fi

if [[ ! -f "$DOCKER_RUN" ]]; then
  log "missing Docker start script: $DOCKER_RUN"
  exit 0
fi

# No ZIM yet — skip quietly (fresh clone); /data page prompts download.
if ! ls "${ZIM_DIR}"/wikipedia_en_all_*.zim >/dev/null 2>&1; then
  log "no ZIM under ${ZIM_DIR} — open /data to download (mini recommended)"
  exit 0
fi

log "starting via $DOCKER_RUN"
set +e
bash "$DOCKER_RUN"
rc=$?
set -e
if [[ $rc -ne 0 ]]; then
  log "start script exited ${rc} — app continues without wiki"
  exit 0
fi

if curl -fsS -o /dev/null --max-time 2 "${ORIGIN}/" 2>/dev/null; then
  log "ready at ${ORIGIN}/"
else
  log "started but probe still failing — check docker logs ${NAME}"
fi
exit 0
