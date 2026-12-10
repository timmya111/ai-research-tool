#!/usr/bin/env bash
# Download an English Wikipedia Kiwix ZIM into .data/wikipedia/ (resumable wget).
# Usage:
#   scripts/wikipedia-zim-download.sh [mini|nopic|maxi]
#   WIKIPEDIA_VARIANT=mini scripts/wikipedia-zim-download.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ZIM_DIR="${KIWIX_ZIM_DIR:-${ROOT}/.data/wikipedia}"
STATE_FILE="${ZIM_DIR}/download-state.json"
PID_FILE="${ZIM_DIR}/download.pid"
LOG="${ZIM_DIR}/download.log"
VARIANT="${1:-${WIKIPEDIA_VARIANT:-mini}}"

# Dated filenames observed on download.kiwix.org (update when a newer release lands).
case "$VARIANT" in
  mini)
    FILE="wikipedia_en_all_mini_2026-09.zim"
    SYMLINK="wikipedia_en_all_mini.zim"
    EXPECTED_MIN=12000000000
    ;;
  nopic)
    FILE="wikipedia_en_all_nopic_2026-06.zim"
    SYMLINK="wikipedia_en_all_nopic.zim"
    EXPECTED_MIN=45000000000
    ;;
  maxi)
    FILE="wikipedia_en_all_maxi_2026-08.zim"
    SYMLINK="wikipedia_en_all_maxi.zim"
    EXPECTED_MIN=120000000000
    ;;
  *)
    echo "Unknown variant: $VARIANT (use mini|nopic|maxi)" >&2
    exit 1
    ;;
esac

URL="https://download.kiwix.org/zim/wikipedia/${FILE}"
DEST="${ZIM_DIR}/${FILE}"

mkdir -p "$ZIM_DIR"

write_state() {
  local status="$1"
  local bytes="${2:-0}"
  local total="${3:-0}"
  python3 - "$STATE_FILE" "$status" "$VARIANT" "$FILE" "$DEST" "$bytes" "$total" "$SYMLINK" <<'PY'
import json, sys, time
path, status, variant, file, dest, bytes_, total, symlink = sys.argv[1:9]
obj = {
  "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
  "status": status,
  "variant": variant,
  "file": file,
  "dest": dest,
  "symlink": symlink,
  "bytesDownloaded": int(bytes_),
  "bytesTotalHint": int(total),
  "pid": None,
}
try:
  import os
  if os.path.exists(path):
    prev = json.load(open(path))
    if isinstance(prev, dict) and prev.get("pid"):
      obj["pid"] = prev.get("pid")
except Exception:
  pass
open(path, "w").write(json.dumps(obj, indent=2) + "\n")
PY
}

if [[ -f "$PID_FILE" ]]; then
  old=$(cat "$PID_FILE" || true)
  if [[ -n "${old:-}" ]] && kill -0 "$old" 2>/dev/null; then
    echo "[wikipedia-download] already running pid=$old" | tee -a "$LOG"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

echo "[wikipedia-download] $(date -Is) variant=$VARIANT url=$URL" | tee -a "$LOG"
write_state "starting" "$(stat -c%s "$DEST" 2>/dev/null || echo 0)" "$EXPECTED_MIN"

# Record our PID for the API stop/status endpoints.
echo "$$" > "$PID_FILE"
python3 - "$STATE_FILE" "$$" <<'PY'
import json, sys, time
path, pid = sys.argv[1], int(sys.argv[2])
try:
  obj = json.load(open(path))
except Exception:
  obj = {}
obj["pid"] = pid
obj["status"] = "downloading"
obj["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
open(path, "w").write(json.dumps(obj, indent=2) + "\n")
PY

cleanup() {
  rm -f "$PID_FILE"
}
trap cleanup EXIT

set +e
wget --continue --tries=0 --retry-connrefused --timeout=60 --read-timeout=60 \
  --progress=dot:giga -O "$DEST" "$URL" 2>&1 | tee -a "$LOG"
ec=${PIPESTATUS[0]}
set -e

actual=$(stat -c%s "$DEST" 2>/dev/null || echo 0)
echo "[wikipedia-download] exit=$ec $(date -Is) size=$actual" | tee -a "$LOG"

if [[ "$ec" -eq 0 && "$actual" -gt "$EXPECTED_MIN" ]]; then
  ln -sfn "$FILE" "${ZIM_DIR}/${SYMLINK}"
  write_state "complete" "$actual" "$EXPECTED_MIN"
  python3 - "$STATE_FILE" <<'PY'
import json, sys, time
path = sys.argv[1]
obj = json.load(open(path))
obj["pid"] = None
obj["status"] = "complete"
obj["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
open(path, "w").write(json.dumps(obj, indent=2) + "\n")
PY
  echo "[wikipedia-download] ALL DONE → ${SYMLINK}" | tee -a "$LOG"
  exit 0
fi

write_state "failed" "$actual" "$EXPECTED_MIN"
python3 - "$STATE_FILE" <<'PY'
import json, sys, time
path = sys.argv[1]
obj = json.load(open(path))
obj["pid"] = None
obj["status"] = "failed"
obj["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
open(path, "w").write(json.dumps(obj, indent=2) + "\n")
PY
echo "[wikipedia-download] FAILED ec=$ec actual=$actual" | tee -a "$LOG"
exit 1
