#!/usr/bin/env python3
"""Clear false 2017 dissolution on firm:lakeview-loan-servicing-llc; keep deed TL."""
from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone

DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
CORPUS = "lakeview-loan-servicing-active-2026-12-18"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

PID = "a3606282-f81e-4f4a-9e31-6f64d69d28b8"
BAYVIEW = "b30befa1-d738-4473-9dda-5adc8a2cbe69"
GUILD = "19c2e8a4-7dc8-4382-9bd5-399d94dd66c2"
NATIONSTAR = "43195995-e12e-465f-853c-69974f748822"

SUMMARY = """**Lakeview Loan Servicing LLC** is an **active** U.S. mortgage loan servicer headquartered at **4425 Ponce de Leon Blvd, Coral Gables, FL 33146**. Texas SOS foreign registration **file 0801363252** (charter/registration **2010-12-30**) is a registration identifier — **not** a dissolution.

Lakeview is a **Bayview Asset Management** platform affiliate (Coral Gables). It sits alongside **Guild Mortgage Company LLC** as a sister Bayview-platform OpCo after the **2025-11-28** Guild take-private — **separate legal entities** (`DO_NOT_MERGE`). Named-party status on county assignments/releases (including Guild-, Rocket-, and UWM-originated loans assigned into Lakeview) is **secondary-market / servicing activity**, not corporate ownership.

County land-record volume is expected for a large servicer (15k+ timeline filing nodes). Keep those rows as independent grantor/grantee deed nodes; do **not** promote them to `owned_by` edges.

## Timeline

- **2010-12-30** — Texas SOS registration / charter (file **0801363252**); HQ listed **4425 Ponce de Leon Blvd Ste 250, Coral Gables, FL 33146**. [tx-sos]
- **2010s–present** — Active mortgage loan servicing platform; affiliated with **Bayview Asset Management**. [bayview-platform]
- **2025–2026** — Continues to appear as grantor/grantee on Dallas County (and other) mortgage assignments, releases, modifications, and deeds of trust — evidence of ongoing operations. [land_records]
"""


def merge_meta(raw: str | None, patch: dict) -> str:
    try:
        meta = json.loads(raw or "{}") or {}
    except Exception:
        meta = {}
    for k, v in patch.items():
        if v is None and k in meta:
            del meta[k]
        elif v is None:
            continue
        else:
            meta[k] = v
    corpora = meta.get("corpora") or []
    if isinstance(corpora, list) and CORPUS not in corpora:
        meta["corpora"] = list(corpora) + [CORPUS]
    meta["userTouchedAt"] = NOW
    return json.dumps(meta, ensure_ascii=False)


