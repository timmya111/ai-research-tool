#!/usr/bin/env python3
"""Densify BNP Paribas land_records from knowledge.sqlite; fix truncated Overview."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone
from collections import defaultdict

PROFILES_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
KNOWLEDGE_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/knowledge/knowledge.sqlite"
PID = "007232bc-328c-453c-9d7d-3054595a3e99"
CORPUS = "bnp-paribas-deed-dense-2026-12-18"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

FIELD_RE = re.compile(
    r"^- (Instrument|Type|County|Recorded|Instrument date|Grantor|Grantee|Book|Pages|Legal|Detail URL|Images|Record id):\s*(.*)$",
    re.M,
)
INSTR_RE = re.compile(r"((?:I-|L-)?\d{4}-\d+)", re.I)
COUNTY_RE = re.compile(r"(?:Oklahoma\s*·\s*|Texas\s*·\s*)?([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+County", re.I)
ROLE_RE = re.compile(r"\((Grantor|Grantee)\)\s*$", re.I)


def parse_okcr_raw(raw: str) -> dict:
    fields = {k: v.strip() for k, v in FIELD_RE.findall(raw or "")}
    return fields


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
    if legal and re.match(r"^(unknown|long description|see instrument)$", legal, re.I):
        legal = ""
    book_bit = ""
    if book and pages:
        book_bit = f"Book {book}, Pages {pages}"
    elif book:
        book_bit = f"Book {book}"
    role_line = None
    if party_role:
        role_line = f"{party_role}: BNP PARIBAS"
    place = None
    if county:
        place = f"Oklahoma · {county} · OKCountyRecords"
    parts = [
        role_line,
        f"Type: {doc_type}",
        f"Grantor: {grantor} → Grantee: {grantee}",
        f"Recorded: {recorded}" if recorded else None,
        book_bit or None,
        f"Legal: {legal}" if legal else None,
        f"Detail: {detail}" if detail else None,
        place,
    ]
    return "\n".join(p for p in parts if p)


def densify_tx_summary(summary: str, title: str) -> str:
    s = summary or ""
    # Strip fluff lead-in
    s = re.sub(
        r"^(Grantor|Grantee):\s*BNP PARIBAS\.\s*Exact name match on [^.]+\.\s*",
        "",
        s,
        flags=re.I,
    )
    # Extract type from title
    tm = re.search(
        r"County:\s*(.+?)\s+(\d{4}[-/]?\d+)\s*\((Grantor|Grantee)\)",
        title or "",
        re.I,
    )
    doc_type = tm.group(1).strip() if tm else "Filing"
    role = tm.group(3) if tm else None
    # Parties already often Grantor: … → Grantee: …
    party = None
    pm = re.search(r"(Grantor:\s*.+?\s*→\s*Grantee:\s*.+?)(?:\.\s*Legal:|$)", s, re.I | re.S)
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
        st = "Texas" if re.search(r"Texas|Dallas|Montgomery|Wilson|PublicSearch", title or "", re.I) else "Texas"
        place = f"{st} · {cm.group(1)} County · PublicSearch"
    parts = [
        f"{role}: BNP PARIBAS" if role else None,
        f"Type: {doc_type}",
        party,
        f"Legal: {legal}" if legal else None,
        place,
    ]
    out = "\n".join(p for p in parts if p)
    return out if out.strip() else summary


def title_ok(fields: dict, role: str | None) -> str:
    county = fields.get("County") or "County"
    county = re.sub(r"\s+County$", "", county, flags=re.I) + " County"
    doc_type = fields.get("Type") or "Filing"
    instr = fields.get("Instrument") or ""
    role_bit = f" ({role})" if role else ""
    return f"Oklahoma · {county}: {doc_type} {instr}{role_bit}"


def instrument_key(title: str, summary: str = "") -> tuple[str, str, str] | None:
    blob = f"{title} {summary}"
    cm = COUNTY_RE.search(blob)
    im = INSTR_RE.search(blob)
    rm = ROLE_RE.search(title or "")
    if not cm or not im:
        return None
    role = (rm.group(1) if rm else "").title()
    return (cm.group(1).title(), im.group(1).upper(), role)


def main() -> None:
    pdb = sqlite3.connect(PROFILES_DB, timeout=60)
    pdb.execute("PRAGMA busy_timeout=60000")
    pdb.row_factory = sqlite3.Row
    kdb = sqlite3.connect(f"file:{KNOWLEDGE_DB}?mode=ro", uri=True)
    kdb.row_factory = sqlite3.Row

    rows = list(
        pdb.execute(
            """SELECT id, event_date, title, summary, metadata_json, source_corpus, angle, entry_kind
               FROM timeline_entries WHERE profile_id=?""",
            (PID,),
        )
    )
    print(f"timeline rows: {len(rows)}")

    densified = 0
    deleted = 0

    # --- 1) Densify knowledgeDocumentId rows ---
    by_key: dict[tuple, list[sqlite3.Row]] = defaultdict(list)
    for r in rows:
        if r["source_corpus"] != "knowledge-sqlite":
            continue
        key = instrument_key(r["title"] or "", r["summary"] or "")
        if key:
            by_key[key].append(r)

    for key, group in by_key.items():
        # Prefer rows with knowledgeDocumentId
        with_kid = []
        without = []
        for r in group:
            meta = json.loads(r["metadata_json"] or "{}")
            if meta.get("knowledgeDocumentId"):
                with_kid.append((r, meta))
            else:
                without.append(r)

        doc_fields = None
        kid = None
        detail_url = None
        for r, meta in with_kid:
            kid = meta.get("knowledgeDocumentId")
            doc = kdb.execute(
                "SELECT id, url, raw_text, metadata_json FROM documents WHERE id=?",
                (kid,),
            ).fetchone()
            if not doc:
                continue
            doc_fields = parse_okcr_raw(doc["raw_text"] or "")
            detail_url = doc["url"]
            role = meta.get("partyRole") or key[2] or None
            dense = dense_from_fields(doc_fields, role)
            new_title = title_ok(doc_fields, role)
            meta2 = dict(meta)
            meta2.update(
                {
                    "knowledgeDocumentId": kid,
                    "partyRole": role,
                    "state": "Oklahoma",
                    "stateCode": "OK",
                    "county": doc_fields.get("County") or f"{key[0]} County",
                    "instrument": doc_fields.get("Instrument") or key[1],
                    "docType": doc_fields.get("Type"),
                    "grantor": doc_fields.get("Grantor"),
                    "grantee": doc_fields.get("Grantee"),
                    "legal": doc_fields.get("Legal"),
                    "book": doc_fields.get("Book"),
                    "pages": doc_fields.get("Pages"),
                    "detailUrl": detail_url,
                    "deedDensifiedAt": NOW,
                    "deedDensifiedCorpus": CORPUS,
                }
            )
            geo = f"{key[0]} County, OK"
            pdb.execute(
                """UPDATE timeline_entries
                   SET title=?, summary=?, metadata_json=?, angle='land_records', entry_kind='filing',
                       geo_label=?, source_record_id=COALESCE(source_record_id, ?)
                   WHERE id=?""",
                (
                    new_title,
                    dense,
                    json.dumps(meta2, ensure_ascii=False),
                    geo,
                    detail_url,
                    r["id"],
                ),
            )
            densified += 1
            print(f"  densified {new_title}")

        # If no knowledgeDocumentId on any row, try title/instrument lookup (faster than raw_text)
        if not with_kid and without:
            county, instr, role = key
            bare = re.sub(r"^[IL]-", "", instr, flags=re.I)
            site = county.lower().replace(" ", "-")
            doc = kdb.execute(
                "SELECT id, url, raw_text FROM documents WHERE title LIKE ? LIMIT 1",
                (f"%{instr}%",),
            ).fetchone()
            if not doc:
                doc = kdb.execute(
                    "SELECT id, url, raw_text FROM documents WHERE title LIKE ? LIMIT 1",
                    (f"%{bare}%",),
                ).fetchone()
            if doc:
                doc_fields = parse_okcr_raw(doc["raw_text"] or "")
                # verify county roughly matches when present
                doc_county = (doc_fields.get("County") or "").lower()
                if doc_county and county.lower() not in doc_county and doc_county not in county.lower():
                    doc = None
                    doc_fields = None
                else:
                    kid = doc["id"]
                    detail_url = doc["url"]
                    for r in without:
                        meta = json.loads(r["metadata_json"] or "{}")
                        dense = dense_from_fields(doc_fields, role or meta.get("partyRole"))
                        new_title = title_ok(doc_fields, role or meta.get("partyRole"))
                        meta.update(
                            {
                                "knowledgeDocumentId": kid,
                                "partyRole": role or meta.get("partyRole"),
                                "state": "Oklahoma",
                                "stateCode": "OK",
                                "county": doc_fields.get("County") or f"{county} County",
                                "instrument": doc_fields.get("Instrument") or instr,
                                "docType": doc_fields.get("Type"),
                                "grantor": doc_fields.get("Grantor"),
                                "grantee": doc_fields.get("Grantee"),
                                "legal": doc_fields.get("Legal"),
                                "book": doc_fields.get("Book"),
                                "pages": doc_fields.get("Pages"),
                                "detailUrl": detail_url,
                                "deedDensifiedAt": NOW,
                                "deedDensifiedCorpus": CORPUS,
                            }
                        )
                        pdb.execute(
                            """UPDATE timeline_entries
                               SET title=?, summary=?, metadata_json=?, angle='land_records', entry_kind='filing',
                                   geo_label=?, source_record_id=COALESCE(source_record_id, ?)
                               WHERE id=?""",
                            (
                                new_title,
                                dense,
                                json.dumps(meta, ensure_ascii=False),
                                f"{county} County, OK",
                                detail_url,
                                r["id"],
                            ),
                        )
                        densified += 1
                        print(f"  densified-via-title {new_title}")
                    without = []  # already handled

        # Delete thin duplicates without kid when densified sibling exists
        if with_kid and doc_fields is not None:
            for r in without:
                # only delete thin exact-name-match stubs
                if "Exact name match" in (r["summary"] or "") or len(r["summary"] or "") < 100:
                    pdb.execute("DELETE FROM timeline_entries WHERE id=?", (r["id"],))
                    deleted += 1
                    print(f"  deleted dup {r['title']}")

    # --- 2) Densify PublicSearch TX rows from existing text ---
    for r in rows:
        if r["source_corpus"] not in ("publicsearch-deeds-jsonl", "tyler-deeds-jsonl", "gcclerk-deeds-jsonl"):
            continue
        if "Exact name match" not in (r["summary"] or "") and "Type:" in (r["summary"] or ""):
            continue
        new_sum = densify_tx_summary(r["summary"] or "", r["title"] or "")
        if new_sum == r["summary"]:
            continue
        meta = json.loads(r["metadata_json"] or "{}")
        meta["deedDensifiedAt"] = NOW
        meta["deedDensifiedCorpus"] = CORPUS
        if "Texas" in (r["title"] or "") or "Dallas" in (r["title"] or ""):
            meta.setdefault("state", "Texas")
            meta.setdefault("stateCode", "TX")
        pdb.execute(
            "UPDATE timeline_entries SET summary=?, metadata_json=?, angle='land_records', entry_kind='filing' WHERE id=?",
            (new_sum, json.dumps(meta, ensure_ascii=False), r["id"]),
        )
        densified += 1
        print(f"  densified TX {r['title'][:70]}")

    # --- 3) Delete thin summary-timeline county stubs ---
    n = pdb.execute(
        """DELETE FROM timeline_entries
           WHERE profile_id=? AND source_corpus='summary-timeline'
             AND (
               summary LIKE '%— FILING —%'
               OR summary LIKE '%FILING — as %'
               OR (angle='general' AND title IN ('Johnston County','Murray County','Dallas County')
                   AND length(coalesce(summary,'')) < 120)
             )""",
        (PID,),
    ).rowcount
    deleted += n
    print(f"deleted summary-timeline stubs: {n}")

    # --- 4) Rebuild Overview ---
    # Collect densified land_records newest-first for Timeline bullets
    land = list(
        pdb.execute(
            """SELECT event_date, title, summary, metadata_json
               FROM timeline_entries
               WHERE profile_id=? AND angle='land_records'
               ORDER BY event_date DESC, title ASC""",
            (PID,),
        )
    )
    # Counts by state/county
    ok_count = 0
    tx_count = 0
    counties = set()
    for r in land:
        meta = json.loads(r["metadata_json"] or "{}")
        st = meta.get("state") or ("Oklahoma" if "Oklahoma" in (r["title"] or "") else "Texas" if "Texas" in (r["title"] or "") else "")
        if st == "Oklahoma" or "Oklahoma ·" in (r["title"] or ""):
            ok_count += 1
            cm = COUNTY_RE.search(r["title"] or "")
            if cm:
                counties.add(cm.group(1))
        if st == "Texas" or "Texas ·" in (r["title"] or ""):
            tx_count += 1

    def bullet_from_entry(r) -> str:
        date = r["event_date"] or "undated"
        title = r["title"] or "Filing"
        # Prefer one-line claim: title — parties/legal compact
        summary = r["summary"] or ""
        # Flatten to single-line pin-style claim for Overview Timeline
        typ = None
        m = re.search(r"^Type:\s*(.+)$", summary, re.M)
        if m:
            typ = m.group(1).strip()
        party = None
        m = re.search(r"^Grantor:\s*(.+)$", summary, re.M)
        if m:
            party = m.group(1).strip()
        legal = None
        m = re.search(r"^Legal:\s*(.+)$", summary, re.M)
        if m:
            legal = m.group(1).strip()
            if len(legal) > 180:
                legal = legal[:177] + "…"
        # If title already has type+instrument, use parties/legal only
        bits = [f"**{date}** — {title}"]
        if party:
            bits.append(party)
        if legal:
            bits.append(f"Legal: {legal}")
        return " — ".join(bits) if len(bits) > 1 else bits[0]

    # Overview: pointer + curated recent dense bullets (cap ~20)
    recent = [r for r in land if r["summary"] and "Exact name match" not in r["summary"]][:18]
    if not recent:
        recent = land[:18]

    pointer_bits = []
    if ok_count:
        pointer_bits.append(f"**{ok_count}** Oklahoma OKCR instruments across **{len(counties) or '?'}** counties")
    if tx_count:
        pointer_bits.append(f"**{tx_count}** Texas PublicSearch filings")
    pointer = (
        "## Land Deeds\n\n"
        + (
            "County recorder filings where **BNP PARIBAS** / **BNP PARIBAS S.A.** appears as grantor or grantee "
            f"({'; '.join(pointer_bits) if pointer_bits else f'{len(land)} instruments'}). "
            "Full Type / Grantor→Grantee / Legal / Book detail is on the **Timeline** tab as individual `land_records` cards.\n"
        )
    )

    tl_lines = [bullet_from_entry(r) for r in recent]
    overview = (
        pointer
        + "\n## Timeline\n\n"
        + "\n".join(f"- {line}" for line in tl_lines)
        + "\n"
    )

    row = pdb.execute("SELECT metadata_json, summary FROM profiles WHERE id=?", (PID,)).fetchone()
    meta = json.loads(row["metadata_json"] or "{}")
    corpora = meta.get("corpora") or []
    if CORPUS not in corpora:
        corpora = list(corpora) + [CORPUS]
    meta["corpora"] = corpora
    meta["userTouchedAt"] = NOW
    meta["deedOverviewRepairedAt"] = NOW
    meta["overviewTimelineLandDetail"] = True
    # Keep summary editable for deed refreshes
    meta.pop("summaryLocked", None)

    pdb.execute(
        "UPDATE profiles SET summary=?, metadata_json=?, updated_at=? WHERE id=?",
        (overview, json.dumps(meta, ensure_ascii=False), NOW, PID),
    )

    left_thin = pdb.execute(
        """SELECT count(*) FROM timeline_entries
           WHERE profile_id=? AND angle='land_records' AND summary LIKE '%Exact name match%'""",
        (PID,),
    ).fetchone()[0]
    total_land = pdb.execute(
        "SELECT count(*) FROM timeline_entries WHERE profile_id=? AND angle='land_records'",
        (PID,),
    ).fetchone()[0]
    print(f"densified={densified} deleted={deleted} land_records={total_land} still_thin={left_thin}")
    print("overview_len", len(overview))
    print(overview[:1200])
    pdb.commit()
    print("DONE", CORPUS)


if __name__ == "__main__":
    main()
