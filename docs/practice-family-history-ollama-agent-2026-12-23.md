# Practice: Ollama family-history agent (3-phase tool loop)

Wire family-history intelligence into `:3333` as a **multi-step tool-calling loop** — not a single prompt. Offline LLMs cannot see live records or enforce graph hygiene without **SearXNG**, a **URL fetcher**, **SQLite seed**, and a **strict JSON schema**.

For the full **gated 5-stage** identity → deeds → living-descendants playbook (Hydrate synthesis + agent), see `docs/practice-person-identity-kinship-pipeline-2026-12-23.md`.

## Endpoint

- `GET /api/research/family-history?slug=person:…` — deterministic seed preview
- `POST /api/research/family-history` — full pipeline

```bash
curl -s 'http://127.0.0.1:3333/api/research/family-history?slug=person:nancy-l-brickman-baxtershire-7434' | jq .
curl -s -X POST http://127.0.0.1:3333/api/research/family-history \
  -H 'content-type: application/json' \
  -d '{"slug":"person:nancy-l-brickman-baxtershire-7434","maxToolIterations":4}'
```

## Modules

| Piece | Path |
| --- | --- |
| Agent | `src/lib/research/profiles/familyHistoryAgent.ts` |
| Route | `src/app/api/research/family-history/route.ts` |
| Staging | `profiles_staging.sqlite` → `job_runs` / `staging_blobs` / `promote_queue` (`payload_kind=family_lead_only`) |
| Run JSON | `.data/profiles/family-history-runs/<slug>__<ts>.json` |

## 3 phases

1. **Seed & Clean (code):** strip `&` / `ETUX` / `ETAL` from CAD roll; pull address + `dcad-acct` + soft `CO_OWNER_WITH` peers from SQLite.
2. **Targeted search (Ollama + SearXNG):** force **5 buckets** (household, licensing, SEC/SOS, obituary/probate, aggregator relatives); then up to `maxToolIterations` (default 4) of `searxng_search` / `fetch_page_text`.
3. **Structured extraction:** `format: json` schema; fence kinship into `quarantined_family_leads` with `status: LEAD_ONLY`.

## Hygiene

- CAD / white pages → **`CO_OWNER_WITH` only** in `verified_edges`
- Aggregator relatives → **`LEAD_ONLY`** (requires `obituary | probate | deed | marriage_record` before promote)
- Never mint `SPOUSE` / `PARENT_OF` / `SIBLING_OF` into SoR from this path
- Every claim needs `source_url` + snippet

## Model / hardware

- Default: `ornith:latest` (`FAMILY_HISTORY_MODEL` override). Prefer a strong tool-calling tag when available (`qwen3.5:9b` / larger Qwen) with `temperature: 0.1`.
- Snippets capped ~380 chars; page text ~6k; `num_ctx` stays on the shared Ollama runner budget.
- Tools reuse local SearXNG (`SEARXNG_ORIGIN`, default `:8888`) and existing `fetch_url`.

## Brickman smoke target

`person:nancy-l-brickman-baxtershire-7434` + `person:david-r-brickman-baxtershire-7434` @ 7434 Baxtershire Drive — expect soft CO_OWNER_WITH preserved; any Fay / Carol / Jack / Amy hits stay LEAD_ONLY until deed/obit.
