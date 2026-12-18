#!/usr/bin/env python3
"""Densify Devon Energy Corporation land_records from knowledge (OK Woodward) + TX PublicSearch text."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone

PROFILES_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
KNOWLEDGE_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/knowledge/knowledge.sqlite"
PID = "124712fd-288c-463e-b709-0d98eeb6c7f4"
CORPUS = "devon-energy-deed-dense-2026-12-18"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

FIELD_RE = re.compile(
    r"^- (Instrument|Type|County|Recorded|Instrument date|Grantor|Grantee|Book|Pages|Legal|Detail URL|Images|Record id):\s*(.*)$",
    re.M,
)
INSTR_RE = re.compile(r"\b(I-\d{4}-\d+)\b", re.I)
INSTR_BARE_RE = re.compile(r"\b(\d{4}-\d+)\b")
COUNTY_RE = re.compile(r"(?:Oklahoma\s*·\s*|Texas\s*·\s*)?([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+County", re.I)
ROLE_RE = re.compile(r"\((Grantor|Grantee)\)\s*$", re.I)
URL_INSTR_RE = re.compile(r"okcountyrecords\.com/detail/([a-z-]+)/(\d{4}-\d+)/", re.I)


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


def densify_tx_summary(summary: str, title: str) -> str:
    s = summary or ""
    s = re.sub(
        r"^(Grantor|Grantee):\s*DEVON ENERGY[^.]*\.\s*Exact name match on [^.]*\.\s*",
        "",
        s,
        flags=re.I,
    )
    tm = re.search(
        r"County:\s*(.+?)\s+(\d{4}[-/]?\d+)\s*\((Grantor|Grantee)\)",
        title or "",
        re.I,
    )
    doc_type = tm.group(1).strip() if tm else "Filing"
    role = tm.group(3) if tm else None
    party = None
    pm = re.search(
        r"(Grantor:\s*.+?\s*→\s*Grantee:\s*.+?)(?:\.\s*Legal:|Legal:|$)",
        s,
        re.I | re.S,
    )
    if pm:
        party = re.sub(r"\s+", " ", pm.group(1)).strip().rstrip(".")
    legal = None
    lm = re.search(r"Legal:\s*(.+)$", s, re.I | re.S)
    if lm:
        legal = re.sub(r"\s+", " ", lm.group(1)).strip().rstrip(".")
        if re.match(r"^(NOT SHOWN|unknown)\b", legal, re.I):
            legal = ""
    place = None
    cm = COUNTY_RE.search(title or "")
    if cm:
        place = f"Texas · {cm.group(1)} County · PublicSearch"
    parts = [
        f"Type: {doc_type}",
        party,
        f"Legal: {legal}" if legal else None,
        place,
    ]
    out = "\n".join(p for p in parts if p)
    return out if out.strip() else summary


def load_woodward_devon_docs(kdb: sqlite3.Connection) -> dict[str, sqlite3.Row]:
    """Map I-YYYY-NNNN → knowledge document for Woodward + Devon."""
    rows = kdb.execute(
        """
        SELECT id, title, url, raw_text FROM documents
        WHERE url LIKE ?
          AND (raw_text LIKE '%DEVON ENERGY%' OR title LIKE '%DEVON%')
        """,
        ("%okcountyrecords.com/detail/woodward/%",),
    ).fetchall()
    by_instr: dict[str, sqlite3.Row] = {}
    for r in rows:
        fields = parse_okcr_raw(r["raw_text"] or "")
        instr = (fields.get("Instrument") or "").upper()
        if not instr:
            um = URL_INSTR_RE.search(r["url"] or "")
            if um:
                instr = f"I-{um.group(2)}"
            else:
                im = INSTR_RE.search(r["title"] or "") or INSTR_RE.search(r["raw_text"] or "")
                if im:
                    instr = im.group(1).upper()
        if not instr:
            continue
        # Prefer docs whose County field is Woodward when colliding
        county = county_norm(fields.get("County") or "")
        if county and county != "Woodward":
            continue
        # Keep first; URLs are county-scoped so collisions should be rare
        by_instr.setdefault(instr, r)
        bare = instr[2:] if instr.startswith("I-") else instr
        by_instr.setdefault(f"I-{bare}", r)
    return by_instr


def is_thin(summary: str) -> bool:
    s = summary or ""
    if "Exact name match" in s:
        return True
    if len(s) < 120 and "Legal:" not in s and "Type:" not in s:
        return True
    return False


def rebuild_overview_pointer(pdb: sqlite3.Connection) -> None:
    rows = pdb.execute(
        """SELECT title, summary, metadata_json FROM timeline_entries
           WHERE profile_id=? AND angle='land_records'""",
        (PID,),
    ).fetchall()
    ok = tx = 0
    ok_counties: set[str] = set()
    tx_counties: set[str] = set()
    for r in rows:
        m = json.loads(r["metadata_json"] or "{}")
        t = r["title"] or ""
        st = m.get("state") or ""
        if not st:
            if t.startswith("Texas") or "Denton" in t:
                st = "Texas"
            else:
                st = "Oklahoma"
        cm = COUNTY_RE.search(t)
        cname = county_norm(cm.group(1)) if cm else county_norm(str(m.get("county") or ""))
        if st == "Texas":
            tx += 1
            if cname:
                tx_counties.add(cname)
        else:
            ok += 1
            if cname:
                ok_counties.add(cname)
    ptr = (
        "## Land Deeds\n\n"
        f"County recorder filings where **Devon Energy** / **Devon Energy Corporation** / "
        f"**DEVON ENERGY CORP** appears as grantor or grantee "
        f"(**{ok}** Oklahoma OKCR instruments across **{len(ok_counties) or 1}** counties"
        f"{f'; **{tx}** Texas PublicSearch filings' if tx else ''}). "
        "Full Type / Grantor→Grantee / Legal / Book / Detail URL are on the **Timeline** tab "
        "as individual land-record cards. Named-party status on a deed is not ownership.\n"
    )
    ov_row = pdb.execute("SELECT summary FROM profiles WHERE id=?", (PID,)).fetchone()
    ov = ov_row["summary"] if ov_row else ""
    ov = ov or ""
    m = re.search(r"## Land Deeds\n.*?(?=\n## |\Z)", ov, re.S)
    if m:
        ov2 = ov[: m.start()] + ptr + ov[m.end() :]
    else:
        # Insert before ## Timeline if present, else append
        tm = re.search(r"\n## Timeline\b", ov)
        if tm:
            ov2 = ov[: tm.start()] + "\n\n" + ptr + ov[tm.start() :]
        else:
            ov2 = (ov.rstrip() + "\n\n" + ptr).strip() + "\n"
    # Strip thin Exact-name bullets from Overview ## Timeline if any
    ov2 = re.sub(
        r"\n- \*\*[^*]+\*\* — [^\n]*Exact name match[^\n]*",
        "",
        ov2,
    )
    pdb.execute("UPDATE profiles SET summary=?, updated_at=? WHERE id=?", (ov2, NOW, PID))
    print(f"overview pointer ok={ok} counties={sorted(ok_counties)} tx={tx} counties={sorted(tx_counties)} len={len(ov2)}")


def main() -> None:
    pdb = sqlite3.connect(PROFILES_DB, timeout=120)
    pdb.execute("PRAGMA busy_timeout=120000")
    pdb.row_factory = sqlite3.Row
    kdb = sqlite3.connect(f"file:{KNOWLEDGE_DB}?mode=ro", uri=True)
    kdb.row_factory = sqlite3.Row

    print("loading Woodward+Devon knowledge docs…")
    by_instr = load_woodward_devon_docs(kdb)
    print(f"knowledge instruments indexed: {len(by_instr)}")

    rows = list(
        pdb.execute(
            """SELECT id, event_date, title, summary, metadata_json, source_corpus, angle, entry_kind
               FROM timeline_entries
               WHERE profile_id=? AND angle='land_records'""",
            (PID,),
        )
    )
    print(f"timeline land_records: {len(rows)}")

    densified = 0
    missing = 0
    tx_n = 0
    deleted = 0
    seen: dict[tuple[str, str, str], str] = {}

    for r in rows:
        title = r["title"] or ""
        summary = r["summary"] or ""
        meta = json.loads(r["metadata_json"] or "{}")
        corpus = r["source_corpus"] or ""

        # --- TX PublicSearch densify from existing text ---
        if corpus in ("publicsearch-deeds-jsonl", "tyler-deeds-jsonl", "gcclerk-deeds-jsonl") or title.startswith(
            "Texas"
        ):
            if not is_thin(summary) and "Type:" in summary:
                continue
            new_sum = densify_tx_summary(summary, title)
            if new_sum == summary and "Type:" in summary:
                continue
            meta["deedDensifiedAt"] = NOW
            meta["deedDensifiedCorpus"] = CORPUS
            meta.setdefault("state", "Texas")
            meta.setdefault("stateCode", "TX")
            cm = COUNTY_RE.search(title)
            if cm:
                meta["county"] = f"{cm.group(1)} County"
            # Prefer Oklahoma · style already in title for TX
            new_title = title
            if not title.startswith("Texas"):
                if cm:
                    new_title = f"Texas · {cm.group(1)} County: {title.split(':',1)[-1].strip()}"
            pdb.execute(
                """UPDATE timeline_entries
                   SET title=?, summary=?, metadata_json=?, angle='land_records', entry_kind='filing',
                       geo_label=COALESCE(geo_label, ?)
                   WHERE id=?""",
                (
                    new_title,
                    new_sum,
                    json.dumps(meta, ensure_ascii=False),
                    f"{cm.group(1)} County, TX" if cm else "Denton County, TX",
                    r["id"],
                ),
            )
            densified += 1
            tx_n += 1
            continue

        if not is_thin(summary):
            continue

        cm = COUNTY_RE.search(title) or COUNTY_RE.search(summary)
        im = INSTR_RE.search(title) or INSTR_RE.search(summary)
        rm = ROLE_RE.search(title)
        if not im:
            missing += 1
            continue
        instr = im.group(1).upper()
        county = county_norm(cm.group(1) if cm else meta.get("county") or "Woodward")
        role = rm.group(1).title() if rm else meta.get("partyRole")
        key = (county, instr, role or "")
        if key in seen:
            pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
            deleted += 1
            continue

        doc = by_instr.get(instr) or by_instr.get(instr.replace("I-", "I-"))
        if not doc and instr.startswith("I-"):
            doc = by_instr.get(instr)
        if not doc:
            # try bare year-num from title
            bare = INSTR_BARE_RE.search(title or "")
            if bare:
                doc = by_instr.get(f"I-{bare.group(1)}")
        if not doc:
            missing += 1
            if missing <= 15:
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
        if densified <= 8 or densified % 50 == 0:
            print(f"  densified {new_title[:90]}")
            print(f"    {(fields.get('Grantor') or '')[:40]} → {(fields.get('Grantee') or '')[:40]}")

    pdb.commit()
    rebuild_overview_pointer(pdb)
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
    print(
        f"done densified={densified} tx={tx_n} deleted={deleted} missing={missing} "
        f"thin_left={left} land_total={total}"
    )


if __name__ == "__main__":
    main()
