#!/usr/bin/env bash
# Soft-ensure local sidecars before Next (Kiwix, SearXNG, ComfyUI, Caddy HTTPS).
# Each ensure is idempotent and exits 0 on skip/failure so `pnpm dev` still boots.
# Runs ensures in parallel. Set SKIP_*_ENSURE=1 to opt out of a sidecar.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

log() { echo "[dev-stack] $(date -Is) $*"; }

if [[ "${SKIP_DEV_STACK_ENSURE:-0}" == "1" ]]; then
  log "SKIP_DEV_STACK_ENSURE=1 — skipping sidecars"
  exit 0
fi

log "ensuring sidecars (kiwix, searxng, comfyui, caddy, cloudflare-tunnel)…"

pids=()
names=()

run_one() {
  local name="$1"
  local script="$2"
  if [[ ! -f "$script" ]]; then
    log "missing $script — skip ${name}"
    return 0
  fi
  bash "$script" &
  pids+=("$!")
  names+=("$name")
}

run_one kiwix "$ROOT/scripts/ensure-kiwix-serve.sh"
run_one searxng "$ROOT/scripts/ensure-searxng.sh"
run_one comfyui "$ROOT/scripts/ensure-comfyui.sh"
run_one caddy "$ROOT/scripts/ensure-caddy-lan-https.sh"
# Public Gemini/external tunnel (quick = rotating trycloudflare; token = static hostname)
run_one cloudflare-tunnel "$ROOT/scripts/ensure-cloudflare-tunnel.sh"

ec=0
for i in "${!pids[@]}"; do
  if ! wait "${pids[$i]}"; then
    log "${names[$i]} ensure returned non-zero (continuing)"
    ec=1
  fi
done

log "sidecar ensure finished (Next can start; HTTPS probe may warm after :3333 is up)"
# Always soft-succeed so package.json `dev` / `start` continue to Next.
exit 0
