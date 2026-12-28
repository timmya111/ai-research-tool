# Firm ID Schemes Registry (2026-12-27)

Lookup-table design for every firm registry ID — Postgres/pgvector stacks + ART live encode.

## Decision
- Do **not** grow a Postgres ENUM for every country. Use `firm_id_schemes` TEXT PK + seed JSON.
- ART keeps a **small** first-class `IdentifierScheme` enum; most foreign regs → `source_id` with hyphen prefix (`es-cif:`, `jp-houjin:`, `th-dbd:`, …).
- **Truly global** IDs: `lei`, `duns`, `permid`, `wikidata`, `ror`, `bic_swift`, (+ security-level `isin`/`figi`/`cusip`/`sedol`).
- Everything else is **jurisdiction-scoped** — pair with country / `jurisdiction`.

## Ticker rule
- Display: `USA NASDAQ:AAPL` / `ES BME:TUB`
- Canonical `normalized_value`: `US:XNAS:AAPL` / `ES:XMAD:TUB` (ISO-3166-1 + ISO 10383 MIC + symbol)
- Never use index names (S&P500, DJIA) as the exchange token

## Coverage in this seed
**124** schemes — GLOBAL: 13, North America: 24, Europe: 50, Asia-Pacific: 11, ASEAN: 10, Oceania: 3, Middle East: 4, Latin America: 4, Africa: 1, Offshore: 2, INTERNAL: 1, OTHER: 1

## Files
- `firm_id_schemes.json` — machine seed
- `firm_identifiers_pg.sql` — Postgres DDL + seed INSERTs
- Live ART practice: `topics/country-specific-corporate-ids.md`, `topics/global-identifier-taxonomy.md`

## Merge / pgvector
1. Exact join on authoritative `(scheme, normalized_value)` first
2. Vector similarity on name/summary only when no authoritative ID hit
3. Exclude `domain` / `source_id` / `other_registry` from auto-merge
