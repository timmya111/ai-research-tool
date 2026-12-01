# Gemini Alignments API

Cloud Gemini cannot open `http://127.0.0.1:3333/...` from its session. Share a **temporary public tunnel URL** (plus a write token) so Gemini can:

1. **Read** all proposed alignments in chunks (`nextUrl` / `offset`)
2. **Triage** with `accept` / `dismiss` / `merge` (POST)

UI board (HTML): `/profiles/alignments`  
Board JSON API: `/api/profiles/alignments`  
**Gemini review + triage API (this doc):** `/api/gemini/alignments`

---

## Share with Gemini (tunnel)

```bash
# 1) Token for remote read/write (required for POST off-loopback; also gates GET if set)
export GEMINI_ALIGNMENTS_TOKEN="$(openssl rand -hex 24)"

# 2) Allow tunnel hosts to hit knowledge/profile APIs
export RESEARCH_KNOWLEDGE_REMOTE=1
export ALLOW_LOCAL_AI=1

# 3) Start the app (restart if it was already running without these)
pnpm dev

# 4) Public HTTPS front
cloudflared tunnel --url http://127.0.0.1:3333
# → https://<random>.trycloudflare.com
```

Give Gemini something like:

```text
Base: https://<random>.trycloudflare.com
Token: <GEMINI_ALIGNMENTS_TOKEN>

1) GET {base}/api/gemini/alignments?summary=1&status=proposed&token={token}
2) Walk chunks:
   GET {base}/api/gemini/alignments?status=proposed&sort=score_asc&orderMode=score_only&limit=100&offset=0&token={token}
   Follow response.nextUrl until hasMore=false
3) Triage (examples):
   POST {base}/api/gemini/alignments?token={token}
   {"action":"dismiss","id":"<alignment-id>","note":"metro co-location noise"}
   {"action":"accept","id":"<alignment-id>","autoMerge":true}
   {"action":"merge","id":"<alignment-id>"}
   {"action":"accept","id":"<alignment-id>","dryRun":true}
```

**ngrok:** `ngrok http 3333` with the same env vars.

Security:

- Overrides open profile/alignment JSON beyond loopback — use only briefly.
- Tear down the tunnel when done; unset env vars and restart.
- Prefer `?token=` in the share URL so Gemini can fetch without custom headers.
- Localhost calls do not need the token for GET; POST from a tunnel always does.

---

## GET — read / chunk

```http
GET /api/gemini/alignments
```

### Defaults (lowest-% review)

| Param | Default |
| --- | --- |
| `sort` | `score_asc` (weakest first) |
| `orderMode` | `score_only` |
| `status` | `proposed` |
| `limit` | `25` (max **250**) |
| `includeRules` | `1` |
| `includeEvidence` | `1` |

### Chunking (full corpus without tiny pages)

| Field | Meaning |
| --- | --- |
| `total` | Matching rows |
| `returned` | Rows in this chunk |
| `hasMore` | More chunks remain |
| `nextOffset` | Offset for the next GET |
| `nextUrl` | Absolute URL for the next chunk (keeps `token` if you passed it) |
| `chunk` | `{ index, size, from, to }` |

Recommended walk: `limit=100`, follow `nextUrl`.

### Inventory first

```bash
curl -sS 'http://127.0.0.1:3333/api/gemini/alignments?summary=1&status=proposed' | jq .
```

Returns `byStatus`, `byKind`, `scoreBands`, `chunksNeededAt100` — no row payloads.

### Other parameters

| Param | Values | Notes |
| --- | --- | --- |
| `help` | `0\|1` | Parameter docs + scoring rules + action schema |
| `summary` | `0\|1` | Inventory only |
| `kind` | AlignmentKind | Filter |
| `cautionTier` | `observation\|closer_look\|stronger_indicator` | |
| `minScore` / `maxScore` | `0..1` | Score band |
| `profileId` / `profile` | id or slug | Scope to one profile |
| `token` | string | Share token when configured |

### Row shape

Each `alignments[]` item includes `id`, `score`, `pct`, `kind`, `cautionTier`, `status`, `rationale`, `left`/`right` `{id,name,slug,type}`, `matchingSignals[]`, `conflictOrPenaltyCues[]`, `evidence[]`.

