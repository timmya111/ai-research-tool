#!/usr/bin/env bash
# Weekly-ish Postgres maintain for profiles_app (replaces SQLite wal_checkpoint).
set -euo pipefail
export PATH="${HOME}/.local/bin:${HOME}/.local/share/mise/shims:${PATH:-/usr/bin}"
: "${DATABASE_URL:=postgresql://profiles_app:profiles_local_dev_change_me@127.0.0.1:5432/profiles_app}"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
VACUUM (ANALYZE) profiles.profiles;
VACUUM (ANALYZE) profiles.profile_identifiers;
VACUUM (ANALYZE) profiles.timeline_entries;
VACUUM (ANALYZE) profiles.profile_links;
VACUUM (ANALYZE) deeds.deed_instruments;
CHECKPOINT;
SELECT schemaname, relname, n_live_tup, last_vacuum, last_analyze
FROM pg_stat_user_tables
ORDER BY n_live_tup DESC
LIMIT 15;
SQL
echo MAINTAIN_OK
