# US property deed indexes — 50-state phase

**Trigger:** start only after OK + TX priority historic waves complete (Bryan-area OKCR to 1975, Dallas-area + rest-of-TX day indexes to 1975, remaining OK portals to 1975 where available).

## Goal
County recorder **grantor/grantee (and related) indexes** for all US states + DC, walking **newest → 1975** (or portal earliest date if later), same shape as current OK/TX corpora under `.data/<county>-deeds/`.

## Current engines (reuse first)
| Engine | Script | States today |
|---|---|---|
| Kofile / GovOS publicsearch | `dallas-deeds-download.mjs` | TX metros + more |
| Tyler Host self-service | `tx-tyler-deeds-download.mjs` | TX + OK (Cleveland, Wagoner, …) |
| OKCountyRecords | `okcr-county-backfill.mjs` | many OK counties |
| okcc.online | `ok-oklahoma-deeds-download.mjs` | Oklahoma County |

## National rollout order (after OK/TX)
1. **Portal inventory** — build `scripts/us-deed-portals/<st>.json` listing counties + vendor + host + searchId/dept codes
2. **Vendor adapters** — extend or add downloaders for Fidlar, Landmark/Aumentum, Cott, ACS, county-custom
3. **State priority** (population / adjacency to current corpora):
   - Wave A: AR, LA, NM, KS, CO, MO (OK/TX neighbors)
   - Wave B: CA, FL, NY, IL, PA, OH, GA, NC, MI, NJ (large)
   - Wave C: remaining states + DC
4. Within each state: largest counties first, **DIRECTION=desc** to 1975
5. Hydrate via existing `watch-deed-hydrate` / `hydrate-deeds-county.mjs` after each county

## Non-goals (unless later asked)
- Paid document-image cart / PDF page grabs
- Replacing land-outline GeoJSON packs (separate track; OK/TX packs already exist)

## Status
- Queued behind OK/TX 1975 historic (2026-12-12)
- Inventory + adapters not started yet
