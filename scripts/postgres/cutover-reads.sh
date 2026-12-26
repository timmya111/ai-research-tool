#!/usr/bin/env bash
# Flip Next reads to Postgres after parity verify. Archives SQLite paths as dated copies.
set -euo pipefail
APP="${APP:-/home/techno/Dev/webDev/ai-research-tool}"
cd "$APP"
ENV_FILE="$APP/.env.local"
BACKUP_DIR="$APP/.data/profiles/backups"
STAMP=$(date +%Y-%m-%d)
mkdir -p "$BACKUP_DIR"

# Require verify first
source ~/.nvm/nvm.sh
set -a; . ./.env.local; set +a
node scripts/postgres/verify-pg-parity.mjs

# Point backend at postgres (writes still shadow via dualWrite when dual; postgres uses PG list/stats)
if grep -q '^PROFILES_DB_BACKEND=' "$ENV_FILE"; then
  sed -i 's/^PROFILES_DB_BACKEND=.*/PROFILES_DB_BACKEND=postgres/' "$ENV_FILE"
else
  echo 'PROFILES_DB_BACKEND=postgres' >> "$ENV_FILE"
fi
# Keep dual-write semantics for store mutations (scheduleProfileShadowSync watches dual|postgres)
grep -E '^(DATABASE_URL|PROFILES_DB_BACKEND)=' "$ENV_FILE" | sed 's/:[^@]*@/:***@/'

# Archive SQLite SoR snapshots (do not delete live files yet — hydrate still reads SQLite for detail)
for f in profiles.sqlite profiles_deeds.sqlite profiles_staging.sqlite profiles_events.sqlite; do
  src=".data/profiles/$f"
  if [[ -f "$src" ]]; then
    dest="$BACKUP_DIR/${f%.sqlite}_pre_pg_cutover_${STAMP}.sqlite"
    if [[ ! -f "$dest" ]]; then
      echo "archive $src -> $dest"
      cp -a "$src" "$dest"
    fi
  fi
done
echo CUTOVER_READS_OK
