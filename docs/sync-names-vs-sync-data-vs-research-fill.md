# Sync Names (automated) vs Research & Fill

How Profiles background name-matching differs from Research & Fill (techno · 2026-12-20).

**UI note:** Manual **Sync Names** (profile button) and gear **Sync All Names** / **Sync & Align All Data** were removed. Sync Names runs quietly in the background (after Apply + nightly 3am). Alignment Triage still has **Re-run Alignment Pass** for operators.

---

## Quick matrix

| | **Sync Names** (strict, automated) | **Research & Fill** |
|---|---|---|
| **Purpose** | Match names/aliases already in `profiles.sqlite`; flag mistakes | Enrich one (or many) profiles with live research |
| **Scope** | This page after Apply; all pages nightly 3am | One open card, or gear walk of current tab |
| **Uses Ollama LLM?** | No (CPU / SQLite / FTS) | Yes (auto-research pipeline, models, VRAM) |
| **Touches knowledge.sqlite / county filings?** | No | Yes (as enrich stages) |
| **Geo / shared EIN·CIK bulk / affiliations / multi-angle?** | No | Indirectly via research + later aligns |
| **Creates / fills timeline, IDs, ownership, deeds?** | No — alignment *candidates* + mistake flags | Yes — full hydrate |
| **Typical runtime** | Seconds–tens of seconds | Minutes per profile; fill-all can run for hours |
| **Mistake flagging** | Exact name + conflicting major IDs or cross-type → Triage + Notifications | Validation inside enrich stages |

---

## 1. Sync Names (fast, strict, automated)

**What it is**  
Name/alias identity pass against data **already** in `profiles.sqlite`.

**Triggers (no control-menu / profile button)**
- Quiet auto after **Apply** on a manual edit (`quiet: true` — no Ollama strip flash)
- **Nightly 3:00am** on techno — all pages (`nightly-sync-names.sh`)

**API / code**
- Scoped: `POST /api/profiles/[id]/sync-names` `{ namesStrict: true, quiet?: true }`
- All-pages: `POST /api/profiles/sync` `{ mode: "names_only", activityTitle: "Nightly Sync Names" }`
- Core: `runAlignmentPass({ namesOnly: true, namesStrict: true, focusProfileId? })`

**Two phases**
1. Alias / normalized-name collisions  
2. Name → `profiles_fts` / `timeline_entries_fts` probes (capped seeds, capped emits)

**Strict gates + mistake flags**
- Merge-quality hits: exact / near-exact name **and** (same type **or** shared major ID)
- **Mistake flags** (Alignment Triage `possible_match_name_only` + Notifications): exact/shared alias with **conflicting major IDs** or **cross-type** collision — score ~0.35, rationale starts with “Sync Names mistake flag”
- Skips: corpus ingest, knowledge FTS, geo, shared-ID bulk merge, affiliations, multi-angle

**Outputs**
- Alignment candidates + mistake flags  
- Sky-blue strip only when matches or mistakes (after Apply)  
- Notifications for mistakes (and nightly summary)

---

## 2. Research & Fill

**What it is**  
Per-profile (or tab-wide) **research hydrate**: Redis CRDs, Wikipedia/Kiwix, knowledge/deeds, free-org, BrokerCheck validation, timeline, entity fan-out, tenure, etc. Uses Ollama models.

**UI**
- Detail **Research & Fill Details** — open profile  
- Gear **Research & Fill {tab}** — newest → oldest in the selected category; Stop from Ollama strip  
- Also kicked after **Apply** (alongside scoped Sync Names)

**API / code**
- One card: `POST /api/profiles/[id]/enrich` (+ auto-research pipeline)  
- All-in-tab: `POST /api/profiles/research-fill-all` `{ action: "start", type }`  
- Worker / heartbeats under `~/.grok/long-running-background-tasks/` + `/tmp/ai-research-ollama-monitors/`

**Outputs**
- Richer summary, identifiers, links, timeline, valuations hooks, purple “completed” left-rail cards  
- Pipeline **Running** cards keyed by real profile slugs (`firm:…`, `person:…`)  
- Status strip “N active” = distinct profiles in flight  

**Does not**
- Replace Sync Names / Sync All as the global name-alignment engine (it may create peers that Sync Names later matches)

---

## How they relate

```text
Research & Fill  →  fills / creates profile content (LLM + web + local corpora)
        ↓
Sync Names (auto) →  cheap, strict name/text matching + mistake flags on SQLite
        ↓
Alignment Triage / Notifications → review merge candidates and mistake flags
```

Typical loop: edit or Research & Fill a card → quiet Sync Names on Apply → check Notifications / Alignment Triage if mistakes were flagged → nightly pass covers the rest of the store.

Heavy full-store ingest/align remains available as **Re-run Alignment Pass** on the Alignment Triage view (`mode: align_only`), not in the Profiles gear menu.

---

## Cron / automation (techno)

| When | What |
|---|---|
| On **Apply** | Quiet strict Sync Names for that profile + Research & Fill for that page |
| **03:00** daily | Nightly Sync Names (strict, all pages) — `~/.grok/long-running-background-tasks/nightly-sync-names.sh` |
| **03:15** daily | Profiles WAL checkpoint (separate job) |

---

## File map

| Concern | Path |
|---|---|
| Names-only align | `src/lib/research/profiles/align.ts` (`namesOnly`, `namesStrict`) |
| Sync API | `src/app/api/profiles/sync/route.ts` |
| Per-card Sync Names | `src/app/api/profiles/[id]/sync-names/route.ts` |
| Worker CLI | `scripts/profiles-backfill.mjs` |
| UI gear / Apply hooks | `src/components/ProfilesClient.tsx` |
| Pipeline active set | `src/lib/research/ollamaActiveWork.ts` |
| Names receipt → Recent | `recordSyncNamesPipelineReceipt` in `pipelineSpans.ts` |
| Research & Fill all | `src/app/api/profiles/research-fill-all/route.ts` + LRBT worker |
| Enrich / auto-research | `src/app/api/profiles/[id]/enrich/route.ts`, `autoResearchPipeline.ts` |
