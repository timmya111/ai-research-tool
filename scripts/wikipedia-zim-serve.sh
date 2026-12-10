#!/usr/bin/env bash
# Serve a local English Wikipedia ZIM via Docker ghcr.io/kiwix/kiwix-serve.
# Soft-friendly: exits non-zero only when Docker/ZIM truly cannot start (callers may soft-fail).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ZIM_DIR="${KIWIX_ZIM_DIR:-${ROOT}/.data/wikipedia}"
PORT="${KIWIX_PORT:-8765}"
LOG_DIR="${KIWIX_LOG_DIR:-${ZIM_DIR}}"
PID_FILE="${LOG_DIR}/kiwix_serve.pid"
LOG="${LOG_DIR}/kiwix_serve.log"
IMAGE="${KIWIX_IMAGE:-ghcr.io/kiwix/kiwix-serve:latest}"
NAME="${KIWIX_CONTAINER:-kiwix-wikipedia}"

mkdir -p "$ZIM_DIR" "$LOG_DIR"

pick_zim() {
  # Prefer stable symlinks in order: preferred variant → maxi → nopic → mini → any dated file.
  local preferred="${KIWIX_ZIM_NAME:-}"
  if [[ -n "$preferred" ]]; then
    if [[ -L "${ZIM_DIR}/${preferred}" || -f "${ZIM_DIR}/${preferred}" ]]; then
      echo "$preferred"
      return
    fi
  fi
  for name in \
    wikipedia_en_all_maxi.zim \
    wikipedia_en_all_nopic.zim \
    wikipedia_en_all_mini.zim
  do
    if [[ -L "${ZIM_DIR}/${name}" || -f "${ZIM_DIR}/${name}" ]]; then
      echo "$name"
      return
    fi
  done
  # Fall back to newest matching dated ZIM (complete-looking files preferred by size order below).
  local candidate
  candidate="$(ls -1t "${ZIM_DIR}"/wikipedia_en_all_*.zim 2>/dev/null | head -1 || true)"
  if [[ -n "${candidate:-}" ]]; then
    basename "$candidate"
    return
  fi
  echo "[kiwix] no ZIM found under ${ZIM_DIR}" | tee -a "$LOG" >&2
  echo "[kiwix] Download one from the /data page or: pnpm wikipedia:download" | tee -a "$LOG" >&2
  exit 2
}

ZIM_NAME="$(pick_zim)"
echo "[kiwix] $(date -Is) starting ${IMAGE} ${ZIM_NAME} on :${PORT}" | tee -a "$LOG"

docker rm -f "$NAME" >/dev/null 2>&1 || true
if [[ -f "$PID_FILE" ]]; then
  old=$(cat "$PID_FILE" || true)
  if [[ -n "${old:-}" ]] && kill -0 "$old" 2>/dev/null; then
    kill "$old" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
fi

cid=$(docker run -d --name "$NAME" \
  -p "127.0.0.1:${PORT}:8080" \
  -v "${ZIM_DIR}:/data:ro" \
  "$IMAGE" "$ZIM_NAME")
echo "$cid" | tee "$PID_FILE" | tee -a "$LOG"
echo "[kiwix] container=$cid origin=http://127.0.0.1:${PORT}" | tee -a "$LOG"

for i in $(seq 1 30); do
  if curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:${PORT}/" 2>/dev/null; then
    echo "[kiwix] ready http://127.0.0.1:${PORT}/" | tee -a "$LOG"
    exit 0
  fi
  sleep 1
done
echo "[kiwix] started but health check timed out — check: docker logs $NAME" | tee -a "$LOG"
exit 0
