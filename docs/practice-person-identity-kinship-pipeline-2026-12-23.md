# Practice: Gated 5-stage person identity & kinship pipeline

Lock a **person** profile, trace deeds/public records, and build verified family lines from historical ancestors to living descendants — **without** collapsing name collisions or promoting aggregator noise into fake kinship.

Live encode: `family_or_associate` + kin roleLabels (`SPOUSE`, `MOTHER_OF`, …). There is **no** `parent_of` / `child_of` ProfileRelationType.

## Modules

| Piece | Path |
| --- | --- |
| Compact + full instructions | `src/lib/research/profiles/hydrationGuardrails.ts` (`PERSON_IDENTITY_KINSHIP_PIPELINE_INSTRUCTIONS`) |
| Person Hydrate synthesis | `autoResearchPipeline.ts` → `personFamilyInstructions` |
| CAD / household agent | `familyHistoryAgent.ts` + `POST /api/research/family-history` |
| Staging LEAD_ONLY | `profiles_staging.sqlite` `promote_queue` (`family_lead_only`) |

## Stages

### 1 — Identity lock (zero-merge)
- ≥2 independent anchors: legal name parts + birth/death band + street/parcel/DCAD/county
- Tax-roll truncations (`SMITH JOHN &`) / SEO fragments → `raw_aliases` / `other_name`, not primary Names
- `geographic_fence` (county/state); block cross-region same-name merges without migration bridge

### 2 — Deeds, tax rolls, probate (primary)
- Parcel → County Clerk grantor/grantee; tenancy phrasing confirms `SPOUSE`
- Heirship / quitclaim / Lady Bird / TOD / Trustee's Deed; probate Petition / Will / Distribution
- Rural/energy: BLM GLO + OCC / TX RRC / MineralHolders — fence operator-name collisions

### 3 — Public / regulatory cross-walk
- SOS, licensing boards, divorce (maiden names); FINRA / SEC / FAA / USPTO when professional
- Aggregators → **LEAD_ONLY** / **RequireBeforeEdge** only

### 4 — Genealogical ascent
- After parents locked: 1950→1850 census; vital / SSDI / SS-5 / marriage / draft; pre-1850 wills / dower / tax / church

### 5 — Descend to living
- Obituary “survived by” / “preceded in death”; bridge married surnames; re-run Stage 2–3

## Edge tiers

```text
CONFIRMED  → family_or_associate + SPOUSE | MOTHER_OF | FATHER_OF | SON_OF | DAUGHTER_OF | BROTHER_OF | SISTER_OF
             (deed tenancy · probate/will · vital · explicit obituary verb)
LEAD_ONLY  → CO_OWNER_WITH | CO_LOCATED_SAME_SURNAME | AGGREGATOR_RELATIVE_LEAD | SOFT_*_LEAD
             (tax-roll "&" · 411/directory · RequireBeforeEdge)
```

## Related

- `docs/practice-family-history-ollama-agent-2026-12-23.md` — CAD household tool loop
- Memory: `family-genealogy-import-pattern.md`, `person-staging-stubs.md`
