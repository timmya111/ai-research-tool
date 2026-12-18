#!/usr/bin/env python3
"""Pass 2: densify remaining Exact-name-match BNP land_records via county-filtered knowledge lookup."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone

PROFILES_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
KNOWLEDGE_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/knowledge/knowledge.sqlite"
PID = "007232bc-328c-453c-9d7d-3054595a3e99"
CORPUS = "bnp-paribas-deed-dense-pass2-2026-12-18"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

FIELD_RE = re.compile(
    r"^- (Instrument|Type|County|Recorded|Instrument date|Grantor|Grantee|Book|Pages|Legal|Detail URL|Images|Record id):\s*(.*)$",
    re.M,
)
INSTR_RE = re.compile(r"\b((?:I-L-|I-|L-)\d{4}-\d+|\bI-\d{4}-\d+)\b", re.I)
# Also bare I-YYYY-NNNN already covered; Ellis uses I-L-000854
INSTR_RE2 = re.compile(r"\b(I-L-\d+|I-\d{4}-\d+)\b", re.I)
COUNTY_RE = re.compile(
    r"(?:Oklahoma\s*·\s*|Texas\s*·\s*)?([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+County",
    re.I,
)
ROLE_RE = re.compile(r"\((Grantor|Grantee)\)\s*$", re.I)


def parse_okcr_raw(raw: str) -> dict:
    return {k: v.strip() for k, v in FIELD_RE.findall(raw or "")}


def dense_from_fields(fields: dict, party_role: str | None = None) -> str:
    doc_type = fields.get("Type") or "Filing"
    grantor = fields.get("Grantor") or "—"
    grantee = fields.get("Grantee") or "—"
    recorded = fields.get("Recorded") or ""
    book = fields.get("Book") or ""
    pages = fields.get("Pages") or ""
    legal = fields.get("Legal") or ""
    detail = fields.get("Detail URL") or ""
    county = fields.get("County") or ""
    if legal and re.match(r"^(unknown|long description|see instrument|see record)$", legal, re.I):
        # keep SEE RECORD / LONG DESCRIPTION as weak legal rather than drop entirely for density signal
        if re.match(r"^(unknown)$", legal, re.I):
            legal = ""
    book_bit = ""
    if book and pages:
        book_bit = f"Book {book}, Pages {pages}"
    elif book:
        book_bit = f"Book {book}"
    # Do not emit a bare "Grantor:/Grantee: BNP PARIBAS" lead-in — ProfilesClient
    # party parse can treat it as the only Grantor and render "→ —".
    # Role already lives in the title as "(Grantor)" / "(Grantee)".
    _ = party_role
    parts = [
        f"Type: {doc_type}",
        f"Grantor: {grantor} → Grantee: {grantee}",
        f"Recorded: {recorded}" if recorded else None,
        book_bit or None,
        f"Legal: {legal}" if legal else None,
        f"Detail: {detail}" if detail else None,
        f"Oklahoma · {county} · OKCountyRecords" if county else None,
    ]
    return "\n".join(p for p in parts if p)


def title_ok(fields: dict, role: str | None) -> str:
    county = fields.get("County") or "County"
    county = re.sub(r"\s+County$", "", county, flags=re.I) + " County"
    doc_type = fields.get("Type") or "Filing"
    instr = fields.get("Instrument") or ""
    role_bit = f" ({role})" if role else ""
    return f"Oklahoma · {county}: {doc_type} {instr}{role_bit}"


def county_norm(s: str) -> str:
    return re.sub(r"\s+county$", "", (s or "").strip(), flags=re.I).title()


def find_doc(kdb: sqlite3.Connection, county: str, instr: str):
    """Find OKCR knowledge doc for county+instrument. Prefer title with both."""
    cnty = county_norm(county)
    # Fast path: title contains County name then instrument (OKCR titles are often "TYPE I-…")
    # So search instrument first, filter by county in title/raw.
    cand = kdb.execute(
        "SELECT id, title, url, raw_text FROM documents WHERE title LIKE ? LIMIT 60",
        (f"%{instr}%",),
    ).fetchall()
    hits = []
    for c in cand:
        title = c["title"] or ""
        raw = c["raw_text"] or ""
        head = raw[:500]
        if (
            f"## {cnty} County" in raw
            or f"County: {cnty} County" in raw
            or f"County: {cnty}" in head
            or f"{cnty} County" in title
        ):
            hits.append(c)
    if hits:
        return hits[0]
    # Ellis I-L style sometimes titled without county word up front
    for c in cand:
        fields = parse_okcr_raw(c["raw_text"] or "")
        dc = county_norm(fields.get("County") or "")
        if dc == cnty:
            return c
    return None


def main() -> None:
    pdb = sqlite3.connect(PROFILES_DB, timeout=60)
    pdb.execute("PRAGMA busy_timeout=60000")
    pdb.row_factory = sqlite3.Row
    kdb = sqlite3.connect(f"file:{KNOWLEDGE_DB}?mode=ro", uri=True)
    kdb.row_factory = sqlite3.Row

    rows = list(
        pdb.execute(
            """SELECT id, event_date, title, summary, metadata_json, source_corpus, angle, entry_kind
               FROM timeline_entries
               WHERE profile_id=? AND angle='land_records'
                 AND summary LIKE '%Exact name match%'""",
            (PID,),
        )
    )
    print(f"thin Exact-name-match rows: {len(rows)}")

    densified = 0
    missing = 0
    deleted = 0
    seen_keys: dict[tuple[str, str, str], str] = {}

    for r in rows:
        title = r["title"] or ""
        summary = r["summary"] or ""
        meta = json.loads(r["metadata_json"] or "{}")
        cm = COUNTY_RE.search(title) or COUNTY_RE.search(summary)
        im = INSTR_RE2.search(title) or INSTR_RE2.search(summary)
        rm = ROLE_RE.search(title)
        if not cm or not im:
            print(f"  skip parsefail {title[:80]}")
            missing += 1
            continue
        county = county_norm(cm.group(1))
        instr = im.group(1).upper().replace("I-L-", "I-L-")
        # normalize I-L
        if instr.startswith("I-L-"):
            pass
        role = (rm.group(1).title() if rm else meta.get("partyRole") or None)
        key = (county, instr, role or "")
        if key in seen_keys:
            pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
            deleted += 1
            print(f"  deleted dup {title[:70]}")
            continue

        doc = find_doc(kdb, county, instr)
        if not doc:
            # try bare instrument without I- prefix variants
            bare = re.sub(r"^I-", "", instr, flags=re.I)
            if bare != instr:
                doc = find_doc(kdb, county, bare)
        if not doc:
            print(f"  MISS {county} {instr}")
            missing += 1
            continue

        fields = parse_okcr_raw(doc["raw_text"] or "")
        dense = dense_from_fields(fields, role)
        new_title = title_ok(fields, role)
        meta.update(
            {
                "knowledgeDocumentId": doc["id"],
                "partyRole": role,
                "state": "Oklahoma",
                "stateCode": "OK",
                "county": fields.get("County") or f"{county} County",
                "instrument": fields.get("Instrument") or instr,
                "docType": fields.get("Type"),
                "grantor": fields.get("Grantor"),
                "grantee": fields.get("Grantee"),
                "legal": fields.get("Legal"),
                "book": fields.get("Book"),
                "pages": fields.get("Pages"),
                "detailUrl": doc["url"],
                "deedDensifiedAt": NOW,
                "deedDensifiedCorpus": CORPUS,
            }
        )
        # scrub bad sourceUrls
        if meta.get("sourceUrls") == ["undefined"] or meta.get("sourceUrls") == "undefined":
            meta.pop("sourceUrls", None)

        pdb.execute(
            """UPDATE timeline_entries
               SET title=?, summary=?, metadata_json=?, angle='land_records', entry_kind='filing',
                   geo_label=?, source_record_id=COALESCE(NULLIF(source_record_id,''), ?),
                   source_corpus=COALESCE(source_corpus, 'knowledge-sqlite')
               WHERE id=?""",
            (
                new_title,
                dense,
                json.dumps(meta, ensure_ascii=False),
                f"{county} County, OK",
                doc["url"],
                r["id"],
            ),
        )
        seen_keys[key] = r["id"]
        densified += 1
        print(f"  densified {new_title}")
        g = fields.get("Grantor", "")[:40]
        e = fields.get("Grantee", "")[:40]
        print(f"    {g} → {e}")

    pdb.commit()

    # recount
    left = pdb.execute(
        """SELECT COUNT(*) FROM timeline_entries
           WHERE profile_id=? AND angle='land_records' AND summary LIKE '%Exact name match%'""",
        (PID,),
    ).fetchone()[0]
    total = pdb.execute(
        "SELECT COUNT(*) FROM timeline_entries WHERE profile_id=? AND angle='land_records'",
        (PID,),
    ).fetchone()[0]
    print(f"done densified={densified} deleted={deleted} missing={missing} thin_left={left} land_total={total}")

    # touch profile so UI refreshes caches if any
    pdb.execute(
        "UPDATE profiles SET updated_at=COALESCE(updated_at, created_at) WHERE id=?",
        (PID,),
    )
    # bump updated if column exists
    try:
        pdb.execute(
            "UPDATE profiles SET updated_at=? WHERE id=?",
            (NOW, PID),
        )
        pdb.commit()
    except sqlite3.OperationalError:
        pdb.rollback()


if __name__ == "__main__":
    main()
