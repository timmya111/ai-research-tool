# Practice: Event Actor-Gate + Primary-Record Pipeline

Keep `historic_event` nodes **high-signal**: dated, primary-class, actor-linked, primary-sourced — never opinion/op-ed/trend stubs.

Live slug prefix: `historic_event:` (not bare `event:`).

## Modules

| Piece | Path |
| --- | --- |
| Deterministic gate + JSON schema | `src/lib/research/profiles/eventActorGate.ts` |
| Prompt instructions | `hydrationGuardrails.ts` → `EVENT_ACTOR_GATE_PIPELINE_INSTRUCTIONS` |
| Hydrate synthesis / entity filter / mint skip | `autoResearchPipeline.ts` |
| Chart Studio create-gate rule #9 | `chartStudioCreateGate.ts` |

## Four gates (all required)

1. **Concrete date / range** — ISO day, month, or bounded range (no undated “ongoing debate”)
2. **Primary event class** — `corporate_mna` · `bankruptcy_restructure` · `regulatory_legal` · `leadership_change` · `land_deed_transfer` · `probate_heirship` · `vital_milestone` · `infrastructure_discovery`
3. **≥1 hard actor** — verified `firm:*` or `person:*` edge (ideally 2+ interacting parties)
4. **Primary source** — SEC 8-K/10-K/Form 4, docket, deed/probate instrument, obituary, BLM GLO, regulatory order, wire — **not** editorial/blog/AI summary

## Two tracks

- **Historical (1800s–late 1900s):** BLM GLO, deed books/dower, probate, census, local wires; charters/mergers/founder transitions (deceased founders never `→ Present`)
- **Modern (2000s–present):** EDGAR, FINRA enforcement, DOJ/dockets, OCC/RRC, SOS; Clerk warranty/heirship/TOD; obituaries bridging maiden→married names

## Kinship on events

- `CONFIRMED` — deed tenancy / probate/will / vital / explicit obituary
- `LEAD_ONLY` — RequireBeforeEdge (aggregators, soft co-listings)

## Runtime behavior

- Discovered `historic_event` entities that fail `evaluateEventActorGate` are **dropped** before mint
- Mint path returns `skipped_event_actor_gate` when the gate fails (legal statute/dispute carve-out when dated + hard actor)
- Ollama event densify receives `EVENT_ACTOR_GATE_PIPELINE_INSTRUCTIONS`; schema export: `EVENT_EXTRACTION_SCHEMA`
