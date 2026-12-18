#!/usr/bin/env python3
"""Densify AllianceHealth Durant land_records from Bryan OKCR knowledge + TX PublicSearch."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone

PROFILES_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
KNOWLEDGE_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/knowledge/knowledge.sqlite"
PID = "7fa7ed6f-f4b9-414f-bccc-add3fada1d09"
CORPUS = "alliancehealth-durant-deed-dense-2026-12-18"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

FIELD_RE = re.compile(
    r"^- (Instrument|Type|County|Recorded|Instrument date|Grantor|Grantee|Book|Pages|Legal|Detail URL|Images|Record id):\s*(.*)$",
    re.M,
)
INSTR_RE = re.compile(r"\b(I-\d{4}-\d+)\b", re.I)
TX_INSTR_RE = re.compile(r"\b(\d{4}-\d{4,}|20\d{10,})\b")
COUNTY_RE = re.compile(r"(?:Oklahoma|Texas)\s*·\s*([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+County|([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+County", re.I)
ROLE_RE = re.compile(r"\((Grantor|Grantee)\)\s*$", re.I)
URL_INSTR_RE = re.compile(r"okcountyrecords\.com/detail/([a-z-]+)/(\d{4}-\d+)/", re.I)
AH_RE = re.compile(r"ALLIANCEHEALTH[\s,]*DURANT|DURANT\s+HMA", re.I)
PARTY_ARROW_RE = re.compile(
    r"Grantor:\s*(.+?)\s*→\s*Grantee:\s*(.+?)(?:\.\s*Legal:|Legal:|\n|$)",
    re.I | re.S,
)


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
    county = fields.get("County") or "Bryan County"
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


def densify_tx_summary(summary: str, title: str) -> tuple[str, str]:
    s = summary or ""
    s = re.sub(
        r"^(Grantor|Grantee):\s*ALLIANCEHEALTH DURANT[^.]*\.\s*Exact name match on [^.]*\.\s*",
        "",
        s,
        flags=re.I,
    )
    party = None
    pm = PARTY_ARROW_RE.search(s) or PARTY_ARROW_RE.search(summary or "")
    if pm:
        party = f"Grantor: {re.sub(r'\s+', ' ', pm.group(1)).strip()} → Grantee: {re.sub(r'\s+', ' ', pm.group(2)).strip()}"
    else:
        # fallback: keep arrow segment from original
        am = re.search(r"(Grantor:\s*.+?\s*→\s*Grantee:\s*.+?)(?:\.|$)", summary or "", re.I | re.S)
        if am:
            party = re.sub(r"\s+", " ", am.group(1)).strip().rstrip(".")
    doc_type = "Filing"
    tm = re.search(r":\s*([A-Z][A-Z /]+?)\s+(\d[\w-]*)\s*\(", title or "")
    if tm:
        doc_type = tm.group(1).strip()
    parts = [
        f"Type: {doc_type}",
        party,
        "Texas · PublicSearch",
    ]
    new_sum = "\n".join(p for p in parts if p) or summary
    new_title = title if title.startswith("Texas") else title
    return new_title, new_sum


def load_bryan_ah_docs(kdb: sqlite3.Connection) -> dict[str, sqlite3.Row]:
    """Map I-YYYY-NNNN → knowledge doc for Bryan ALLIANCEHEALTH DURANT."""
    print("  indexing bryan…", flush=True)
    rows = kdb.execute(
        """
        SELECT id, title, url, raw_text FROM documents
        WHERE url LIKE '%okcountyrecords.com/detail/bryan/%'
          AND raw_text LIKE '%ALLIANCEHEALTH DURANT%'
        """
    ).fetchall()
    print(f"    hits={len(rows)}", flush=True)
    by: dict[str, sqlite3.Row] = {}
    for r in rows:
        raw = r["raw_text"] or ""
        if not AH_RE.search(raw):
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
        # Prefer denser Legal / Book when duplicates
        prev = by.get(instr)
        if prev:
            prev_f = parse_okcr_raw(prev["raw_text"] or "")
            prev_score = (1 if prev_f.get("Legal") and prev_f.get("Legal").lower() != "unknown" else 0) + (
                1 if prev_f.get("Book") else 0
            )
            cur_score = (1 if fields.get("Legal") and fields.get("Legal").lower() != "unknown" else 0) + (
                1 if fields.get("Book") else 0
            )
            if cur_score <= prev_score:
                continue
        by[instr] = r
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
    tx_counties: set[str] = set()
    ok = tx = 0
    for r in rows:
        m = json.loads(r["metadata_json"] or "{}")
        t = r["title"] or ""
        st = str(m.get("state") or "")
        if not st:
            st = "Texas" if t.startswith("Texas") else "Oklahoma"
        cm = COUNTY_RE.search(t)
        cname = ""
        if cm:
            cname = county_norm(cm.group(1) or cm.group(2) or "")
        if not cname:
            cname = county_norm(str(m.get("county") or ""))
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
        f"County recorder filings where **AllianceHealth Durant** / **ALLIANCEHEALTH DURANT** / "
        f"**Durant HMA LLC** appears as grantor or grantee "
        f"(**{ok}** Oklahoma instruments across **{len(ok_counties) or 1}** counties"
        f"{f'; **{tx}** Texas PublicSearch filings across **{len(tx_counties)}** counties' if tx else ''}). "
        "Full Type / Grantor→Grantee / Legal / Book / Detail URL are on the **Timeline** tab "
        "as individual land-record cards. Named-party status on a deed is not ownership.\n"
    )

    def claim(title: str, summary: str, event_date: str | None) -> str:
        s = summary or ""
        party = None
        pm = re.search(r"Grantor:\s*(.+?)\s*→\s*Grantee:\s*(.+?)(?:\n|$)", s)
        if pm:
            g1 = re.sub(r"\s+", " ", pm.group(1)).strip()
            g2 = re.sub(r"\s+", " ", pm.group(2)).strip()
            # Omit focused hospital from claim when sole party side is itself
            party = f"{g1} → {g2}"
        legal = None
        lm = re.search(r"Legal:\s*(.+?)(?:\n|$)", s)
        if lm:
            legal = lm.group(1).strip()
            if re.match(r"^(unknown)$", legal, re.I):
                legal = None
            elif len(legal) > 160:
                legal = legal[:157] + "…"
        book = None
        bm = re.search(r"Book\s+([^,\n]+)(?:,\s*Pages?\s+([^\n]+))?", s, re.I)
        if bm:
            book = f"Book {bm.group(1).strip()}" + (f", Pages {bm.group(2).strip()}" if bm.group(2) else "")
        t = title or ""
        if not t.startswith(("Oklahoma", "Texas")) and "County:" in t:
            t = "Oklahoma · " + t
        # Structured pin: State · County · Type (`I-…`): parties · Book …
        place = None
        pm2 = re.match(r"((?:Oklahoma|Texas)\s*·\s*[A-Za-z ]+County):\s*(.+)$", t)
        if pm2:
            place = pm2.group(1).replace("  ", " ")
            rest = pm2.group(2).strip()
        else:
            place = None
            rest = t
        bits = []
        if place:
            bits.append(f"{place} · {rest}")
        else:
            bits.append(rest)
        if party:
            bits.append(party)
        if legal:
            bits.append(f"Legal: {legal}")
        elif book:
            bits.append(book)
        date = (event_date or "")[:10] or "undated"
        return f"- **{date}** — " + " · ".join(bits)

    pins = []
    for r in rows:
        if "Type:" not in (r["summary"] or ""):
            continue
        pins.append(claim(r["title"] or "", r["summary"] or "", r["event_date"]))
        if len(pins) >= 14:
            break

    ov = pdb.execute("SELECT summary FROM profiles WHERE id=?", (PID,)).fetchone()["summary"] or ""
    # Keep lead prose only (before Land Deeds / Timeline)
    cut = re.search(r"\n## (?:Land Deeds|Timeline)\b", ov)
    pre = ov[: cut.start()].rstrip() + "\n\n" if cut else (ov.rstrip() + "\n\n")
    pre = re.sub(r"\n## Timeline\n.*", "", pre, flags=re.S).rstrip() + "\n\n"
    # Drop helper blurbs if any
    pre = re.sub(r"\n## Land Deeds\n.*", "", pre, flags=re.S).rstrip() + "\n\n"

    tl = (
        "## Timeline\n\n"
        + "\n".join(pins)
        + "\n\n### Sources\n- Bryan County OKCountyRecords (knowledge)\n"
        + "- Texas PublicSearch (Dallas / Grayson)\n"
        + "- Timeline densified 2026-12-18\n"
    )
    ov2 = (pre + ptr + "\n" + tl).strip() + "\n"
    pdb.execute("UPDATE profiles SET summary=?, updated_at=? WHERE id=?", (ov2, NOW, PID))
    print(
        f"overview ok={ok} counties={sorted(ok_counties)} tx={tx} "
        f"tx_counties={sorted(tx_counties)} pins={len(pins)} len={len(ov2)}"
    )


def main() -> None:
    pdb = sqlite3.connect(PROFILES_DB, timeout=120)
    pdb.execute("PRAGMA busy_timeout=120000")
    pdb.row_factory = sqlite3.Row
    kdb = sqlite3.connect(f"file:{KNOWLEDGE_DB}?mode=ro", uri=True)
    kdb.row_factory = sqlite3.Row

    print("loading Bryan AllianceHealth Durant knowledge docs…")
    by = load_bryan_ah_docs(kdb)
    print(f"indexed instruments={len(by)}")

    rows = list(
        pdb.execute(
            """SELECT id, event_date, title, summary, metadata_json, source_corpus
               FROM timeline_entries
               WHERE profile_id=? AND angle='land_records'""",
            (PID,),
        )
    )
    print(f"timeline land_records={len(rows)}")

    densified = missing = deleted = tx_n = 0
    seen: dict[tuple[str, str, str], str] = {}

    for r in rows:
        title = r["title"] or ""
        summary = r["summary"] or ""
        meta = json.loads(r["metadata_json"] or "{}")
        corpus = r["source_corpus"] or ""

        # Texas PublicSearch
        if corpus == "publicsearch-deeds-jsonl" or title.startswith("Texas"):
            rm = ROLE_RE.search(title)
            role = rm.group(1).title() if rm else str(meta.get("partyRole") or "")
            im = TX_INSTR_RE.search(title) or TX_INSTR_RE.search(summary)
            instr = im.group(1) if im else title
            cm = COUNTY_RE.search(title)
            county = county_norm((cm.group(1) or cm.group(2)) if cm else str(meta.get("county") or "County"))
            key = (f"TX:{county}", instr, role)
            if key in seen:
                pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
                deleted += 1
                continue
            new_title, new_sum = densify_tx_summary(summary, title)
            meta.update(
                {
                    "deedDensifiedAt": NOW,
                    "deedDensifiedCorpus": CORPUS,
                    "state": "Texas",
                    "stateCode": "TX",
                    "county": f"{county} County" if county and not county.endswith("County") else county,
                    "partyRole": role or None,
                    "instrument": instr,
                }
            )
            if meta.get("sourceUrls") in (["undefined"], "undefined"):
                meta.pop("sourceUrls", None)
            pdb.execute(
                """UPDATE timeline_entries
                   SET title=?, summary=?, metadata_json=?, angle='land_records', entry_kind='filing',
                       geo_label=?
                   WHERE id=?""",
                (
                    new_title,
                    new_sum,
                    json.dumps(meta, ensure_ascii=False),
                    f"{county} County, TX",
                    r["id"],
                ),
            )
            seen[key] = r["id"]
            densified += 1
            tx_n += 1
            continue

        if not is_thin(summary):
            # Still normalize title prefix + dedupe
            im = INSTR_RE.search(title) or INSTR_RE.search(summary)
            rm = ROLE_RE.search(title)
            cm = COUNTY_RE.search(title)
            if im:
                instr = im.group(1).upper()
                county = county_norm((cm.group(1) or cm.group(2)) if cm else str(meta.get("county") or "Bryan"))
                role = rm.group(1).title() if rm else str(meta.get("partyRole") or "")
                key = (county, instr, role)
                if key in seen:
                    pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
                    deleted += 1
                else:
                    seen[key] = r["id"]
                    if not title.startswith("Oklahoma"):
                        new_title = f"Oklahoma · {title}" if "County:" in title else title
                        pdb.execute(
                            "UPDATE timeline_entries SET title=?, geo_label=? WHERE id=?",
                            (new_title, f"{county} County, OK", r["id"]),
                        )
            continue

        cm = COUNTY_RE.search(title) or COUNTY_RE.search(summary)
        im = INSTR_RE.search(title) or INSTR_RE.search(summary)
        rm = ROLE_RE.search(title)
        if not im:
            missing += 1
            print(f"  MISS parse {title[:90]}")
            continue
        instr = im.group(1).upper()
        county = county_norm((cm.group(1) or cm.group(2)) if cm else str(meta.get("county") or "Bryan"))
        role = rm.group(1).title() if rm else str(meta.get("partyRole") or "")
        key = (county, instr, role)
        if key in seen:
            pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
            deleted += 1
            continue

        doc = by.get(instr)
        if not doc:
            missing += 1
            if missing <= 25:
                print(f"  MISS {county} {instr}")
            # Keep stub but mark; still dedupe
            seen[key] = r["id"]
            continue

        fields = parse_okcr_raw(doc["raw_text"] or "")
        if not fields.get("Detail URL") and doc["url"]:
            fields["Detail URL"] = doc["url"]
        if not fields.get("County"):
            fields["County"] = f"{county} County"
        if not fields.get("Instrument"):
            fields["Instrument"] = instr
        dense = dense_from_fields(fields)
        new_title = title_ok(fields, role or None)
        meta.update(
            {
                "knowledgeDocumentId": doc["id"],
                "partyRole": role or None,
                "state": "Oklahoma",
                "stateCode": "OK",
                "county": fields.get("County") or f"{county} County",
                "instrument": fields.get("Instrument") or instr,
                "docType": fields.get("Type"),
                "grantor": fields.get("Grantor"),
                "grantee": fields.get("Grantee"),
                "legal": fields.get("Legal") if (fields.get("Legal") or "").lower() != "unknown" else None,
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
                   geo_label=?, source_corpus=COALESCE(NULLIF(source_corpus,''), 'knowledge-sqlite')
               WHERE id=?""",
            (
                new_title,
                dense,
                json.dumps(meta, ensure_ascii=False),
                f"{county} County, OK",
                r["id"],
            ),
        )
        seen[key] = r["id"]
        densified += 1
        if densified <= 8 or densified % 100 == 0:
            print(f"  densified {new_title[:100]}")
            print(f"    {(fields.get('Grantor') or '')[:50]} → {(fields.get('Grantee') or '')[:50]}")

    pdb.commit()
    rebuild_overview(pdb)
    pdb.commit()

    left = pdb.execute(
        """SELECT COUNT(*) FROM timeline_entries
           WHERE profile_id=? AND angle='land_records' AND summary LIKE '%Exact name match%'""",
        (PID,),
    ).fetchone()[0]
    dense_n = pdb.execute(
        """SELECT COUNT(*) FROM timeline_entries
           WHERE profile_id=? AND angle='land_records'
             AND summary LIKE '%Type:%' AND summary LIKE '%Grantor:%'""",
        (PID,),
    ).fetchone()[0]
    total = pdb.execute(
        "SELECT COUNT(*) FROM timeline_entries WHERE profile_id=? AND angle='land_records'",
        (PID,),
    ).fetchone()[0]
    print(
        f"done densified={densified} deleted={deleted} missing={missing} tx={tx_n} "
        f"thin_left={left} dense={dense_n} land_total={total}"
    )


if __name__ == "__main__":
    main()
