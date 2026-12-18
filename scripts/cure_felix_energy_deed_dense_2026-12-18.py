#!/usr/bin/env python3
"""Densify Felix Energy land_records from knowledge OKCR (multi-county) + Tyler text."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone

PROFILES_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
KNOWLEDGE_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/knowledge/knowledge.sqlite"
PID = "00e9d4be-07fe-4cb8-aa81-01575135a90a"
CORPUS = "felix-energy-deed-dense-2026-12-18"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

# OKCR URL county slug → display county
COUNTIES = {
    "blaine": "Blaine",
    "custer": "Custer",
    "dewey": "Dewey",
    "kingfisher": "Kingfisher",
    "grady": "Grady",
    "oklahoma": "Oklahoma",
}

FIELD_RE = re.compile(
    r"^- (Instrument|Type|County|Recorded|Instrument date|Grantor|Grantee|Book|Pages|Legal|Detail URL|Images|Record id):\s*(.*)$",
    re.M,
)
INSTR_RE = re.compile(r"\b(I-\d{4}-\d+)\b", re.I)
COUNTY_RE = re.compile(r"(?:Oklahoma\s*·\s*)?([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+County", re.I)
ROLE_RE = re.compile(r"\((Grantor|Grantee)\)\s*$", re.I)
URL_INSTR_RE = re.compile(r"okcountyrecords\.com/detail/([a-z-]+)/(\d{4}-\d+)/", re.I)
FELIX_RE = re.compile(r"FELIX[\s,]*ENERGY", re.I)


def parse_okcr_raw(raw: str) -> dict:
    return {k: v.strip() for k, v in FIELD_RE.findall(raw or "")}


def dense_from_fields(fields: dict) -> str:
    doc_type = fields.get("Type") or "Filing"
    grantor = fields.get("Grantor") or "—"
    grantee = fields.get("Grantee") or "—"
    recorded = fields.get("Recorded") or ""
    book = fields.get("Book") or ""
    pages = fields.get("Pages") or ""
    legal = fields.get("Legal") or ""
    detail = fields.get("Detail URL") or ""
    county = fields.get("County") or ""
    if legal and re.match(r"^(unknown)$", legal, re.I):
        legal = ""
    book_bit = ""
    if book and pages:
        book_bit = f"Book {book}, Pages {pages}"
    elif book:
        book_bit = f"Book {book}"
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


def is_thin(summary: str) -> bool:
    s = summary or ""
    if "Exact name match" in s:
        return True
    if len(s) < 120 and "Legal:" not in s and "Type:" not in s:
        return True
    if "Type:" not in s and "Grantor:" in s and "→" not in s:
        return True
    return False


def densify_tyler_summary(summary: str, title: str) -> str:
    s = summary or ""
    s = re.sub(
        r"^(Grantor|Grantee):\s*FELIX ENERGY[^.]*\.\s*Exact name match on [^.]*\.\s*",
        "",
        s,
        flags=re.I,
    )
    party = None
    pm = re.search(r"(Grantor:\s*.+?\s*→\s*Grantee:\s*.+?)(?:\.\s*Legal:|Legal:|$)", s, re.I | re.S)
    if pm:
        party = re.sub(r"\s+", " ", pm.group(1)).strip().rstrip(".")
    legal = None
    lm = re.search(r"Legal:\s*(.+)$", s, re.I | re.S)
    if lm:
        legal = re.sub(r"\s+", " ", lm.group(1)).strip().rstrip(".")
        if re.match(r"^(NOT SHOWN|unknown)\b", legal, re.I):
            legal = ""
    doc_type = "Filing"
    tm = re.search(r"County:\s*(.+?)\s+(?:Instrument\s+)?(\S+)?\s*\((Grantor|Grantee)\)", title or "", re.I)
    if tm and tm.group(1):
        # title often "Oklahoma County: Instrument  (Grantor)"
        pass
    rm = ROLE_RE.search(title or "")
    role = rm.group(1) if rm else None
    parts = [
        f"Type: {doc_type}",
        party,
        f"Legal: {legal}" if legal else None,
        "Oklahoma · Oklahoma County · Tyler",
    ]
    return "\n".join(p for p in parts if p) or summary


def load_felix_docs(kdb: sqlite3.Connection) -> dict[tuple[str, str], sqlite3.Row]:
    """Map (CountyNorm, I-YYYY-NNNN) → knowledge doc."""
    by: dict[tuple[str, str], sqlite3.Row] = {}
    for slug, cname in COUNTIES.items():
        print(f"  indexing {cname}…", flush=True)
        rows = kdb.execute(
            """
            SELECT id, title, url, raw_text FROM documents
            WHERE url LIKE ?
              AND (raw_text LIKE '%FELIX%ENERGY%' OR raw_text LIKE '%FELIX ENERGY%'
                   OR title LIKE '%FELIX%')
            """,
            (f"%okcountyrecords.com/detail/{slug}/%",),
        ).fetchall()
        print(f"    hits={len(rows)}")
        for r in rows:
            raw = r["raw_text"] or ""
            if not FELIX_RE.search(raw) and not FELIX_RE.search(r["title"] or ""):
                continue
            fields = parse_okcr_raw(raw)
            instr = (fields.get("Instrument") or "").upper()
            if not instr:
                um = URL_INSTR_RE.search(r["url"] or "")
                if um:
                    instr = f"I-{um.group(2)}"
                else:
                    im = INSTR_RE.search(r["title"] or "") or INSTR_RE.search(raw)
                    if im:
                        instr = im.group(1).upper()
            if not instr:
                continue
            doc_county = county_norm(fields.get("County") or cname)
            if doc_county and doc_county != cname and cname not in doc_county:
                # URL is authoritative for these queries
                doc_county = cname
            by[(cname, instr)] = r
    return by


def rebuild_overview(pdb: sqlite3.Connection) -> None:
    rows = list(
        pdb.execute(
            """SELECT title, summary, event_date, metadata_json FROM timeline_entries
               WHERE profile_id=? AND angle='land_records'
               ORDER BY event_date DESC""",
            (PID,),
        )
    )
    ok_counties: set[str] = set()
    for r in rows:
        m = json.loads(r["metadata_json"] or "{}")
        t = r["title"] or ""
        cm = COUNTY_RE.search(t)
        c = county_norm(cm.group(1) if cm else str(m.get("county") or ""))
        if c:
            ok_counties.add(c)

    ptr = (
        "## Land Deeds\n\n"
        f"County recorder filings where **Felix Energy** / **Felix Energy LLC** / "
        f"**FELIX ENERGY, LLC** appears as grantor or grantee "
        f"(**{len(rows)}** Oklahoma instruments across **{len(ok_counties)}** counties). "
        "Full Type / Grantor→Grantee / Legal / Book / Detail URL are on the **Timeline** tab "
        "as individual land-record cards. Named-party status on a deed is not ownership.\n"
    )

    def claim(title: str, summary: str, event_date: str | None) -> str:
        s = summary or ""
        party = None
        pm = re.search(r"Grantor:\s*(.+?)\s*→\s*Grantee:\s*(.+?)(?:\n|$)", s)
        if pm:
            party = f"Grantor: {pm.group(1).strip()} → Grantee: {pm.group(2).strip()}"
        legal = None
        lm = re.search(r"Legal:\s*(.+?)(?:\n|$)", s)
        if lm:
            legal = lm.group(1).strip()
            if len(legal) > 160:
                legal = legal[:157] + "…"
        t = title or ""
        if not t.startswith("Oklahoma") and "County:" in t:
            t = "Oklahoma · " + t
        bits = [t]
        if party:
            bits.append(party)
        if legal:
            bits.append(f"Legal: {legal}")
        date = (event_date or "")[:10] or "undated"
        return f"- **{date}** — " + " — ".join(bits)

    pins = []
    for r in rows:
        if "Type:" not in (r["summary"] or ""):
            continue
        pins.append(claim(r["title"] or "", r["summary"] or "", r["event_date"]))
        if len(pins) >= 16:
            break

    ov = pdb.execute("SELECT summary FROM profiles WHERE id=?", (PID,)).fetchone()["summary"] or ""
    # Preserve prose before Land Deeds / Timeline
    cut = re.search(r"\n## (?:Land Deeds|Timeline)\b", ov)
    pre = ov[: cut.start()].rstrip() + "\n\n" if cut else (ov.rstrip() + "\n\n")
    # Drop any leftover thin timeline from pre
    pre = re.sub(r"\n## Timeline\n.*", "", pre, flags=re.S).rstrip() + "\n\n"

    tl = "## Timeline\n\n" + "\n".join(pins) + "\n\n### Sources\n- County deed / land-record corpora\n- Timeline densified 2026-12-18\n"
    ov2 = (pre + ptr + "\n" + tl).strip() + "\n"
    pdb.execute("UPDATE profiles SET summary=?, updated_at=? WHERE id=?", (ov2, NOW, PID))
    print(f"overview ok={len(rows)} counties={sorted(ok_counties)} pins={len(pins)} len={len(ov2)}")


def main() -> None:
    pdb = sqlite3.connect(PROFILES_DB, timeout=120)
    pdb.execute("PRAGMA busy_timeout=120000")
    pdb.row_factory = sqlite3.Row
    kdb = sqlite3.connect(f"file:{KNOWLEDGE_DB}?mode=ro", uri=True)
    kdb.row_factory = sqlite3.Row

    print("loading Felix knowledge docs by county…")
    by = load_felix_docs(kdb)
    print(f"indexed keys={len(by)}")

    rows = list(
        pdb.execute(
            """SELECT id, event_date, title, summary, metadata_json, source_corpus
               FROM timeline_entries
               WHERE profile_id=? AND angle='land_records'""",
            (PID,),
        )
    )
    print(f"timeline land_records={len(rows)}")

    densified = missing = deleted = 0
    seen: dict[tuple[str, str, str], str] = {}

    for r in rows:
        title = r["title"] or ""
        summary = r["summary"] or ""
        meta = json.loads(r["metadata_json"] or "{}")
        corpus = r["source_corpus"] or ""

        if corpus in ("tyler-deeds-jsonl", "publicsearch-deeds-jsonl") or "Oklahoma County" in title:
            if not is_thin(summary) and "Type:" in summary:
                continue
            new_sum = densify_tyler_summary(summary, title)
            meta.update(
                {
                    "deedDensifiedAt": NOW,
                    "deedDensifiedCorpus": CORPUS,
                    "state": "Oklahoma",
                    "stateCode": "OK",
                    "county": "Oklahoma County",
                }
            )
            new_title = title if title.startswith("Oklahoma") else f"Oklahoma · {title}"
            if new_title.startswith("Oklahoma County"):
                new_title = "Oklahoma · " + new_title
            pdb.execute(
                """UPDATE timeline_entries
                   SET title=?, summary=?, metadata_json=?, angle='land_records', entry_kind='filing',
                       geo_label=?
                   WHERE id=?""",
                (new_title, new_sum, json.dumps(meta, ensure_ascii=False), "Oklahoma County, OK", r["id"]),
            )
            densified += 1
            continue

        if not is_thin(summary):
            continue

        cm = COUNTY_RE.search(title) or COUNTY_RE.search(summary)
        im = INSTR_RE.search(title) or INSTR_RE.search(summary)
        rm = ROLE_RE.search(title)
        if not im:
            missing += 1
            print(f"  MISS parse {title[:80]}")
            continue
        instr = im.group(1).upper()
        county = county_norm(cm.group(1) if cm else meta.get("county") or "")
        role = rm.group(1).title() if rm else meta.get("partyRole")
        key = (county, instr, role or "")
        if key in seen:
            pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
            deleted += 1
            continue

        doc = by.get((county, instr))
        if not doc:
            missing += 1
            if missing <= 20:
                print(f"  MISS {county} {instr}")
            continue

        fields = parse_okcr_raw(doc["raw_text"] or "")
        if not fields.get("Detail URL") and doc["url"]:
            fields["Detail URL"] = doc["url"]
        dense = dense_from_fields(fields)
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
        if meta.get("sourceUrls") in (["undefined"], "undefined"):
            meta.pop("sourceUrls", None)

        pdb.execute(
            """UPDATE timeline_entries
               SET title=?, summary=?, metadata_json=?, angle='land_records', entry_kind='filing',
                   geo_label=?, source_record_id=COALESCE(NULLIF(source_record_id,''), ?),
                   source_corpus=COALESCE(NULLIF(source_corpus,''), 'knowledge-sqlite')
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
        seen[key] = r["id"]
        densified += 1
        if densified <= 10 or densified % 25 == 0:
            print(f"  densified {new_title[:90]}")
            print(f"    {(fields.get('Grantor') or '')[:40]} → {(fields.get('Grantee') or '')[:40]}")

    pdb.commit()
    rebuild_overview(pdb)
    pdb.commit()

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


if __name__ == "__main__":
    main()
