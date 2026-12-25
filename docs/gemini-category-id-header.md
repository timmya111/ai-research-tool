# Category IDs header (Gemini + `:3333`)

Gemini chat memory cannot enforce a hard schema across sessions. Durable enforcement lives in code (`categoryIdHeader.ts`); the paste below is best-effort for Gemini Instructions / Saved info.

## Copy-Paste for Gemini Instructions / Saved info

```text
For every profile or entity audit/validation response, print a Category IDs header listing slug, profile_id, source_id (or none_on_file), and category-specific registry IDs (person: wikidata_qid, finra_crd; firm: sam_uei, cage, lei, finra_crd, sec_bd, tx_sos_file, tx_taxpayer, ticker, wikidata_qid; structure: parcel_or_facility_id, wikidata_qid; historic_event/government/education: registry_or_agency_code, wikidata_qid).
```

## `:3333` enforcement

| Surface | Behavior |
| --- | --- |
| Clipboard dossier (`ProfilesClient`) | `Category IDs` block before `IDs` |
| Markdown / URL export (`formatProfileMarkdown`) | `## Category IDs` near top |
| ID-first hydrate (`idFirstHydrate`) | `Category IDs:` on Anchor Card + system reminder |
| Hydration guardrails | Standing CATEGORY IDS HEADER rule |

Module: `src/lib/research/profiles/categoryIdHeader.ts`

- `formatCategoryIdHeader` / `formatCategoryIdHeaderFromProfile`
- `validateAuditPrimaryKeys` — reject missing `slug` / `profile_id`
- `collectNamespacedSourceIds` — keep `sec-bd:*`, `lei:*`, `us-sam-uei:*` separate from slug
- `validateCategoryTagHygiene` — block `Firm` tags on `person` / `structure` unless `allowFirmBridge`

## Quick verification before re-import

1. Fail audit if `slug` or `profile_id` absent.
2. Keep `source_id` namespaced (`sec-bd:*`, `sec:8-*`, corpus prefixes) — never collapse into slug.
3. Cross-check `category_tags`: no `Firm` on person/structure without an explicit bridge.
