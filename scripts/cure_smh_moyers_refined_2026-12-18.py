#!/usr/bin/env python3
"""SMH Moyers refined tree: null CRD 7350, wholly-owned/AUM language, Lisa Haley."""
from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import datetime, timezone

DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
CORPUS = "smh-moyers-refined-2026-12-18"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

IDS = {
    "smhInc": "61c7edf4-7e18-4701-bc70-3370344a581b",
    "advisors": "7a489e56-9d00-45ff-ba16-86c35590b7ca",
    "investments": "aef95f36-cbfc-4cdb-928c-2376b360e660",
    "moyers": "7cde8361-6ed3-48ed-b058-111f21bf6d02",
    "sanders": "b0b0316e-a4c0-4037-85fb-1017adc1b64e",
    "dwayne": "3b2e83f1-de73-49ad-abb8-2a600ed95f2f",
}

ADVISORS_SUMMARY = """**SMH Capital Advisors LLC** is an SEC-registered investment adviser (CRD **#108344**, IA SEC **#801-54089**), IA scope **ACTIVE**, Fort Worth / Weatherford, TX. Office addresses include **4200 S. Hulen St., Suite 534, Fort Worth, TX 76109** and **101 York Ave., Weatherford, TX 76086**. SEC IA registration effective **1997-06-06**. Regulatory AUM ≈ **$503M** (Form ADV Item 5.F · **$503,081,102**).

**Wholly owned** by **Moyers Organization LLC**. Sister dual-registrant: broker-dealer **SMH Capital Investments LLC** (CRD **#24535**).

**Key officers**
- **Dwayne Alan Moyers** (CRD **#1850654**) — President / CIO
- **Lisa Celeste Haley** (CRD **#4579362**) — CCO / VP & Portfolio Manager

Former / other names on this CRD: SMH CAPITAL ADVISORS, INC. · CUMMER MOYERS CAPITAL ADVISORS INC · KISSINGER FINANCIAL SERVICES · SMH ASSET MANAGEMENT (plus other BrokerCheck otherNames).

**Distinct from** Houston **Sanders Morris LLC** (CRD **#20580**, Tectonic Financial) and from unverified extraction stub **SMH Incorporated** (no confirmed CRD on that card).

## Timeline

- **1997-06-06** — SEC IA registration approved (CRD 108344). [brokercheck]
- **2026-03-19** — Form ADV filing date on BrokerCheck firm record. [brokercheck]
- **~2026** — Regulatory AUM **$503,081,102** (ADV Item 5.F). [sec-adv]
"""

INVESTMENTS_SUMMARY = """**SMH Capital Investments LLC** is a FINRA/SEC broker-dealer (CRD **#24535**, BD SEC **#8-40904**), BrokerCheck **ACTIVE**, Fort Worth / Weatherford, TX (**4200 S. Hulen, Suite 534** / **101 York Ave.**). FINRA approval **1989-07-13**. Alias / former: **WESTPORT RESOURCES INVESTMENT SERVICES, INC.**

**Owned by Moyers Organization LLC** (Schedule A OWNER). Sister affiliate of RIA **SMH Capital Advisors LLC** (CRD **#108344**).

**Key officers**
- **Dwayne Alan Moyers** (CRD **#1850654**) — CEO / CCO / FINOP
- **Lisa Celeste Haley** (CRD **#4579362**) — CCO / VP (executive management; BD registered since **2018-08-06**)

**Distinct from** Sanders Morris LLC / historical SMH Capital Inc. (CRD **#20580**).

## Timeline

- **1989-07-13** — FINRA registration approval (CRD 24535). [brokercheck]
- **2018-06-18** — Firm record formed-date for LLC entity. [brokercheck]
- **2018-08-06** — Dwayne Alan Moyers as CEO/CCO/FINOP (current). [brokercheck]
"""

