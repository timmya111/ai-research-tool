#!/usr/bin/env bash
# Prefer apt PostgreSQL when interactive sudo is available.
# Current techno setup uses mise postgres@17 under ~/.local/pgsql when apt is blocked.
set -euo pipefail
if ! command -v sudo >/dev/null; then
  echo "no sudo"; exit 1
fi
sudo apt-get update
sudo apt-get install -y postgresql postgresql-contrib
sudo systemctl enable --now postgresql
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  CREATE ROLE profiles_app LOGIN PASSWORD 'profiles_local_dev_change_me';
EXCEPTION WHEN duplicate_object THEN
  ALTER ROLE profiles_app WITH LOGIN PASSWORD 'profiles_local_dev_change_me';
END $$;
SELECT 'CREATE DATABASE profiles_app OWNER profiles_app'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'profiles_app')\gexec
SQL
echo "Apply DDL: psql -h 127.0.0.1 -U profiles_app -d profiles_app -f scripts/postgres/001_schemas_ddl.sql"