def main() -> None:
    db = sqlite3.connect(DB, timeout=60)
    db.execute("PRAGMA busy_timeout=60000")
    cur = db.cursor()

    row = cur.execute(
        "SELECT slug, status, start_date, end_date, metadata_json FROM profiles WHERE id=?",
        (PID,),
    ).fetchone()
    if not row:
        raise SystemExit("profile missing")
    print("before:", row[0], "status=", row[1], "start=", row[2], "end=", row[3])

    print("== 1. Clear end_date; force status=active ==")
    meta = merge_meta(
        row[4],
        {
            "summaryLocked": True,
            "ollamaEnrichSkip": True,
            "researchFillAllSkip": True,
            "entityKind": "mortgage_servicer",
            "txSosFile": "0801363252",
            "txSosFileRole": "registration",
            "falseDissolutionCleared": "2017-09-06",
            "falseDissolutionClearedReason": (
                "Auto-pipeline invented end of operations / dissolved; contradicted by "
                "thousands of 2018–2026 county mortgage filings naming Lakeview as grantor/grantee"
            ),
            "falseDissolutionClearedAt": NOW,
            "platformAffiliate": "firm:bayview-asset-management",
            "hqAddress": "4425 Ponce de Leon Blvd, Coral Gables, FL 33146",
            # clear sticky dissolution flags if any
            "dissolved": None,
            "dissolutionDate": None,
            "inactiveReason": None,
            "endDate": None,
        },
    )
    cur.execute(
        """UPDATE profiles
           SET status='active', end_date=NULL, summary=?, metadata_json=?, updated_at=?
           WHERE id=?""",
        (SUMMARY, meta, NOW, PID),
    )

    print("== 2. Delete false dissolution timeline observations ==")
    # Keep land_records filings on 2017-09-06; delete invented dissolution observations
    deleted_tl = cur.execute(
        """DELETE FROM timeline_entries
           WHERE profile_id=?
             AND event_date='2017-09-06'
             AND (
               lower(title) LIKE '%dissolv%'
               OR lower(title) LIKE '%end of operation%'
               OR lower(coalesce(summary,'')) LIKE '%ended its operations%'
               OR (source_corpus IN ('summary-timeline','auto-profile-pipeline')
                   AND entry_kind='observation'
                   AND event_date='2017-09-06'
                   AND (lower(title) LIKE '%dissolv%' OR lower(title) LIKE '%end of operation%'
                        OR lower(coalesce(summary,'')) LIKE '%dissolv%'
                        OR lower(coalesce(summary,'')) LIKE '%ended its operations%'))
             )""",
        (PID,),
    ).rowcount
    print(f"  deleted dissolution TL rows: {deleted_tl}")

    # Also catch by exact known ids if still present
    for tid in (
        "7840f5d0-e52d-4124-974f-8ac04d9c18d9",
        "b6af3c97-d725-421b-95e1-a7f3c5bc971f",
        "776955a0-698f-4ed2-8faa-cec6279dbd42",
    ):
        n = cur.execute("DELETE FROM timeline_entries WHERE id=?", (tid,)).rowcount
        if n:
            print(f"  deleted by id {tid}")

    print("== 3. Delete invented Nationstar↔Lakeview owned_by ==")
    # Bidirectional auto-pipeline ownership from deed co-appearance — false
    n = cur.execute(
        """DELETE FROM profile_links
           WHERE relation_type='owned_by'
             AND (
               (from_profile_id=? AND to_profile_id=?)
               OR (from_profile_id=? AND to_profile_id=?)
             )""",
        (PID, NATIONSTAR, NATIONSTAR, PID),
    ).rowcount
    print(f"  deleted owned_by Nationstar↔Lakeview: {n}")

    print("== 4. Relabel deed co-party business_ties (not ownership) ==")
    # Nationstar deed co-grantor
    cur.execute(
        """UPDATE profile_links
           SET role_label=?, evidence_note=?, source_corpus=?, updated_at=?, angle='land_records'
           WHERE id=?""",
        (
            "DEED_CO_PARTY — land_records grantor co-appearance (not ownership)",
            "Denton County 2026 assignment/release co-grantor with Nationstar; servicing/land-record activity only — do not invent owned_by",
            CORPUS,
            NOW,
            "ecb41f5f-5313-456d-9ae3-90b126bb527d",
        ),
    )
    # Flagstar grantee on Lakeview grantor misc filing
    cur.execute(
        """UPDATE profile_links
           SET role_label=?, evidence_note=?, source_corpus=?, updated_at=?, angle='land_records'
           WHERE id=?""",
        (
            "DEED_COUNTERPARTY — land_records (not ownership)",
            "Flagstar recorded as grantee where Lakeview was grantor 2023-06-14; county filing counterparty only",
            CORPUS,
            NOW,
            "2664a20c-d372-4887-a973-4701c39c0be2",
        ),
    )

    print("== 5. Ensure Bayview PLATFORM_AFFILIATE + Guild DO_NOT_MERGE remain ==")
    bay = cur.execute(
        """SELECT id, role_label FROM profile_links
           WHERE from_profile_id=? AND to_profile_id=? AND relation_type='affiliated_with'
             AND (end_date IS NULL OR end_date='')""",
        (PID, BAYVIEW),
    ).fetchone()
    print("  Bayview affiliate:", bay)
    if not bay:
        cur.execute(
            """INSERT INTO profile_links (
                 id, dedupe_key, from_profile_id, to_profile_id, relation_type, role_label,
                 start_date, end_date, status, confidence, angle, source_corpus, source_record_id,
                 evidence_note, created_at, updated_at
               ) VALUES (?, ?, ?, ?, 'affiliated_with', ?, NULL, NULL, 'verified', 0.99,
                         'corporate', ?, NULL, ?, ?, ?)""",
            (
                str(uuid.uuid4()),
                f"{PID}|{BAYVIEW}|affiliated_with|PLATFORM_AFFILIATE",
                PID,
                BAYVIEW,
                "PLATFORM_AFFILIATE — Bayview Asset Management",
                CORPUS,
                "Lakeview Loan Servicing is a Bayview-platform affiliated servicer (Coral Gables).",
                NOW,
                NOW,
            ),
        )
        print("  inserted Bayview PLATFORM_AFFILIATE")

    guild = cur.execute(
        """SELECT id, role_label FROM profile_links
           WHERE ((from_profile_id=? AND to_profile_id=?) OR (from_profile_id=? AND to_profile_id=?))
             AND relation_type='business_tie'
             AND (end_date IS NULL OR end_date='')""",
        (GUILD, PID, PID, GUILD),
    ).fetchone()
    print("  Guild DO_NOT_MERGE:", guild)

    # Ensure HQ location present / not ended
    loc = cur.execute(
        "SELECT id, role, raw, valid_to FROM profile_locations WHERE profile_id=? AND role='hq'",
        (PID,),
    ).fetchone()
    print("  hq loc:", loc)
    if loc:
        cur.execute(
            "UPDATE profile_locations SET valid_to=NULL, raw=? WHERE id=?",
            ("4425 Ponce de Leon Blvd Ste 250, Coral Gables, FL 33146", loc[0]),
        )

    # Ensure TX SOS identifier remains registration
    sos = cur.execute(
        "SELECT id, scheme, value FROM profile_identifiers WHERE profile_id=? AND scheme='tx_sos_file'",
        (PID,),
    ).fetchone()
    print("  tx_sos_file:", sos)

    # Upsert curated milestone timeline rows (idempotent by title+date)
    milestones = [
        (
            "2010-12-30",
            "Texas SOS registration / charter (file 0801363252)",
            "Texas foreign entity registration file 0801363252; HQ 4425 Ponce de Leon Blvd Ste 250, Coral Gables, FL 33146. Registration identifier — not dissolution.",
            "policy",
            "filing",
        ),
        (
            "2010-12-30",
            "Active mortgage servicing platform (Bayview affiliate)",
            "Ongoing loan-servicing operations under the Bayview Asset Management platform from the 2010s through present.",
            "financial",
            "milestone",
        ),
        (
            "2026-12-01",
            "Ongoing county mortgage filings confirm active status",
            "Thousands of 2025–2026 Dallas County (and other) assignments, releases, modifications, and deeds of trust name Lakeview as grantor or grantee — contradicts any 2017 dissolution claim.",
            "land_records",
            "observation",
        ),
    ]
    for event_date, title, summary, angle, kind in milestones:
        exists = cur.execute(
            """SELECT id FROM timeline_entries
               WHERE profile_id=? AND event_date=? AND title=? LIMIT 1""",
            (PID, event_date, title),
        ).fetchone()
        if exists:
            continue
        dedupe = f"{CORPUS}:{event_date}:{title[:60]}"
        cur.execute(
            """INSERT INTO timeline_entries (
                 id, dedupe_key, profile_id, event_date, date_precision, end_date, title, summary,
                 angle, entry_kind, geo_key, geo_label, confidence, source_corpus, source_record_id,
                 metadata_json, created_at
               ) VALUES (?, ?, ?, ?, 'day', NULL, ?, ?, ?, ?, NULL, NULL, 0.99, ?, NULL, ?, ?)""",
            (
                str(uuid.uuid4()),
                dedupe,
                PID,
                event_date,
                title,
                summary,
                angle,
                kind,
                CORPUS,
                "{}",
                NOW,
            ),
        )
        print(f"  inserted milestone {event_date} {title[:50]}")

    # Verify
    after = cur.execute(
        "SELECT status, start_date, end_date FROM profiles WHERE id=?", (PID,)
    ).fetchone()
    print("after:", after)
    left_diss = cur.execute(
        """SELECT count(*) FROM timeline_entries WHERE profile_id=?
           AND event_date='2017-09-06'
           AND (lower(title) LIKE '%dissolv%' OR lower(title) LIKE '%end of operation%')""",
        (PID,),
    ).fetchone()[0]
    print("remaining dissolution TL:", left_diss)
    owned = cur.execute(
        """SELECT a.slug, b.slug, l.role_label FROM profile_links l
           JOIN profiles a ON a.id=l.from_profile_id
           JOIN profiles b ON b.id=l.to_profile_id
           WHERE l.relation_type='owned_by' AND (a.id=? OR b.id=?)""",
        (PID, PID),
    ).fetchall()
    print("remaining owned_by involving Lakeview:", owned)
    tl_count = cur.execute(
        "SELECT count(*) FROM timeline_entries WHERE profile_id=?", (PID,)
    ).fetchone()[0]
    print("timeline count (expect ~15775-3+milestones):", tl_count)

    db.commit()
    print("DONE", CORPUS)
    db.close()


if __name__ == "__main__":
    main()
