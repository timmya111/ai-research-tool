# Archived package.json scripts

The Next app **does not** call `pnpm <script>` — API routes / instrumentation spawn
`scripts/*.mjs` or `scripts/*.sh` by filesystem path. `package.json` only keeps
`dev` / `build` / `start` / `lint`.

`package-scripts.archived.json` is the former alias map (importers, backfills,
collectors, maintain helpers). Script **files** remain under `scripts/`.

## Re-run an archived command

```bash
jq -r '.scripts["dallas:download"]' scripts/archive/package-scripts.archived.json
node scripts/dallas-deeds-download.mjs

node scripts/import-manifest.mjs --list
node scripts/import-manifest.mjs --name=lpl-hierarchy

node scripts/maintain/tick.mjs --cadence=hourly --dry-run
```
