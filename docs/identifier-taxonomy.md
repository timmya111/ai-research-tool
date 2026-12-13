# Global identifier taxonomy (profiles)

Hybrid model for `profile_identifiers`: a small first-class `IdentifierScheme` enum plus catch-all `source_id` values whose **prefix** names the registry.

See design: soft validation, bare-scheme remap, dual-read aliases, and promotion criteria.

## Write path (`addIdentifier`)

1. **`softValidateIdentifier`** — remap bare cross-border schemes; emit shape/checksum warnings.
2. **`resolveIdentifierSchemeForProfileType`** — type allowlist / unknown-scheme reject.
3. Normalize (existing digit-strip / ticker rules).
4. `INSERT OR IGNORE`.

Bare `lei` / `duns` / `swift` / `bic` / `giin` / `permid` **always** remap to `source_id` with canonical prefixes (`lei:`, `duns:`, `swift:`, `giin:`, `permid:`). Remap is **not** gated by `PROFILES_IDENTIFIER_SOFT_VALIDATE` (that env only quiets non-remap warnings).

`addIdentifier` does **not** mirror `metadata.lei` / `uic` / `permid` — cure scripts / `suggestEncode` own those.

## Canonical `source_id` prefixes (aliases dual-read)

| Canonical | Alias |
| --- | --- |
| `uk-companies-house:` | `uk-ch:` |
| `bg-uic:` | `bg-eik:` |
| `permid:` | `lseg-permid:` |
| `swift:` | `bic:` |
| `ny-dos:` | `nys-dos:` |

Write-normalize of aliases (`promoteAliases` / `normalizeSchemes`) defaults **off**. Read equality uses `canonicalizeSourceIdPrefix` / `SCHEME_CANONICAL_MAP`.

## Soft validation highlights

| Input | Behavior |
| --- | --- |
| Bare `lei` / `duns` / `swift` / `bic` / `giin` / `permid` | → `source_id` + prefix; `ok:true` |
| `source_id` `lei:{20}` | Uppercase local; checksum **warn** only |
| `national_tin` / `national_id` `cc:value` | OK |
| Same without `:` but `^[a-z]{2}\d` | Warn + normalize to `cc:rest` |
| `driver_license` bare | `ok:false` — require `cc\|state:value` |

## Promotion to first-class (deferred)

Promote a `source_id` prefix (e.g. LEI) only when roughly ≥500 live rows **or** explicit merge-key need, plus stable grammar, type allowlist, UI label, and dual-read plan. At current LEI volume, keep `source_id` `lei:`.

## Out of scope here

- Jurisdiction registry seed (PR2)
- Civil PII redaction / merge exclusion (PR3)
- Orphan bare-scheme conversion (PR4)
