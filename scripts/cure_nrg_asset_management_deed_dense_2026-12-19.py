#!/usr/bin/env python3
"""Densify firm:nrg-asset-management thin Exact-name OKCR land_records (3 instruments)."""
from __future__ import annotations

import json
import re
import sqlite3
import sys
from datetime import datetime, timezone

PROFILES_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
KNOWLEDGE_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/knowledge/knowledge.sqlite"
SLUG = "firm:nrg-asset-management"
CORPUS = "nrg-asset-management-deed-dense-2026-12-19"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
APPLY = "--apply" in sys.argv

TARGETS = [
    ("custer", "2025-010914", "Grantor"),
    ("kingfisher", "2018-006781", "Grantee"),
    ("kingfisher", "2017-012103", "Grantee"),
]

FIELD_RE = re.compile(
    r"^- (Instrument|Type|County|Recorded|Instrument date|Grantor|Grantee|Book|Pages|Legal|Detail URL|Images|Record id):\s*(.*)$",
    re.M,
)


def parse_okcr_raw(raw: str) -> dict:
    return {k: v.strip() for k, v in FIELD_RE.findall(raw or "")}


def clean_legal(legal: str) -> str:
    legal = (legal or "").strip()
    if not legal or re.match(r"^(unknown|no legals?|n/?a|none)$", legal, re.I):
        return ""
    return legal