---

## POST — accept / dismiss / merge

```http
POST /api/gemini/alignments
Content-Type: application/json
```

Auth (off-loopback): `Authorization: Bearer <token>`, `X-Gemini-Token: <token>`, `?token=`, or `body.token`.

### Single action

| `action` | Effect |
| --- | --- |
| `accept` / `confirm` | Set status `confirmed`. For `shared_identifier`, **auto-merges** profiles unless `autoMerge: false` (same as UI Accept). |
| `dismiss` | Set status `dismissed` |
| `merge` | Merge profiles (`keepId`+`mergeId`, or infer from alignment `id`). Marks alignment confirmed when `id` is set. |
| `propose` | Reset to `proposed` |

Optional: `dryRun: true` (preview), `note` (echoed), `preferKeep`, `force` (merge despite conflicting major IDs — dangerous).

```bash
# Dismiss noise
curl -sS -X POST 'http://127.0.0.1:3333/api/gemini/alignments' \
  -H 'Content-Type: application/json' \
  -d '{"action":"dismiss","id":"ALIGNMENT_ID","note":"block_colocation hub noise"}'

# Accept + auto-merge shared CRD
curl -sS -X POST 'http://127.0.0.1:3333/api/gemini/alignments' \
  -H 'Content-Type: application/json' \
  -d '{"action":"accept","id":"ALIGNMENT_ID","autoMerge":true}'

# Preview only
curl -sS -X POST 'http://127.0.0.1:3333/api/gemini/alignments' \
  -H 'Content-Type: application/json' \
  -d '{"action":"merge","id":"ALIGNMENT_ID","dryRun":true}'
```

### Batch (max 50)

```json
{
  "actions": [
    { "action": "dismiss", "id": "a1" },
    { "action": "accept", "id": "a2", "autoMerge": true }
  ]
}
```

### Merge rules (same as UI)

- `accept` auto-merges only for `shared_identifier` (not bare alias / city co-location).
- Person↔org `finra_crd` pairs are blocked (Firm CRD vs Individual CRD share a numeric namespace).
- Conflicting major IDs (CRD/CIK/ticker/EIN/CUSIP) block merge unless `force: true`.

---

## Local MCP / curl paste

```bash
# Help
curl -sS 'http://127.0.0.1:3333/api/gemini/alignments?help=1' | jq .

# Export a paste file
pnpm alignments:export-gemini

# MCP tools
#   find_profile_alignments        — read chunks
#   triage_profile_alignment       — accept | dismiss | merge | …
#   apply_gemini_alignment_triage  — batch apply alignment-triage.v1 JSON
```

```json
{
  "name": "triage_profile_alignment",
  "arguments": {
    "action": "dismiss",
    "id": "…",
    "note": "dense metro co-location"
  }
}
```

### Alignments UI → Gemini → Ollama apply loop

1. On `/profiles/alignments`, click the top-right **Gemini** copy icon. Clipboard gets API chunk URLs + the required `alignment-triage.v1` JSON schema (`buildGeminiAlignmentsSharePrompt`).
2. Paste that prompt into cloud Gemini (tunnel + `GEMINI_ALIGNMENTS_TOKEN` when not on LAN). Gemini returns one JSON object with `schemaVersion: "alignment-triage.v1"` and `recommendations[]`.
3. In local AI Chat (`/chat` or popup), paste the JSON (or use `/apply-gemini-alignments` then paste). Ollama calls `apply_gemini_alignment_triage` (prefer `dryRun=true` on large bundles first).

Schema module: `src/lib/research/profiles/geminiTriageSchema.ts`.

---

## GeoKey hardening (2026-12-01)

Collapsed California keys (`us:ca:city:ca`) are rejected; dense hub pure `city_colocation` is gated. Repair: `pnpm profiles:repair-city-geokeys:apply`.

## Related

- Scoring: `src/lib/research/profiles/edgeWeights.ts`
- Triage helpers: `src/lib/research/profiles/alignmentTriage.ts`
- Align pass: `src/lib/research/profiles/align.ts`
- Design: `docs/entity-alignment-design.md`