MOYERS_SUMMARY = """**Moyers Organization LLC** is the Dwayne Moyers–controlled holding company for the Fort Worth / Weatherford SMH dual-registrant group:

- **SMH Capital Advisors LLC** (RIA · CRD **#108344** · IA SEC **#801-54089** · AUM ≈ **$503M**) — wholly owned
- **SMH Capital Investments LLC** (BD · CRD **#24535** · BD SEC **#8-40904**) — owned by Moyers Organization LLC

**Owner / control:** **Dwayne Alan Moyers** (CRD **#1850654**). Shared OpCo offices at Fort Worth / Weatherford, TX.

**Key OpCo officers:** Dwayne — President/CIO (RIA) and CEO/CCO/FINOP (BD); **Lisa Celeste Haley** (CRD **#4579362**) — CCO / VP & Portfolio Manager on both entities.

**Not** the Houston Sanders Morris / SMH Capital Inc. lineage (CRD **#20580**, under Tectonic Financial). Do not merge on the shared “SMH” acronym.

## Timeline

- **Ownership** — Schedule A OWNER of SMH Capital Investments LLC (FINRA Direct Owners). [brokercheck]
"""

SMH_INC_SUMMARY = """**SMH Incorporated** (`firm:smh-incorporated`) is an **unverified extraction artifact / lexical collision stub**.

No confirmed BrokerCheck match is retained on this card under the legal name + CRD pairing previously attached (**CRD 7350** cleared). Treat any historical CRD **7350** / “SMH INCORPORATED” Colorado BD hit as **unconfirmed for this profile** — do not re-attach `finra_crd` without an exact legal-name + CRD verification pass accepted by curation.

**Unrelated to** the live Moyers Fort Worth group and to Houston Sanders Morris:

| Peer | CRD | Notes |
|------|-----|-------|
| SMH Capital Advisors LLC | 108344 | Moyers Fort Worth RIA |
| SMH Capital Investments LLC | 24535 | Moyers Fort Worth BD |
| Sanders Morris LLC | 20580 | Houston / Tectonic lineage |
| SMART SA / Swatch / Smart car | — | Acronym false positives — no edges |

Soft `LEXICAL_COLLISION_ONLY` ties mark name-collision peers only. Do not create ownership edges from the bare acronym “SMH”.

## Timeline

- **Curation** — CRD identifiers nulled; flagged `unverifiedCollision` / extraction artifact (`smh-moyers-refined-2026-12-18`).
"""

LISA_SUMMARY = """**Lisa Celeste Haley** (CRD **#4579362**) is Chief Compliance Officer, Vice President, and Portfolio Manager for the Moyers-controlled SMH dual-registrant group in Fort Worth / Weatherford, TX.

**Current registrations**
- **SMH Capital Advisors LLC** (CRD **#108344**) — IA · since **2007-09-18** · CCO / VP & Portfolio Manager
- **SMH Capital Investments LLC** (CRD **#24535**) — BD · since **2018-08-06** · CCO / VP (executive management)

Promoted to VP & Portfolio Manager at SMH Capital Advisors in **July 2023** (prior COO / Institutional Advisor tenure). Also serves on Catalyst/SMH High Income Fund (HIIFX) management team (from **2023-11**).

Other names: Lisa Celeste Cox · Lisa Celeste Walker. BrokerCheck: Active / IA Active.

## Timeline

- **2007-09-18** — IA registration with SMH Capital Advisors LLC (CRD 108344). [brokercheck]
- **2018-08-06** — BD registration with SMH Capital Investments LLC (CRD 24535). [brokercheck]
- **2023-07** — Promoted VP & Portfolio Manager / CCO (firm site). [smhca.com]
"""


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", (s or "").lower())).strip()


def merge_meta(raw: str | None, patch: dict) -> str:
    try:
        meta = json.loads(raw or "{}") or {}
    except Exception:
        meta = {}
    # allow explicit null clears
    for k, v in patch.items():
        if v is None and k in meta:
            del meta[k]
        elif v is None:
            continue
        else:
            meta[k] = v
    corpora = meta.get("corpora") or []
    if isinstance(corpora, list) and CORPUS not in corpora:
        corpora = list(corpora) + [CORPUS]
        meta["corpora"] = corpora
    meta["userTouchedAt"] = NOW
    return json.dumps(meta, ensure_ascii=False)


