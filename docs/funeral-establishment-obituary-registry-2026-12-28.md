# Funeral establishment + obituary registry (OK/TX first)

## Use case (this stack)
Internal profiles / genealogy densify on techno — **not** a public consumer search product. Obituary text is evidence for person cards; funeral homes are `firm` (or chapel `structure`) with strong IDs. Prefer licensing feeds + CMS templates over one-off site scrapes. Respect robots.txt / ToS; Dignity/Legacy often **403** to bots.

## Strong identifiers
| Scheme | Scope | Source |
|--------|--------|--------|
| `ok_funeral_est` | OK establishment license # | Oklahoma Funeral Board (Thentia) [portal](https://ofb.portalus.thentiacloud.net/webs/portal/#/) via [Service OK link-out](https://oklahoma.gov/service/linkout/ofb/portal.html) |
| `tx_funeral_est` | TX establishment / embalming / crematory license # | Texas Funeral Service Commission spreadsheet (License Search & Verification mailing-list order, **$35**) — [TFSC](https://tfsc.texas.gov/funeral-service-licensing/individual-licensing/license-search-verification/) |
| `google_place_id` | Stable place across rebrand/merge | Google Places API from licensed address → website, phone, lat/lng |
| `irs_ein` / `lei` | Optional org spine | Cross-state parent when known |

Profiles: one **establishment** row/card per state license + physical address. Multi-location groups (SCI / Dignity, regional) → parent `firm` with many establishments / domains.

## Capture strategy (CMS-first)
Fingerprint domain → one parser per vendor:

| Vendor | Signal | Capture |
|--------|--------|---------|
| Tukios / Batesville | Shared DOM, JSON-LD, sitemaps | Template scraper across client domains |
| Frazer / Tribute Archive | `fh-` org IDs, Frazer templates | Map est → fh-id; archive backfill |
| Legacy.com | `fh-` + newspaper partners | Historical backfill (slower than FH site) |
| FrontRunner / FuneralOne / Passare | Footer / CDN / API hosts | Route domain to vendor template |

Script: `scripts/funeral/fingerprint_funeral_cms.mjs`

## Data model (SQLite)
Path: `.data/funeral/funeral_registry.sqlite` (separate from `profiles.sqlite`; link via profile_id / schemes).

- `establishments` — state, license_id, name, address, status, google_place_id, website, phone, lat, lng, parent_org_name, profile_id
- `domains_and_feeds` — establishment_id M:N domain, cms_vendor, feed_url, sitemap_url, robots_ok, last_fingerprint_at
- `obituaries` — establishment_id, deceased_name, death_date, publish_date, source_url, cms_vendor, raw_json, person_profile_id
- `cms_fingerprints` — domain, vendor, evidence_json, checked_at

Init: `node scripts/funeral/init_funeral_registry.mjs`

## Pipeline order
1. **OK** — browser/Playwright pull of active establishments from Thentia (curl often **403**).
2. **TX** — import TFSC spreadsheet when purchased/received.
3. **Places** — geocode each address → `google_place_id` + website/phone.
4. **Fingerprint** — CMS vendor per website.
5. **Obits** — vendor-template collectors; wire hits into strict obit research / person hydrate (existing `run-obituary-strict-ollama.mjs` + obituary-first crawl).
6. **Profiles** — mint/update `firm:` with `ok_funeral_est` / `tx_funeral_est` / `google_place_id`; chapels as `structure:` when needed; parent SCI/Dignity as ownership group.

## Caveats
- No bulk obituary download existed before this scaffold (only evidence-gated Ollama runner).
- Aggregators block aggressive scrape; prefer sitemaps/RSS and licensed feeds for commercial redistribution.
- Keep establishments ≠ parent websites (many licenses → one domain).

## Related
- `topics/obituary-strict-ollama-research.md`
- `scripts/run-obituary-strict-ollama.mjs`
- Identifier schemes in `types.ts` / `identifierSchemePolicy.ts`
