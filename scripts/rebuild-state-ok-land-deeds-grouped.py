#!/usr/bin/env python3
"""Rebuild State of Oklahoma ## Land Deeds as grouped headers + instrument/grantee tables."""
from __future__ import annotations

import json
import re
import sqlite3
from collections import defaultdict
from datetime import datetime, timezone

PROFILES = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
SLUG = "government:state-of-oklahoma"
SUBJECT = "State of Oklahoma"
GROUP_MIN = 3  # hoist shared meta into a batch table at this size


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


MONTHS = [
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]


def pretty_date(iso: str) -> str:
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", iso or "")
    if not m:
        return iso or "Undated"
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    return f"{MONTHS[mo]} {d}, {y}"


def title_case_tok(tok: str) -> str:
    t = (tok or "").strip()
    if not t:
        return t
    if re.match(r"^(?:II|III|IV|V)$", t, re.I):
        return t.upper()
    if re.match(r"^(?:JR|SR)\.?$", t, re.I):
        return t[0].upper() + t[1].lower() + ("." if not t.endswith(".") else "")
    if re.match(r"^[A-Za-z]\.?$", t):
        return t[0].upper() + ("." if len(t) == 1 or t.endswith(".") else "")
    if "-" in t:
        return "-".join(title_case_tok(p) for p in t.split("-"))
    if re.match(r"^Mc[a-z]{2,}$", t, re.I):
        return "Mc" + t[2].upper() + t[3:].lower()
    if t.upper() in {"LLC", "INC", "LP", "LLP", "PLLC", "NA", "DBA", "AKA", "FKA", "HOA", "USA", "OK"}:
        return t.upper().replace(".", "")
    if t.upper() in {"OF", "AND", "THE", "FOR", "TO"}:
        return t.lower()
    return t[0].upper() + t[1:].lower()


SUFFIXES = {"JR", "SR", "II", "III", "IV", "V", "JR.", "SR."}

ORG_HINTS = (
    "LLC", "L.L.C", "INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY",
    "LTD", "LP", "LLP", "PLL", "PLLC", "TRUST", "BANK", "NA", "N.A", "AGENCY",
    "AUTHORITY", "DEPARTMENT", "COMMISSION", "COUNTY", "CITY", "TOWN", "SOCIETY",
    "ASSOCIATION", "ASSOC", "CHURCH", "MINISTRY", "MINISTRIES", "FOUNDATION",
    "HOLDINGS", "PROPERTIES", "PROPERTY", "ENTERPRISES", "SERVICES", "SERVICE",
    "GROUP", "PARTNERS", "PARTNERSHIP", "FARM", "RANCH", "ESTATE", "HOA", "DBA", "PLUS",
)

TRUNC_EXPAND = {
    "AROU": "AROUND",
    "EVERYTHIN": "EVERYTHING",
    "SOCIET": "SOCIETY",
    "SERVIC": "SERVICE",
    "COMPAN": "COMPANY",
    "ASSOCIATIO": "ASSOCIATION",
    "ASSOCIATI": "ASSOCIATION",
    "PROPERTIE": "PROPERTIES",
    "ENTERPRISE": "ENTERPRISES",
    "MANAGEMEN": "MANAGEMENT",
    "DEVELOPMEN": "DEVELOPMENT",
}


def format_person_tokens(tokens: list[str]) -> str:
    """LAST FIRST [MI] [SUFFIX] → Last, First Mi Suffix"""
    if not tokens:
        return ""
    toks = [t for t in tokens if t]
    suffix = ""
    if len(toks) >= 2 and toks[-1].upper().rstrip(".") in {s.rstrip(".") for s in SUFFIXES}:
        suffix = title_case_tok(toks.pop())
    if len(toks) == 1:
        return title_case_tok(toks[0])
    last = title_case_tok(toks[0])
    given = " ".join(title_case_tok(t) for t in toks[1:])
    out = f"{last}, {given}"
    if suffix:
        out = f"{out} {suffix}"
    return out


def looks_like_org(s: str) -> bool:
    u = (s or "").upper()
    if not u:
        return False
    for hint in ORG_HINTS:
        if re.search(rf"\b{re.escape(hint)}\b", u):
            return True
    if re.search(r"\b(?:RULES|EVERYTHING|SOCIETY|AID|CANNABIS|PLUMBING|SERVICES)\b", u):
        return True
    return False