def ensure_alias(cur, profile_id: str, alias: str, alias_kind: str = "name") -> None:
    a = (alias or "").strip()
    if not a:
        return
    n = norm(a)
    if not n:
        return
    row = cur.execute(
        "SELECT 1 FROM profile_aliases WHERE profile_id=? AND normalized_alias=? LIMIT 1",
        (profile_id, n),
    ).fetchone()
    if row:
        return
    cur.execute(
        """INSERT INTO profile_aliases (id, profile_id, alias, normalized_alias, alias_kind, confidence, source_corpus)
           VALUES (?, ?, ?, ?, ?, 0.99, ?)""",
        (str(uuid.uuid4()), profile_id, a, n, alias_kind, CORPUS),
    )


def ensure_identifier(cur, profile_id: str, scheme: str, value: str) -> None:
    v = str(value).strip()
    n = norm(v).replace(" ", "")
    row = cur.execute(
        "SELECT 1 FROM profile_identifiers WHERE profile_id=? AND scheme=? AND normalized_value=? LIMIT 1",
        (profile_id, scheme, n),
    ).fetchone()
    if row:
        return
    # also skip if another profile already holds unique finra_crd
    if scheme == "finra_crd":
        other = cur.execute(
            "SELECT profile_id FROM profile_identifiers WHERE scheme=? AND normalized_value=? LIMIT 1",
            (scheme, n),
        ).fetchone()
        if other and other[0] != profile_id:
            print(f"  SKIP ident {scheme}={v} already on {other[0]}")
            return
    cur.execute(
        """INSERT INTO profile_identifiers (id, profile_id, scheme, value, normalized_value, source_corpus)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (str(uuid.uuid4()), profile_id, scheme, v, n, CORPUS),
    )


def ensure_link(
    cur,
    from_id: str,
    to_id: str,
    relation_type: str,
    role_label: str | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    evidence_note: str | None = None,
) -> None:
    # match open same-type link
    row = cur.execute(
        """SELECT id, role_label FROM profile_links
           WHERE from_profile_id=? AND to_profile_id=? AND relation_type=?
             AND (end_date IS NULL OR end_date='')
           LIMIT 1""",
        (from_id, to_id, relation_type),
    ).fetchone()
    if row:
        link_id, old_role = row
        if role_label and old_role != role_label:
            cur.execute(
                "UPDATE profile_links SET role_label=?, evidence_note=COALESCE(?, evidence_note), source_corpus=?, updated_at=? WHERE id=?",
                (role_label, evidence_note, CORPUS, NOW, link_id),
            )
            print(f"  UPDATED link {relation_type} role → {role_label}")
        return
    dedupe = f"{from_id}|{to_id}|{relation_type}|{role_label or ''}|{start_date or ''}"
    angle = "financial"
    if relation_type in ("registered_at",):
        angle = "regulatory_finra"
    elif relation_type in ("owned_by", "business_tie"):
        angle = "corporate"
    cur.execute(
        """INSERT INTO profile_links (
             id, dedupe_key, from_profile_id, to_profile_id, relation_type, role_label,
             start_date, end_date, status, confidence, angle, source_corpus, source_record_id,
             evidence_note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'verified', 0.99, ?, ?, NULL, ?, ?, ?)""",
        (
            str(uuid.uuid4()),
            dedupe,
            from_id,
            to_id,
            relation_type,
            role_label,
            start_date,
            end_date,
            angle,
            CORPUS,
            evidence_note,
            NOW,
            NOW,
        ),
    )
    print(f"  INSERT link {relation_type} {role_label}")


def patch_summary_meta(cur, profile_id: str, summary: str, meta_patch: dict) -> None:
    row = cur.execute("SELECT metadata_json FROM profiles WHERE id=?", (profile_id,)).fetchone()
    meta = merge_meta(row[0] if row else None, meta_patch)
    cur.execute(
        "UPDATE profiles SET summary=?, metadata_json=?, updated_at=? WHERE id=?",
        (summary, meta, NOW, profile_id),
    )


def create_lisa(cur) -> str:
    # existing by CRD?
    row = cur.execute(
        """SELECT p.id, p.slug FROM profiles p
           JOIN profile_identifiers i ON i.profile_id=p.id
           WHERE i.scheme='finra_crd' AND i.normalized_value='4579362' LIMIT 1"""
    ).fetchone()
    if row:
        print(f"  Lisa exists {row[1]} {row[0]}")
        return row[0]
    row = cur.execute(
        "SELECT id FROM profiles WHERE slug=? LIMIT 1", ("person:lisa-celeste-haley",)
    ).fetchone()
    if row:
        print(f"  Lisa slug exists {row[0]}")
        return row[0]

    pid = str(uuid.uuid4())
    name = "Lisa Celeste Haley"
    slug = "person:lisa-celeste-haley"
    meta = {
        "finraCrd": "4579362",
        "finraBcScope": "Active",
        "finraIaScope": "Active",
        "corpora": [CORPUS],
        "summaryLocked": True,
        "ollamaEnrichSkip": True,
        "researchFillAllSkip": True,
        "userTouchedAt": NOW,
        "crdSourceClass": "finra_ia",
        "hasFinraData": True,
        "hasSecData": True,
    }
    cur.execute(
        """INSERT INTO profiles (
             id, slug, profile_type, name, normalized_name, status, summary,
             start_date, end_date, metadata_json, created_at, updated_at
           ) VALUES (?, ?, 'person', ?, ?, 'active', ?, NULL, NULL, ?, ?, ?)""",
        (pid, slug, name, norm(name), LISA_SUMMARY, json.dumps(meta), NOW, NOW),
    )
    ensure_identifier(cur, pid, "finra_crd", "4579362")
    for a in ("Lisa Haley", "LISA CELESTE HALEY", "LISA CELESTE COX", "LISA CELESTE WALKER", "Lisa Celeste Cox", "Lisa Celeste Walker"):
        ensure_alias(cur, pid, a)
    print(f"  CREATED Lisa {pid}")
    return pid


def main() -> None:
    db = sqlite3.connect(DB, timeout=60)
    db.execute("PRAGMA busy_timeout=60000")
    cur = db.cursor()

    print("== 1. Null CRD 7350 on firm:smh-incorporated ==")
    smh = IDS["smhInc"]
    deleted = cur.execute(
        "DELETE FROM profile_identifiers WHERE profile_id=? AND scheme='finra_crd' AND normalized_value='7350'",
        (smh,),
    ).rowcount
    print(f"  deleted finra_crd rows: {deleted}")
    # clear any residual 7350 identifiers
    deleted2 = cur.execute(
        "DELETE FROM profile_identifiers WHERE profile_id=? AND value IN ('7350','CRD 7350','#7350')",
        (smh,),
    ).rowcount
    print(f"  deleted residual: {deleted2}")

    row = cur.execute("SELECT metadata_json FROM profiles WHERE id=?", (smh,)).fetchone()
    try:
        meta = json.loads(row[0] or "{}") if row else {}
    except Exception:
        meta = {}
    for k in (
        "finraCrd",
        "finraBcScope",
        "finraIaScope",
        "bdSecNumber",
        "iaSecNumber",
        "hasFinraData",
        "hasSecData",
        "hasFinra",
        "crdSourceClass",
        "crdSourceClassCorpus",
        "finraVisualizerUrl",
        "finraLastSyncedAt",
        "finraFirmType",
        "finraFormedState",
        "finraFirmSize",
        "finraFirmStatus",
        "finraDistrict",
        "finraApprovedDate",
        "finraPhone",
        "disclosureFlag",
        "iaDisclosureFlag",
    ):
        meta.pop(k, None)
    meta["unverifiedCollision"] = True
    meta["extractionArtifact"] = True
    meta["us_finra_crd"] = None
    meta["finraCrdClearedReason"] = (
        "User-refined handoff 2026-12-18: no confirmed BrokerCheck match retained under this legal name + CRD; treat as extraction artifact"
    )
    meta["finraCrdClearedAt"] = NOW
    meta["summaryLocked"] = True
    meta["ollamaEnrichSkip"] = True
    meta["researchFillAllSkip"] = True
    corpora = meta.get("corpora") or []
    if CORPUS not in corpora:
        corpora = list(corpora) + [CORPUS]
    meta["corpora"] = corpora
    meta["userTouchedAt"] = NOW
    cur.execute(
        "UPDATE profiles SET summary=?, metadata_json=?, status='inactive', updated_at=? WHERE id=?",
        (SMH_INC_SUMMARY, json.dumps(meta, ensure_ascii=False), NOW, smh),
    )
    print("  smh-incorporated CRD nulled + unverified flag")

    print("== 2. Refine Moyers / Advisors / Investments summaries + ownership labels ==")
    patch_summary_meta(
        cur,
        IDS["advisors"],
        ADVISORS_SUMMARY,
        {
            "summaryLocked": True,
            "ollamaEnrichSkip": True,
            "researchFillAllSkip": True,
            "regulatoryAumUsd": 503081102,
            "regulatoryAumNote": "Form ADV Item 5.F ~$503,081,102",
            "ownershipNote": "Wholly owned by Moyers Organization LLC",
        },
    )
    patch_summary_meta(
        cur,
        IDS["investments"],
        INVESTMENTS_SUMMARY,
        {
            "summaryLocked": True,
            "ollamaEnrichSkip": True,
            "researchFillAllSkip": True,
            "ownershipNote": "Owned by Moyers Organization LLC (Schedule A OWNER)",
        },
    )
    patch_summary_meta(
        cur,
        IDS["moyers"],
        MOYERS_SUMMARY,
        {
            "summaryLocked": True,
            "ollamaEnrichSkip": True,
            "researchFillAllSkip": True,
            "entityKind": "holding_company",
        },
    )

    # Advisors aliases from handoff
    for a in (
        "SMH CAPITAL ADVISORS, INC.",
        "SMH Capital Advisors, Inc.",
        "CUMMER MOYERS CAPITAL ADVISORS INC",
        "Cummer Moyers Capital Advisors Inc",
        "KISSINGER FINANCIAL SERVICES",
        "Kissinger Financial Services",
        "SMH ASSET MANAGEMENT",
        "SMH Asset Management",
    ):
        ensure_alias(cur, IDS["advisors"], a, "former_name" if "INC" in a.upper() or "KISSINGER" in a.upper() or "ASSET" in a.upper() else "name")

    ensure_alias(cur, IDS["investments"], "WESTPORT RESOURCES INVESTMENT SERVICES, INC.", "former_name")
    ensure_alias(cur, IDS["investments"], "Westport Resources Investment Services, Inc.", "former_name")

    # owned_by role labels: wholly owned / owned by
    ensure_link(
        cur,
        IDS["advisors"],
        IDS["moyers"],
        "owned_by",
        "Wholly owned by Moyers Organization LLC",
        evidence_note="Curated ADV/Schedule A common control; wholly owned (user-refined handoff)",
    )
    ensure_link(
        cur,
        IDS["investments"],
        IDS["moyers"],
        "owned_by",
        "Owned by Moyers Organization LLC (Schedule A OWNER)",
        evidence_note="FINRA Direct Owners: MOYERS ORGANIZATION LLC OWNER",
    )
    # HoldCo owned_by controlling person (Ownership climb person → HoldCo → OpCos)
    ensure_link(
        cur,
        IDS["moyers"],
        IDS["dwayne"],
        "owned_by",
        "Controlled by Dwayne Alan Moyers (principal)",
        evidence_note="Principal shareholder / control person of Moyers Organization LLC",
    )
    ensure_link(
        cur,
        IDS["dwayne"],
        IDS["moyers"],
        "business_tie",
        "PRINCIPAL_SHAREHOLDER",
        evidence_note="Dwayne controls Moyers Organization LLC",
    )
    ensure_link(
        cur,
        IDS["dwayne"],
        IDS["advisors"],
        "employed_by",
        "President / CIO",
        evidence_note="Form ADV / firm site: President & Chief Investment Officer",
    )
    ensure_link(
        cur,
        IDS["dwayne"],
        IDS["investments"],
        "employed_by",
        "CEO/CCO/FINOP",
        start_date="2018-08-06",
        evidence_note="FINRA Direct Owners / current employment",
    )
    ensure_link(
        cur,
        IDS["dwayne"],
        IDS["moyers"],
        "employed_by",
        "Principal",
        evidence_note="Control person of HoldCo",
    )

    print("== 3. Create / link Lisa Celeste Haley CRD 4579362 ==")
    lisa = create_lisa(cur)
    IDS["lisa"] = lisa
    patch_summary_meta(
        cur,
        lisa,
        LISA_SUMMARY,
        {
            "finraCrd": "4579362",
            "finraBcScope": "Active",
            "finraIaScope": "Active",
            "summaryLocked": True,
            "ollamaEnrichSkip": True,
            "researchFillAllSkip": True,
        },
    )
    ensure_identifier(cur, lisa, "finra_crd", "4579362")
    ensure_link(
        cur,
        lisa,
        IDS["advisors"],
        "employed_by",
        "CCO / VP & Portfolio Manager",
        start_date="2007-09-18",
        evidence_note="IAPD/BrokerCheck IA at 108344; firm site CCO/VP/PM",
    )
    ensure_link(
        cur,
        lisa,
        IDS["investments"],
        "employed_by",
        "CCO / VP",
        start_date="2018-08-06",
        evidence_note="BrokerCheck BD at 24535; executive management both entities",
    )
    ensure_link(
        cur,
        lisa,
        IDS["advisors"],
        "registered_at",
        "Current registration",
        start_date="2007-09-18",
        evidence_note="status=current; CRD# 4579362; firmCrd=108344; iaOnly=Y",
    )
    ensure_link(
        cur,
        lisa,
        IDS["investments"],
        "registered_at",
        "Current registration",
        start_date="2018-08-06",
        evidence_note="status=current; CRD# 4579362; firmCrd=24535",
    )

    print("== 4. Guardrails: no Sanders↔Moyers owned_by; no SMART ==")
    bad = cur.execute(
        """SELECT a.slug, l.relation_type, b.slug, l.role_label FROM profile_links l
           JOIN profiles a ON a.id=l.from_profile_id
           JOIN profiles b ON b.id=l.to_profile_id
           WHERE l.relation_type='owned_by'
             AND (
               (a.slug='firm:sanders-morris-llc' AND b.slug IN ('firm:moyers-organization-llc','firm:smh-capital-advisors-llc','firm:smh-capital-investments-llc','person:dwayne-alan-moyers'))
               OR (b.slug='firm:sanders-morris-llc' AND a.slug IN ('firm:moyers-organization-llc','firm:smh-capital-advisors-llc','firm:smh-capital-investments-llc','person:dwayne-alan-moyers'))
             )"""
    ).fetchall()
    print(f"  Sanders↔Moyers owned_by count: {len(bad)} (expect 0)")
    for r in bad:
        print("  BAD", r)

    smart = cur.execute(
        """SELECT a.slug, l.relation_type, b.slug, l.role_label FROM profile_links l
           JOIN profiles a ON a.id=l.from_profile_id
           JOIN profiles b ON b.id=l.to_profile_id
           WHERE (a.slug LIKE '%smh%' OR b.slug LIKE '%smh%' OR a.slug LIKE '%moyers%' OR b.slug LIKE '%moyers%')
             AND (a.slug LIKE '%smart%' OR b.slug LIKE '%smart%' OR a.slug LIKE '%swatch%' OR b.slug LIKE '%swatch%')"""
    ).fetchall()
    print(f"  SMART/Swatch edges on SMH/Moyers: {len(smart)} (expect 0)")

    # verify 7350 gone
    left = cur.execute(
        "SELECT scheme, value FROM profile_identifiers WHERE profile_id=?",
        (smh,),
    ).fetchall()
    print("  smh-incorporated identifiers left:", left)
    meta_chk = json.loads(
        cur.execute("SELECT metadata_json FROM profiles WHERE id=?", (smh,)).fetchone()[0]
    )
    print("  smh meta finraCrd:", meta_chk.get("finraCrd"), "unverified:", meta_chk.get("unverifiedCollision"))

    db.commit()
    print("DONE", CORPUS)
    db.close()


if __name__ == "__main__":
    main()
