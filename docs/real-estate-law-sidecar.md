# Real-estate × law sidecar

Local-first SQLite graph that models how **law intersects with real estate** without bloating `profiles.sqlite`.

## Path

| Artifact | Location |
|----------|----------|
| Sidecar DB | `.data/real-estate-law/real_estate_law.sqlite` |
| DDL | `.data/real-estate-law/schema/real_estate_law.sql` |
| Seeds | `.data/real-estate-law/seeds/` |
| TS helpers | `src/lib/research/realEstateLaw/` |
| Init | `scripts/init-real-estate-law-sidecar.mjs` |
| Smoke | `scripts/smoke/smoke_real_estate_law_sidecar.mjs` |

Env overrides: `REAL_ESTATE_LAW_DIR`, `REAL_ESTATE_LAW_DB`.

## Five layers → tables

| Layer | What it captures | Primary tables |
|-------|------------------|----------------|
| 1. Property rights & title | Estates, mineral/surface splits, co-ownership | `re_parcel.estate_type` + deed `re_instrument` |
| 2. Encumbrances & restrictions | Liens, easements, CCRs, leases | `re_instrument` + `re_legal_edge.role_type` |
| 3. Contract & conveyance | Statute of Frauds, PSA, options | `law_authority` (`contract_conveyance`) + contract instruments |
| 4. Land use / zoning / public law | Zoning, plats, condemnation | `law_authority` + `zoning_order` / `plat` / `condemnation_order` |
| 5. Enforcement / tax / dispute | Quiet title, foreclosure, eviction, tax sale | `law_authority` (`foreclosure_debt`, `landlord_tenant`, …) + docket-linked instruments |

## Join to profiles

`re_legal_edge.entity_slug` → `profiles.slug` (`person:*`, `firm:*`, `government:*`, `region:*`, `structure:*`).

```sql
ATTACH DATABASE '/path/to/profiles.sqlite' AS profiles;
SELECT e.role_type, e.entity_slug, p.name, p.profile_type
FROM re_legal_edge e
LEFT JOIN profiles.profiles p ON p.slug = e.entity_slug
WHERE e.parcel_id = 'parcel:ok-bryan-example-001';
```

Helpers: `attachProfilesToRealEstateLawDb`, `listParcelEdgesWithProfiles`, `listParcelPriorityStack` in `db.ts`.

**Do not** put `re_*` tables inside `migrateProfilesDb`. Deed party association, Timeline `land_records`, and Connected Profiles rules stay on the profiles store; this sidecar is the typed legal/parcel layer.

## Practical queries

1. **Title chain** — chronological `warranty_deed` / `quitclaim_deed` edges (`grantee` of N → `grantor` of N+1).
2. **Priority stack** — active encumbrance instruments ordered by `priority_rank` (tax liens typically senior to mortgages).
3. **Use constraints** — join `zoning_order`, `easement`, `restrictive_covenant` on `parcel_id`.

## OKCR bridge

`re_instrument.okcr_type_code` holds raw OKCR codes (`WD`, `MTG`, `REL MTG`, …).  
`mapOkcrTypeToInstrumentType()` in `okcrInstrumentMap.ts` maps them to `instrument_type`.  
Glossary: `docs/okcr-instrument-glossary.md`.

## Guardrails

- Fixture seed parcel `parcel:ok-bryan-example-001` is **not** Assessor-verified ownership.
- Leasing-manager / directory attorney listings ≠ deed `grantor`/`grantee` without OKCR/Assessor evidence.
- Attorney `role_type` edges at low confidence are directory context only.

## Bryan County seed (FIPS 40013)

`seeds/bryan_county_ok_slice.sql` loads Oklahoma authorities (Statute of Frauds 15 O.S. § 136, Titles 16/41/42/46/68, Bryan Clerk, Durant zoning stub), one illustrative easement instrument, and sample edges including `region:bryan-county-oklahoma` as `governing_body` and a low-confidence `attorney` join to `firm:burrage-law-firm-pllc`.

## Init

```bash
source ~/.nvm/nvm.sh
cd /home/techno/Dev/webDev/ai-research-tool
node scripts/init-real-estate-law-sidecar.mjs --seed
node scripts/smoke/smoke_real_estate_law_sidecar.mjs
```
