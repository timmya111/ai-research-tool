#!/usr/bin/env bash
# One-shot news RSS ingest for historic_event profiles.
# Invoked by systemd timer (once daily at 06:00) or: pnpm news:rss:cron
#
# Requires the app API at BASE_URL (default http://127.0.0.1:3333).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Prefer nvm node + local pnpm when run from systemd (minimal PATH).
export PATH="${HOME}/.nvm/versions/node/v26.14.0/bin:${HOME}/.local/share/pnpm/bin:${HOME}/.local/share/pnpm:${PATH:-/usr/bin:/bin}"

BASE_URL="${BASE_URL:-http://127.0.0.1:3333}"
BASE_URL="${BASE_URL%/}"

if ! curl -fsS -o /dev/null --max-time 8 "${BASE_URL}/" 2>/dev/null \
  && ! curl -fsS -o /dev/null --max-time 8 -L "${BASE_URL}/" 2>/dev/null; then
  echo "$(date -Is) SKIP app not reachable at ${BASE_URL}"
  exit 0
fi

# High-signal defaults (same as pnpm news:rss:daily).
# Await post-merge enrich so the oneshot exits cleanly (no orphan scheduled fetch).
exec env \
  NEWS_RSS_DAILY=1 \
  NEWS_RSS_REQUIRE_SIGNIFICANCE=1 \
  NEWS_RSS_MAX_PER_FEED=10 \
  NEWS_RSS_DAILY_MAX=40 \
  NEWS_RSS_MATCH_PROFILES=1 \
  NEWS_RSS_POST_MERGE_RESEARCH_WAIT=1 \
  BASE_URL="${BASE_URL}" \
  node scripts/news-rss-ingest.mjs
