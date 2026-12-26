# Self-maintenance runners

`package.json` only keeps `dev` / `build` / `start` / `lint`. Ops jobs are invoked by path — the Next app never uses npm script aliases (it spawns `scripts/*.mjs` directly).

| Script | Invoke | Role |
| --- | --- | --- |
| `tick.mjs` | `node scripts/maintain/tick.mjs` | Lockfile orchestrator + cadence jobs + JSON status |
| `db-maintain.mjs` | `node scripts/maintain/db-maintain.mjs` | `quick_check`, `wal_checkpoint(TRUNCATE)`, rotating backups |
| `dedupe-timelines.mjs` | `node scripts/maintain/dedupe-timelines.mjs` | Collapse summary-timeline ↔ auto-profile-pipeline overlaps |

## Cadence (systemd user timers)

- **15–60 min:** `node scripts/maintain/tick.mjs --cadence=hourly` (set `BRYAN_MONITOR_ON_TICK=1` to include bryan)
- **Daily off-peak:** `node scripts/maintain/tick.mjs --cadence=daily`
- **Weekly:** `node scripts/maintain/tick.mjs --cadence=weekly`

Status: `.data/profiles/maintain/last-tick.json`  
Lock: `.data/profiles/maintain/tick.lock`

Archived aliases: `scripts/archive/package-scripts.archived.json`
