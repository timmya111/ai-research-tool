# Practice: Multi-firm FINOP / CCO primary_base (vs firm_branch_context)

When a broker or shared compliance officer holds **dozens of concurrent Current registrations** (contract FINOP, PFO/POO, CCO), FINRA BrokerCheck lists the **branch/HQ address of each firm**, not where the person physically sits day-to-day. Do not let firm HQs pollute the person graph.

**Worked example:** `person:daniel-eugene-legaye` — `docs/handoff-legaye-primary-base-hygiene-2026-12-23.md` · `scripts/cure_legaye_primary_base_hygiene_2026-12-23.mjs`

---

## 1. Registered office & private-residence rules (BrokerCheck / IAPD)

* **Compare `branch` vs `HQ` across active firms.** If registered at many firms across many states, look for a **single recurring city/ZIP** where they list a branch or their **own sole-proprietor / RIA / consulting firm**.
* **RSL / Non-Branch Exception (FINRA Rule 3110.19, effective 2024-06-01):** firms may designate a home office as a **Residential Supervisory Location (RSL)** — an unregistered non-branch location. BrokerCheck generally **does not display street addresses** for unregistered/non-branch offices or RSLs. City/state only (e.g. `Dallas, TX`) often means home/remote or non-branch — still **firm context**, not proven residence.
* **SEC Form ADV (dual-registered):** IAPD (`adviserinfo.sec.gov`) IAR filings / Form ADV Part 2B brochure supplement often name primary office city, supervising office, and **Other Business Activities (OBAs)**.

## 2. Form U4 Outside Business Activities (OBA)

* BrokerCheck **Other Business Activities** (Detailed Report): contract FINOPs/CCOs almost always own an **LLC or compliance-consulting firm**. The state where that entity is **formed and domiciled**, plus its **registered principal office**, is usually their real physical base.

## 3. State & county filings (highest confidence)

* **SOS filings:** OBA consulting LLC (or personal name) — **Principal Office** and **Managing Member** address; filter out commercial registered agents (CT Corp, Northwest Registered Agent, etc.).
* **State licensing / CPA / bar:** many FINOPs/CCOs hold CPA or bar credentials; boards publish a single primary business city/mailing address.
* **CAD & voter/deed records:** match full middle name + city for personal residence — kept **strictly separate** from firm HQs.

## 4. Graph hygiene rule

| Store as | Where | Do not |
| --- | --- | --- |
| `firm_branch_context` | `registered_at` edge (`evidenceNote` / `addrRole=firm_branch_context`) | Copy firm HQ/branch onto person `profile_locations` as residence/primary office |
| `primary_base (inferred)` | `metadata.primaryBase` + optional person loc `role=associated` | Stamp every BrokerCheck city as person residence |
| OBA consulting firm | Own firm profile + `employed_by` / `business_tie` | Treat OBA LLC as a BD registration |

`metadata.primaryBase` shape (minimum):

```json
{
  "city": "The Woodlands, TX",
  "address": "…",
  "inferred": true,
  "confidence": 0.9,
  "sourceType": "oba_filing+sos_principal_office",
  "obaEntity": "…",
  "obaSlug": "firm:…",
  "txSosFile": "…"
}
```

`sourceType` values: `oba_filing`, `sos_principal_office`, `oba_filing+sos_principal_office`, `iapd_adv`, `cpa_bar_registry`, `cad_deed` (residence only when corroborated).

Soft personal OBAs (rental, eBay, hobby) → notes until CAD/deed confirms; never invent kinship or residence from firm cities alone.