def dense_from_fields(fields: dict) -> str:
    doc_type = fields.get("Type") or "Filing"
    grantor = fields.get("Grantor") or "—"
    grantee = fields.get("Grantee") or "—"
    recorded = fields.get("Recorded") or ""
    book = fields.get("Book") or ""
    pages = fields.get("Pages") or ""
    legal = clean_legal(fields.get("Legal") or "")
    detail = fields.get("Detail URL") or ""
    county = fields.get("County") or ""
    book_bit = ""
    if book and pages:
        book_bit = f"Book {book}, Pages {pages}"
    elif book:
        book_bit = f"Book {book}"
    no_parcel_note = None
    raw_legal = (fields.get("Legal") or "").strip()
    if not legal and re.match(r"^no legals?", raw_legal, re.I):
        no_parcel_note = "Note: no parcel on recorder index"
    parts = [
        f"Type: {doc_type}",
        f"Grantor: {grantor} → Grantee: {grantee}",
        f"Recorded: {recorded}" if recorded else None,
        book_bit or None,
        f"Legal: {legal}" if legal else no_parcel_note,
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


def main() -> None:
    pdb = sqlite3.connect(PROFILES_DB, timeout=120)
    pdb.execute("PRAGMA busy_timeout=120000")
    pdb.row_factory = sqlite3.Row
    kdb = sqlite3.connect(f"file:{KNOWLEDGE_DB}?mode=ro", uri=True)
    kdb.row_factory = sqlite3.Row

    prof = pdb.execute(
        "SELECT id, summary, metadata_json FROM profiles WHERE slug=?", (SLUG,)
    ).fetchone()
    if not prof:
        raise SystemExit(f"missing {SLUG}")
    pid = prof["id"]
    print("profile", pid, "apply", APPLY)

    by_instr: dict[str, dict] = {}
    for slug, instr, role in TARGETS:
        url_like = f"%okcountyrecords.com/detail/{slug}/{instr}%"
        row = kdb.execute(
            "SELECT id, title, url, raw_text FROM documents WHERE url LIKE ? LIMIT 1",
            (url_like,),
        ).fetchone()
        if not row:
            print("MISSING knowledge", slug, instr)
            continue
        fields = parse_okcr_raw(row["raw_text"] or "")
        if not fields.get("Detail URL"):
            fields["Detail URL"] = row["url"]
        if not fields.get("Instrument"):
            fields["Instrument"] = f"I-{instr}"
        by_instr[fields["Instrument"].upper()] = {
            "fields": fields,
            "role": role,
            "url": row["url"],
            "doc_id": row["id"],
        }
        print(
            "knowledge",
            fields.get("Instrument"),
            fields.get("Type"),
            "legal=",
            clean_legal(fields.get("Legal") or "")[:60] or "(none)",
        )

    land = list(
        pdb.execute(
            """SELECT id, event_date, title, summary, metadata_json, source_corpus, geo_label
               FROM timeline_entries WHERE profile_id=? AND angle='land_records'""",
            (pid,),
        )
    )
    print("land_records", len(land))

    updated = 0
    for r in land:
        title = r["title"] or ""
        summary = r["summary"] or ""
        meta = json.loads(r["metadata_json"] or "{}")
        m = re.search(r"\b(I-\d{4}-\d+)\b", title + " " + summary, re.I)
        if not m:
            print("skip no instr", r["id"], title[:80])
            continue
        instr = m.group(1).upper()
        hit = by_instr.get(instr)
        if not hit:
            print("no knowledge for", instr)
            continue
        fields = hit["fields"]
        role = hit["role"]
        new_title = title_ok(fields, role)
        new_sum = dense_from_fields(fields)
        county = re.sub(r"\s+County$", "", fields.get("County") or "", flags=re.I).strip()
        meta.update(
            {
                "deedDensifiedAt": NOW,
                "deedDensifiedCorpus": CORPUS,
                "state": "Oklahoma",
                "stateCode": "OK",
                "county": f"{county} County" if county else meta.get("county"),
                "instrument": fields.get("Instrument"),
                "docType": fields.get("Type"),
                "detailUrl": fields.get("Detail URL") or hit["url"],
                "sourceUrls": [fields.get("Detail URL") or hit["url"]],
                "book": fields.get("Book"),
                "pages": fields.get("Pages"),
                "legal": clean_legal(fields.get("Legal") or "") or None,
                "knowledgeDocId": hit["doc_id"],
            }
        )
        geo_label = f"{county} County, Oklahoma" if county else r["geo_label"]
        print("UPDATE", instr, "->", new_title)
        print(" ", new_sum.replace("\n", " | ")[:240])
        if APPLY:
            pdb.execute(
                """UPDATE timeline_entries
                   SET title=?, summary=?, metadata_json=?, geo_label=?
                   WHERE id=?""",
                (
                    new_title,
                    new_sum,
                    json.dumps(meta, ensure_ascii=False),
                    geo_label,
                    r["id"],
                ),
            )
        updated += 1

    thin_sum = list(
        pdb.execute(
            """SELECT id, title, summary, event_date FROM timeline_entries
               WHERE profile_id=? AND source_corpus='summary-timeline'
                 AND (summary LIKE '%Exact name match%' OR title LIKE '%County%')""",
            (pid,),
        )
    )
    deleted = 0
    for r in thin_sum:
        print("delete thin summary-timeline", r["event_date"], (r["title"] or "")[:60])
        if APPLY:
            pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
        deleted += 1

    # Build overview from planned or applied dense land_records
    pins = []
    counties: set[str] = set()
    for slug, instr, role in TARGETS:
        key = f"I-{instr}"
        hit = by_instr.get(key)
        if not hit:
            continue
        fields = hit["fields"]
        county = re.sub(r"\s+County$", "", fields.get("County") or "", flags=re.I).strip()
        if county:
            counties.add(county)
        s = dense_from_fields(fields)
        t = title_ok(fields, role)
        party = None
        pm = re.search(r"Grantor:\s*(.+?)\s*→\s*Grantee:\s*(.+?)(?:\n|$)", s)
        if pm:
            party = f"Grantor: {pm.group(1).strip()} → Grantee: {pm.group(2).strip()}"
        legal = None
        lm = re.search(r"Legal:\s*(.+?)(?:\n|$)", s)
        if lm:
            legal = lm.group(1).strip()
            if legal.startswith("("):
                legal = None
            elif len(legal) > 160:
                legal = legal[:157] + "…"
        # event dates from land rows
        row = next(
            (
                x
                for x in land
                if re.search(re.escape(key), (x["title"] or "") + " " + (x["summary"] or ""), re.I)
            ),
            None,
        )
        date = (row["event_date"] if row else "")[:10] or "undated"
        bits = [t]
        if party:
            bits.append(party)
        if legal:
            bits.append(f"Legal: {legal}")
        pins.append(f"- **{date}** — " + " — ".join(bits))

    ptr = (
        "## Land Deeds\n\n"
        f"County recorder filings where **NRG Asset Management** appears as grantor or grantee "
        f"(**{len(TARGETS)}** Oklahoma instruments across **{len(counties)}** counties). "
        "Full Type / Grantor→Grantee / Legal / Book / Detail URL are on the **Timeline** tab "
        "as individual land-record cards. Named-party status on a deed is not ownership.\n"
    )
    prose = (
        "Specialized oil and gas accounting services. Office at 4334 NW Expressway #201, "
        "Oklahoma City.\n\n"
    )
    tl = (
        "## Timeline\n\n"
        + "\n".join(pins)
        + f"\n\n### Sources\n- OKCountyRecords (Custer / Kingfisher)\n- Densified `{CORPUS}`\n"
    )
    ov2 = (prose + ptr + "\n" + tl).strip() + "\n"
    print("overview pins", len(pins), "len", len(ov2))
    if APPLY:
        meta = json.loads(prof["metadata_json"] or "{}")
        meta.setdefault("corpora", [])
        if CORPUS not in meta["corpora"]:
            meta["corpora"].append(CORPUS)
        meta["curatedCorpus"] = CORPUS
        meta["deedDensifiedAt"] = NOW
        meta["userTouchedAt"] = NOW
        pdb.execute(
            "UPDATE profiles SET summary=?, metadata_json=?, updated_at=? WHERE id=?",
            (ov2, json.dumps(meta, ensure_ascii=False), NOW, pid),
        )
        pdb.commit()
        print("COMMITTED updated", updated, "deleted_thin", deleted)
    else:
        print("dry-run — re-run with --apply")
        print("---OVERVIEW---")
        print(ov2)


if __name__ == "__main__":
    main()
