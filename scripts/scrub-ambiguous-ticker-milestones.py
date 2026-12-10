#!/usr/bin/env python3
"""Remove false Related-news / Timeline appends from ambiguous tickers (ARE/AIR/WELL/…).

Pass 1 (original): timeline_entries whose matchSignals include ticker:<ambiguous>
and Related news% links that do not mention the firm.

Pass 2 (extended): for the same ambiguous-ticker firms, also remove
summary-timeline / summary-timeline-mirror / auto-profile-pipeline / news_rss:*
entries that do not mention the firm (strong ticker or real name/alias ≥5 chars,
excluding bare ticker-as-alias), plus links to historic_event:news-* (or
mentioned_in / auto-profile-pipeline) that lack a firm mention in peer text.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB_PATH = Path(os.environ.get("PROFILES_DB", str(ROOT / ".data/profiles/profiles.sqlite")))
DRY = os.environ.get("DRY_RUN") == "1"
SLUG_FILTER = {s.strip() for s in os.environ.get("SLUGS", "").split(",") if s.strip()}

AMBIGUOUS = {
    "ARE", "AIR", "ALL", "AND", "ANY", "ARM", "ART", "BAD", "BIG", "BIT", "BOX", "BUS", "BUY",
    "CAN", "CAR", "CUT", "DAY", "EAR", "EAT", "FAR", "FEW", "FIT", "FLY", "FOR", "FUN", "GAS",
    "GUN", "HAS", "HER", "HIS", "HIT", "HOT", "ICE", "ITS", "JOB", "KEY", "LAB", "LAW", "LAY",
    "LED", "LEG", "LIE", "LOT", "LOW", "MAIN", "MAN", "MAP", "MEN", "MET", "MID", "NET", "NEW",
    "NOR", "NOT", "NOV", "NOW", "ODD", "OFF", "OIL", "OLD", "ONE", "OUR", "OUT", "OWN", "PAY",
    "PER", "PUT", "RED", "RUN", "SAY", "SEA", "SEE", "SET", "SHE", "SIR", "SIT", "SIX", "SKY",
    "SON", "SUN", "TAX", "TEN", "THE", "TOO", "TOP", "TRY", "TWO", "USE", "VIA", "WAR", "WAY",
    "WELL", "WHO", "WHY", "WIN", "YES", "YET", "YOU",
    "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "DEC",
}

PIPELINE_CORPORA = {
    "summary-timeline",
    "summary-timeline-mirror",
    "auto-profile-pipeline",
}


def ticker_symbol(raw: str) -> str:
    raw = (raw or "").strip()
    if ":" in raw:
        raw = raw.split(":")[-1]
    return raw.strip()


def needs_strong(symbol: str) -> bool:
    sym = ticker_symbol(symbol)
    if not sym:
        return True
    if len(sym) <= 2:
        return True
    return sym.upper() in AMBIGUOUS


def strong_ticker_hit(hay: str, symbol: str) -> bool:
    sym = re.escape(ticker_symbol(symbol))
    pats = [
        rf"\${sym}\b",
        rf"\({sym}\)",
        rf"\b(?:NYSE|NASDAQ|AMEX)\s*[:\s]+\(?{sym}\)?\b",
        rf"\bTicker\s*[:\s]+\(?{sym}\)?\b",
    ]
    return any(re.search(p, hay, re.I) for p in pats)


def signal_ambiguous(sig: str) -> bool:
    m = re.match(r"^ticker:(.+)$", str(sig or ""), re.I)
    if not m:
        return False
    return needs_strong(m.group(1))


def is_pipeline_corpus(corpus: str | None) -> bool:
    c = (corpus or "").strip()
    if c in PIPELINE_CORPORA:
        return True
    if c.startswith("news_rss:"):
        return True
    return False


def safe_name_needles(name: str, aliases: list[str], tickers: list[str]) -> list[str]:
    """Names/aliases safe to use as keep-evidence (not bare ticker words)."""
    ticker_l = {t.lower() for t in tickers if t}
    out: list[str] = []
    for n in [name, *aliases]:
        needle = (n or "").strip().lower()
        if len(needle) < 5:
            continue
        if needle in ticker_l:
            continue
        # Skip exchange-prefixed ticker aliases like "nyse: are"
        if re.fullmatch(r"(nyse|nasdaq|amex)\s*:?\s*[a-z0-9]{1,5}", needle):
            continue
        if needs_strong(needle) and len(needle) <= 4:
            continue
        out.append(needle)
    return out


def mentions_firm(hay: str, name: str, aliases: list[str], tickers: list[str]) -> bool:
    text = hay or ""
    for t in tickers:
        if strong_ticker_hit(text, t):
            return True
    low = text.lower()
    for needle in safe_name_needles(name, aliases, tickers):
        if needle in low:
            return True
    return False


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def scrub_summary_bullets(summary: str, delete_titles: set[str]) -> str | None:
    if not summary or not delete_titles:
        return None
    kept = []
    changed = False
    for line in summary.split("\n"):
        m = re.match(r"^- \*\*[^*]+\*\* — (.+)$", line)
        if m:
            claim = m.group(1).strip()
            drop = any(
                claim == t
                or t.startswith(claim)
                or claim.startswith(t[: min(60, len(t))])
                for t in delete_titles
            )
            if drop:
                changed = True
                continue
        kept.append(line)
    if not changed:
        return None
    new_summary = "\n".join(kept)
    new_summary = re.sub(r"\n{3,}", "\n\n", new_summary).rstrip() + ("\n" if kept else "")
    return new_summary if new_summary != summary else None


def strip_historic_event_tag(db: sqlite3.Connection, firm_id: str) -> bool:
    """Firms should not carry categoryTags historic_event (hydration drift)."""
    row = db.execute(
        "SELECT metadata_json FROM profiles WHERE id=?", (firm_id,)
    ).fetchone()
    if not row:
        return False
    try:
        meta = json.loads(row["metadata_json"] or "{}")
    except Exception:
        return False
    tags = meta.get("categoryTags")
    if not isinstance(tags, list) or "historic_event" not in tags:
        # also check denormalized column if present
        return False
    meta["categoryTags"] = [t for t in tags if t != "historic_event"]
    db.execute(
        "UPDATE profiles SET metadata_json=?, updated_at=? WHERE id=?",
        (json.dumps(meta, ensure_ascii=False), now_iso(), firm_id),
    )
    return True


def main() -> int:
    if not DB_PATH.exists():
        print(f"missing db {DB_PATH}", file=sys.stderr)
        return 1
    db = sqlite3.connect(str(DB_PATH))
    db.row_factory = sqlite3.Row

    firms = db.execute(
        """
        SELECT p.id, p.slug, p.name, p.summary
        FROM profiles p
        WHERE p.profile_type = 'firm'
          AND EXISTS (
            SELECT 1 FROM profile_identifiers i
            WHERE i.profile_id = p.id AND i.scheme = 'ticker'
          )
        """
    ).fetchall()

    total_e = total_l = total_s = total_tag = 0
    for firm in firms:
        if SLUG_FILTER and firm["slug"] not in SLUG_FILTER:
            continue
        tickers = [
            ticker_symbol(r["value"])
            for r in db.execute(
                "SELECT value FROM profile_identifiers WHERE profile_id=? AND scheme='ticker'",
                (firm["id"],),
            )
        ]
        tickers = sorted({t for t in tickers if t and needs_strong(t)})
        if not tickers:
            continue
        aliases = [
            r["alias"]
            for r in db.execute(
                "SELECT alias FROM profile_aliases WHERE profile_id=?",
                (firm["id"],),
            )
        ]

        delete_entries: list[str] = []
        delete_titles: set[str] = set()
        for e in db.execute(
            "SELECT id, title, summary, source_corpus, metadata_json FROM timeline_entries WHERE profile_id=?",
            (firm["id"],),
        ):
            try:
                meta = json.loads(e["metadata_json"] or "{}")
            except Exception:
                meta = {}
            signals = meta.get("matchSignals") or []
            corpus = e["source_corpus"]
            via_signal = any(signal_ambiguous(s) for s in signals)
            via_pipeline = is_pipeline_corpus(corpus) or bool(meta.get("fromSummaryTimeline"))
            if not via_signal and not via_pipeline:
                continue
            hay = f"{e['title'] or ''}\n{e['summary'] or ''}"
            if mentions_firm(hay, firm["name"], aliases, tickers):
                continue
            delete_entries.append(e["id"])
            if e["title"]:
                delete_titles.add(str(e["title"]).strip())

        delete_links: list[str] = []
        for l in db.execute(
            """
            SELECT l.id, l.role_label, l.relation_type, l.source_corpus, l.evidence_note,
                   l.from_profile_id,
                   pf.slug AS from_slug, pt.slug AS to_slug,
                   pf.name AS from_name, pt.name AS to_name,
                   pf.profile_type AS from_type, pt.profile_type AS to_type
            FROM profile_links l
            JOIN profiles pf ON pf.id = l.from_profile_id
            JOIN profiles pt ON pt.id = l.to_profile_id
            WHERE (l.from_profile_id = ? OR l.to_profile_id = ?)
            """,
            (firm["id"], firm["id"]),
        ):
            role = l["role_label"] or ""
            rel = l["relation_type"] or ""
            src = l["source_corpus"] or ""
            peer_slug = l["to_slug"] if l["from_profile_id"] == firm["id"] else l["from_slug"]
            peer_name = l["to_name"] if l["from_profile_id"] == firm["id"] else l["from_name"]
            peer_type = l["to_type"] if l["from_profile_id"] == firm["id"] else l["from_type"]

            is_related_news = role.startswith("Related news")
            is_news_peer = bool(peer_slug and "historic_event:news-" in peer_slug)
            is_pipeline_link = src in ("auto-profile-pipeline", "summary-timeline", "summary-timeline-mirror") or src.startswith(
                "news_rss:"
            )
            is_mentioned = rel in ("mentioned_in", "related_to", "business_tie") and (
                is_news_peer or is_pipeline_link
            )

            if not (is_related_news or (is_news_peer and is_pipeline_link) or (is_mentioned and is_news_peer)):
                continue

            hay = f"{peer_name or ''}\n{peer_slug or ''}\n{role}\n{l['evidence_note'] or ''}"
            if mentions_firm(hay, firm["name"], aliases, tickers):
                continue
            # Keep curated non-news historic ties even if role is business_tie
            if peer_type == "historic_event" and peer_slug and "historic_event:news-" not in peer_slug:
                if not is_related_news and not is_pipeline_link:
                    continue
            delete_links.append(l["id"])

        tag_fix = False
        # Always try to strip historic_event tag drift on ambiguous-ticker firms we touch
        # (and when there is junk to remove).
        if delete_entries or delete_links:
            tag_fix = True

        if not delete_entries and not delete_links:
            # still fix tag-only drift
            if not DRY:
                if strip_historic_event_tag(db, firm["id"]):
                    total_tag += 1
                    db.commit()
                    print(f"{firm['slug']}: stripped historic_event categoryTag")
            continue

        print(
            f"{firm['slug']}: remove entries={len(delete_entries)} links={len(delete_links)} "
            f"tickers={','.join(tickers)}"
        )
        if DRY:
            continue

        for eid in delete_entries:
            db.execute("DELETE FROM timeline_entries WHERE id=?", (eid,))
        for lid in delete_links:
            db.execute("DELETE FROM profile_links WHERE id=?", (lid,))
        total_e += len(delete_entries)
        total_l += len(delete_links)

        new_summary = scrub_summary_bullets(firm["summary"] or "", delete_titles)
        if new_summary is not None:
            db.execute(
                "UPDATE profiles SET summary=?, updated_at=? WHERE id=?",
                (new_summary, now_iso(), firm["id"]),
            )
            total_s += 1

        if strip_historic_event_tag(db, firm["id"]):
            total_tag += 1

        db.commit()

    if DRY:
        print("DRY_RUN done (no writes).")
    else:
        print(
            f"DONE removed entries={total_e} links={total_l} "
            f"summaries_touched={total_s} tags_stripped={total_tag}"
        )
    db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