def expand_truncation(toks: list[str]) -> list[str]:
    if not toks:
        return toks
    last = toks[-1].upper().rstrip(".")
    if last in TRUNC_EXPAND:
        return toks[:-1] + [TRUNC_EXPAND[last]]
    return toks


def format_org_tokens(toks: list[str]) -> str:
    out = []
    for t in toks:
        if len(t) == 1 and t.isalpha():
            out.append(f"{t.upper()}.")
        else:
            out.append(title_case_tok(t))
    return " ".join(out)


def split_allcaps_people(raw: str) -> list[str]:
    """
    Split OKCR 'LAST FIRST MI LAST FIRST' blobs into people.
    Also handles comma-separated LAST, FIRST lists.
    """
    s = re.sub(r"\s+", " ", (raw or "").strip())
    if not s or s in {"—", "-", "UNKNOWN"}:
        return []
    # Already comma-inverted list?
    if "," in s and not re.search(r"\bLLC\b|\bINC\b|\bTRUST\b|\bBANK\b", s, re.I):
        parts = re.split(r"\s*;\s*", s)
        people = []
        for part in parts:
            part = part.strip()
            if not part:
                continue
            if "," in part:
                left, right = [p.strip() for p in part.split(",", 1)]
                people.append(format_person_tokens([left] + right.split()))
            else:
                people.extend(split_allcaps_people(part))
        return [p for p in dedupe_alias_people(people) if p]

    toks = expand_truncation(s.replace("/", " ").split())

    if looks_like_org(s) or looks_like_org(" ".join(toks)):
        return [format_org_tokens(toks)]

    if s.upper().startswith("STATE OF"):
        return [" ".join(title_case_tok(t) if t.lower() not in {"of"} else "of" for t in toks)]

    people: list[str] = []
    seen_surnames: set[str] = set()
    flipped = False
    i = 0
    n = len(toks)
    while i < n:
        if i + 1 >= n:
            people.append(title_case_tok(toks[i]))
            break
        a = toks[i]
        b = toks[i + 1]
        # FIRST LAST flip after a known surname appears (STOVER PAIGE CYLESTE STOVER …)
        if (b.upper() in seen_surnames and a.upper() not in seen_surnames) or (
            flipped and a.upper() not in seen_surnames
        ):
            people.append(format_person_tokens([b, a]))
            seen_surnames.add(b.upper())
            flipped = True
            i += 2
            continue
        last = a
        first = b
        j = i + 2
        if j < n and (len(toks[j]) <= 2 or toks[j].upper().rstrip(".") in {x.rstrip(".") for x in SUFFIXES}):
            mid = toks[j]
            j += 1
            if j < n and toks[j].upper().rstrip(".") in {x.rstrip(".") for x in SUFFIXES}:
                chunk = [last, first, mid, toks[j]]
                j += 1
            else:
                chunk = [last, first, mid]
        else:
            chunk = [last, first]
            if (
                j + 1 < n
                and toks[j + 1].upper() == last.upper()
                and len(toks[j]) > 2
                and toks[j].upper().rstrip(".") not in {x.rstrip(".") for x in SUFFIXES}
            ):
                pass
            elif j < n and j + 1 >= n:
                chunk.append(toks[j])
                j += 1
        people.append(format_person_tokens(chunk))
        seen_surnames.add(last.upper())
        i = j

    return dedupe_alias_people(people)


def dedupe_alias_people(people: list[str]) -> list[str]:
    if len(people) <= 1:
        return people
    norms = []
    for p in people:
        core = re.sub(r"[^a-z0-9\s]", " ", p.lower())
        core = re.sub(r"\*\(alias:.*?\)\*", " ", core)
        norms.append(set(core.split()))
    keep = [True] * len(people)
    for i in range(len(people)):
        if not keep[i]:
            continue
        for j in range(len(people)):
            if i == j or not keep[j]:
                continue
            if norms[i] < norms[j] or (norms[i] <= norms[j] and len(people[i]) < len(people[j])):
                alias = re.sub(r"\s*\*\(alias:.*?\)\*", "", people[i]).strip()
                if "alias:" not in people[j].lower():
                    people[j] = f"{people[j]} *(alias: {alias})*"
                keep[i] = False
                break
    return [p for p, k in zip(people, keep) if k]


def format_grantee(raw: str) -> str:
    people = split_allcaps_people(raw)
    if not people:
        return (raw or "—").strip() or "—"
    return "; ".join(people)


