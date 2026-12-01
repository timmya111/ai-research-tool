# Gemini Alignments API

Cloud Gemini cannot open `http://127.0.0.1:3333/...` from its session. Use one of:

1. **Local MCP** (`find_profile_alignments`) — Gemini CLI / local agents with the `ai-research-tool` MCP server.
2. **curl + paste** — fetch JSON locally and paste into Gemini web.
3. **Temporary public tunnel** — expose loopback briefly so Gemini web can HTTP-fetch.

UI board (HTML): `/profiles/alignments`  
Board JSON API: `/api/profiles/alignments`  
**Gemini review API (this doc):** `/api/gemini/alignments`

---

## Endpoint

```http
GET /api/gemini/alignments
```

Localhost-only by default (`rejectUnlessLocalKnowledge`). For a tunnel, set:

```bash
export RESEARCH_KNOWLEDGE_REMOTE=1
export ALLOW_LOCAL_AI=1
```

Restart `pnpm dev` after exporting those.

### Defaults (lowest-% review)

| Param | Default |
| --- | --- |
| `sort` | `score_asc` (weakest first) |
| `orderMode` | `score_only` |
| `status` | `proposed` |
| `limit` | `25` |
| `includeRules` | `1` |
| `includeEvidence` | `1` |

### All parameters

| Param | Values | Notes |
| --- | --- | --- |
| `help` | `0\|1` | Parameter docs + scoring rules only |
| `sort` | `score_asc\|score_desc` | Match strength order |
| `orderMode` | `score_only\|status_then_score` | Pure score vs triage buckets |
| `status` | `proposed\|confirmed\|dismissed\|all` | Empty/`all` = every status |
| `kind` | AlignmentKind | See UI filter / tool schema |
| `cautionTier` | `observation\|closer_look\|stronger_indicator` | |
| `minScore` / `maxScore` | `0..1` | Inclusive score band |
| `profileId` / `profile` | id or slug | Scope to one profile |
| `limit` | `1..100` | Page size |
| `offset` | `>=0` | Pagination |
| `includeRules` | `0\|1` | Scoring / blocking brief |
| `includeEvidence` | `0\|1` | Full evidence arrays |

### Row shape

Each `alignments[]` item includes:

- `score`, `pct`
- `kind`, `cautionTier`, `status`, `rationale`
- `left` / `right`: `{ id, name, slug, type }`
- `matchingSignals[]` (geoKey, corpora, w_geo, density N, secondary boosts, …)
- `conflictOrPenaltyCues[]` (no CRD, high density, cross-type, …)
- `evidence[]` (corpus, label, date, geoKey, snippet, url)

Plus top-level `scoringRules` when `includeRules=1`.

---

## curl / paste examples

```bash
# Help + rules only
curl -sS 'http://127.0.0.1:3333/api/gemini/alignments?help=1' | jq .

# Lowest 25 proposed (default)
curl -sS 'http://127.0.0.1:3333/api/gemini/alignments' | jq .

# Weak band only (≤15%)
curl -sS 'http://127.0.0.1:3333/api/gemini/alignments?maxScore=0.15&limit=25' | jq .

# Write a paste file for Gemini web
pnpm alignments:export-gemini
# → .data/exports/gemini-alignments-lowest.json
```

Board API with the same review shape:

```bash
curl -sS 'http://127.0.0.1:3333/api/profiles/alignments?format=review&sort=score_asc&orderMode=score_only&status=proposed&limit=25&includeRules=1'
```

---

## MCP (local Gemini / agents)

Ensure Next is on `:3333` and MCP points at this repo (`.mcp.json` → `scripts/mcp-research-server.mjs`).

Call tool `find_profile_alignments`:

```json
{
  "sort": "score_asc",
  "orderMode": "score_only",
  "status": "proposed",
  "maxScore": 0.15,
  "limit": 25,
  "includeRules": true
}
```

Or via HTTP bridge:

```bash
curl -sS -X POST 'http://127.0.0.1:3333/api/tools' \
  -H 'Content-Type: application/json' \
  -d '{"name":"find_profile_alignments","arguments":{"sort":"score_asc","orderMode":"score_only","status":"proposed","limit":25,"includeRules":true}}'
```

---

## Temporary public tunnel (Gemini web fetch)

**Cloudflare quick tunnel** (no account required for trycloud):

```bash
# Terminal A — app with remote override
export RESEARCH_KNOWLEDGE_REMOTE=1 ALLOW_LOCAL_AI=1
pnpm dev

# Terminal B
cloudflared tunnel --url http://127.0.0.1:3333
# → https://<random>.trycloudflare.com
```

Then tell Gemini to GET:

`https://<random>.trycloudflare.com/api/gemini/alignments?limit=25`

**ngrok:**

```bash
ngrok http 3333
# same env overrides on the Next process
```

Security notes:

- Overrides open knowledge/profile JSON beyond loopback — use only briefly.
- Prefer MCP or curl+paste when possible.
- Tear down the tunnel when the review is done; unset the env vars and restart.

---

## GeoKey hardening (2026-12-01)

Gemini low-% review found collapsed California keys (`us:ca:city:ca`) pairing Orange with Fresno/Sherman Oaks/Antioch.

Fixes:
- `normalizeGeoKey` / `normalizeLocationRecord` reject state codes in the `:city:` slot; parse `City, ST, ZIP` as three comma parts.
- `isCityLevelGeoKey` / `isMalformedCityGeoKey` skip state-as-city keys.
- Dense hubs (`N_city >= 25`): pure `city_colocation` without secondary peer/role/name/CRD signal is not emitted; existing rows are auto-dismissed (`dense_city_no_secondary`).
- Repair: `pnpm profiles:repair-city-geokeys` (dry-run) / `pnpm profiles:repair-city-geokeys:apply`

## Related

- Design: `docs/entity-alignment-design.md`
- Scoring tiers: `src/lib/research/profiles/edgeWeights.ts`
- Align pass: `src/lib/research/profiles/align.ts`
- Export helper: `src/lib/research/profiles/alignmentGeminiExport.ts`