def parse_instrument(title: str, meta: dict, summary: str) -> tuple[str, int | None]:
    inst = (meta.get("instrument") or "").strip().upper()
    if not inst:
        m = re.search(r"\b(I-\d{4}-\d+)\b", title or "", re.I)
        inst = m.group(1).upper() if m else ""
    if not inst:
        m = re.search(r"\b(I-\d{4}-\d+)\b", summary or "", re.I)
        inst = m.group(1).upper() if m else ""
    num = None
    m = re.match(r"^I-(\d{4})-(\d+)$", inst, re.I)
    if m:
        num = int(m.group(2))
    return inst, num


def extract_sides(summary: str) -> tuple[str, str]:
    body = summary or ""
    grantor = ""
    grantee = ""
    mg = re.search(r"^Grantor:\s*(.+)$", body, re.M)
    if mg:
        line = mg.group(1).strip()
        if "→" in line or "->" in line:
            left, right = re.split(r"\s*→\s*|\s*->\s*", line, maxsplit=1)
            left = re.sub(r"^Grantor:\s*", "", left, flags=re.I).strip()
            right = re.sub(r"^Grantee:\s*", "", right, flags=re.I).strip()
            grantor, grantee = left, right
        else:
            grantor = line
    mgr = re.search(r"^Grantee:\s*(.+)$", body, re.M)
    if mgr and not grantee:
        grantee = mgr.group(1).strip()
    ma = re.search(r"Grantor:\s*(.+?)\s*→\s*Grantee:\s*(.+)", body)
    if ma:
        grantor, grantee = ma.group(1).strip(), ma.group(2).strip()
    return grantor, grantee


def plural_type(doc_type: str, n: int) -> str:
    t = (doc_type or "Filing").strip()
    if n == 1:
        return t
    if t.lower().endswith("lien"):
        return t + "s"
    if t.lower().endswith("y") and not t.lower().endswith("ey"):
        return t[:-1] + "ies"
    if not t.lower().endswith("s"):
        return t + "s"
    return t


def md_escape_cell(s: str) -> str:
    return (s or "").replace("|", "\\|").replace("\n", " ").strip()


def main() -> None:
    db = sqlite3.connect(PROFILES, timeout=120)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA busy_timeout=120000")
    prof = db.execute("SELECT id, summary FROM profiles WHERE slug=?", (SLUG,)).fetchone()
    if not prof:
        raise SystemExit("missing profile")
    gid = prof["id"]

    rows = list(
        db.execute(
            """
          SELECT event_date, title, summary, metadata_json
          FROM timeline_entries
          WHERE profile_id=? AND angle='land_records'
            AND title LIKE 'State of Oklahoma%'
            AND summary LIKE '%Grantor:%'
        """,
            (gid,),
        )
    )

    filings: list[dict] = []
    for r in rows:
        meta = {}
        try:
            meta = json.loads(r["metadata_json"] or "{}") or {}
        except Exception:
            meta = {}
        date = (r["event_date"] or "")[:10]
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", date):
            continue
        county = (meta.get("county") or "").strip()
        if not county:
            m = re.search(r"·\s*([^:]+\sCounty)\s*:", r["title"] or "", re.I)
            county = m.group(1).strip() if m else "Unknown County"
        doc_type = (meta.get("docType") or "").strip()
        if not doc_type:
            mt = re.search(r"^Type:\s*(.+)$", r["summary"] or "", re.M)
            doc_type = mt.group(1).strip() if mt else "Filing"
        role = str(meta.get("partyRole") or "")
        grantor, grantee = extract_sides(r["summary"] or "")
        if not grantor:
            grantor = "STATE OF OKLAHOMA" if "grantor" in role.lower() else "—"
        inst, inst_num = parse_instrument(r["title"] or "", meta, r["summary"] or "")
        filings.append(
            {
                "date": date,
                "county": county,
                "docType": doc_type,
                "role": role,
                "grantor": grantor,
                "grantee": grantee,
                "instrument": inst,
                "instNum": inst_num,
            }
        )

    def state_side(f: dict) -> str:
        role = (f["role"] or "").lower()
        grantee_u = (f["grantee"] or "").upper()
        grantor_u = (f["grantor"] or "").upper()
        if "grantor" in role and "grantee" not in role:
            return "Grantor"
        if "grantee" in role and "grantor" not in role:
            return "Grantee"
        if "STATE OF OKLAHOMA" in grantor_u and "STATE OF OKLAHOMA" not in grantee_u:
            return "Grantor"
        if "STATE OF OKLAHOMA" in grantee_u:
            return "Grantee"
        if "grantor" in role:
            return "Grantor"
        return "Grantee"

    def gkey(f: dict) -> tuple:
        return (f["date"], f["county"], f["docType"], state_side(f))

    groups: dict[tuple, list[dict]] = defaultdict(list)
    for f in filings:
        groups[gkey(f)].append(f)

    group_keys = sorted(
        groups.keys(),
        key=lambda k: (k[0], len(groups[k]), k[1], k[2]),
        reverse=True,
    )

    lines: list[str] = [
        "## Land Deeds",
        "",
        f"Oklahoma county recorder filings where **{SUBJECT}** appears as grantor or grantee "
        f"({len(filings):,} instruments across {len({f['county'] for f in filings})} counties, via OKCountyRecords). "
        f"Repeated same-day batches share one header; only instrument # and the counterparty vary.",
        "",
    ]

    batch_count = 0
    table_rows = 0

    for key in group_keys:
        items = groups[key]
        items.sort(key=lambda x: (x["instNum"] is None, x["instNum"] or 0, x["instrument"] or ""))
        date, county, doc_type, side = key
        n = len(items)

        if side == "Grantor":
            shared_label = "Grantor"
            shared_name = SUBJECT
            vary_header = "Grantee(s)"

            def vary_of(f: dict) -> str:
                return format_grantee(f["grantee"])
        else:
            shared_label = "Grantee"
            shared_name = SUBJECT
            vary_header = "Grantor(s)"

            def vary_of(f: dict) -> str:
                return format_grantee(f["grantor"])

        nums = [f["instNum"] for f in items if f["instNum"] is not None]
        insts = [f["instrument"] for f in items if f["instrument"]]
        range_bit = ""
        if len(nums) >= 2 and nums == list(range(nums[0], nums[0] + len(nums))):
            range_bit = f" · **Instrument range:** `{insts[0]}` – `{insts[-1]}`"
        elif len(insts) >= 2:
            range_bit = f" · **Instruments:** `{insts[0]}` … `{insts[-1]}`"
        elif len(insts) == 1:
            range_bit = f" · **Instrument:** `{insts[0]}`"

        type_label = plural_type(doc_type, n)
        header = f"### {pretty_date(date)} — {county} · {type_label} ({n} filing{'s' if n != 1 else ''})"

        lines.append(header)
        lines.append("")
        lines.append(f"**{shared_label}:** {shared_name}{range_bit}")
        lines.append("")
        lines.append(f"| Instrument # | {vary_header} |")
        lines.append("| --- | --- |")
        for f in items:
            inst = f["instrument"] or "—"
            lines.append(f"| `{inst}` | {md_escape_cell(vary_of(f))} |")
            table_rows += 1
        lines.append("")
        if n >= GROUP_MIN:
            batch_count += 1

    md = "\n".join(lines).rstrip() + "\n"
    prev = prof["summary"] or ""
    if re.search(r"^##\s+Land Deeds\b", prev, re.M | re.I):
        next_summary = re.sub(
            r"^##\s+Land Deeds\b[\s\S]*?(?=^##\s+|\Z)",
            md.rstrip() + "\n\n",
            prev,
            count=1,
            flags=re.M | re.I,
        )
    else:
        if re.search(r"^##\s+Timeline\b", prev, re.M | re.I):
            next_summary = re.sub(
                r"(^##\s+Timeline\b)",
                md.rstrip() + r"\n\n\1",
                prev,
                count=1,
                flags=re.M | re.I,
            )
        else:
            next_summary = prev.rstrip() + "\n\n" + md
    next_summary = next_summary.strip() + "\n"

    db.execute(
        "UPDATE profiles SET summary=?, updated_at=? WHERE id=?",
        (next_summary, now_iso(), gid),
    )
    db.commit()
    print(
        json.dumps(
            {
                "filings": len(filings),
                "groups": len(group_keys),
                "batch_groups_ge3": batch_count,
                "table_rows": table_rows,
                "summary_chars": len(next_summary),
                "has_more_stub": "more hydrated" in next_summary,
                "sample_header": next(
                    (ln for ln in lines if "December 2, 2026" in ln and "Comanche" in ln),
                    None,
                ),
                "sample_cols": next((ln for ln in lines if ln.startswith("| Instrument #")), None),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
