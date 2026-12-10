#!/usr/bin/env python3
"""Remove bare ticker identifiers when a qualified same-listing ticker already exists.

Example: keep US:NYSE:ARE or NYSE:ARE; delete ARE on the same firm.
Also upgrades leftover bare tickers to MARKET:SYMBOL when metadata.exchange is known.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB_PATH = Path(os.environ.get("PROFILES_DB", str(ROOT / ".data/profiles/profiles.sqlite")))
DRY = os.environ.get("DRY_RUN") == "1"

VENUES = {
    "NYSE": ("NYSE", "US"),
    "NASDAQ": ("NASDAQ", "US"),
    "NASD": ("NASDAQ", "US"),
    "NDAQ": ("NASDAQ", "US"),
    "AMEX": ("NYSEAMERICAN", "US"),
    "NYSEAMERICAN": ("NYSEAMERICAN", "US"),
    "LSE": ("LSE", "GB"),
    "LON": ("LSE", "GB"),
    "TSX": ("TSX", "CA"),
    "XETRA": ("XETRA", "DE"),
    "FRA": ("XETRA", "DE"),
    "HKEX": ("HKEX", "HK"),
    "SEHK": ("HKEX", "HK"),
    "EURONEXT": ("EURONEXT", None),
    "EPA": ("EURONEXT", "FR"),
    "PAR": ("EURONEXT", "FR"),
    "AMS": ("EURONEXT", "NL"),
}


def resolve(value: str, exchange_hint: str | None) -> tuple[str, str, str] | None:
    raw = re.sub(r"\s+", "", (value or "").strip().upper())
    if not raw:
        return None
    parts = [p for p in raw.split(":") if p]
    market = None
    country = None
    symbol = None
    if len(parts) >= 3:
        ctok, mtok, symbol = parts[0], parts[1], ":".join(parts[2:])
        venue = VENUES.get(mtok)
        if venue and symbol:
            market, vcountry = venue
            country = vcountry or (ctok if re.fullmatch(r"[A-Z]{2}", ctok) else None)
    elif len(parts) == 2:
        venue = VENUES.get(parts[0])
        if venue:
            market, country = venue
            symbol = parts[1]
        else:
            symbol = parts[1]
    else:
        symbol = parts[0]

    if not symbol:
        return None
    if not market and exchange_hint:
        venue = VENUES.get(re.sub(r"[^A-Z0-9]", "", exchange_hint.upper()))
        if venue:
            market, country = venue
    if not market or not country:
        return None
    return country, market, symbol


def listing_key(value: str, exchange_hint: str | None) -> str:
    r = resolve(value, exchange_hint)
    if not r:
        return ""
    country, market, symbol = r
    return f"{country}:{market}:{symbol}".lower()


def main() -> int:
    if not DB_PATH.exists():
        print(f"missing db {DB_PATH}", file=sys.stderr)
        return 1
    db = sqlite3.connect(str(DB_PATH))
    db.row_factory = sqlite3.Row

    firms = db.execute(
        """
        SELECT p.id, p.slug, p.metadata_json
        FROM profiles p
        WHERE EXISTS (
          SELECT 1 FROM profile_identifiers i
          WHERE i.profile_id = p.id AND lower(i.scheme) = 'ticker'
        )
        """
    ).fetchall()

    deleted = 0
    upgraded = 0
    for firm in firms:
        try:
            meta = json.loads(firm["metadata_json"] or "{}")
        except Exception:
            meta = {}
        exchange = None
        for k in ("exchange", "listingExchange"):
            v = meta.get(k)
            if isinstance(v, str) and v.strip():
                exchange = v.strip()
                break

        tickers = db.execute(
            """
            SELECT id, value, normalized_value, source_corpus
            FROM profile_identifiers
            WHERE profile_id = ? AND lower(scheme) = 'ticker'
            ORDER BY CASE WHEN value LIKE '%:%' THEN 0 ELSE 1 END, value
            """,
            (firm["id"],),
        ).fetchall()
        if len(tickers) < 1:
            continue

        by_key: dict[str, list[sqlite3.Row]] = {}
        for t in tickers:
            key = listing_key(t["value"], exchange) or f"raw:{(t['value'] or '').lower()}"
            by_key.setdefault(key, []).append(t)

        for key, rows in by_key.items():
            if key.startswith("raw:"):
                # Bare unknown listing: if exchange known, upgrade to MARKET:SYMBOL
                if len(rows) == 1 and exchange and ":" not in (rows[0]["value"] or ""):
                    resolved = resolve(rows[0]["value"], exchange)
                    if resolved:
                        country, market, symbol = resolved
                        new_val = f"{market}:{symbol}"
                        new_norm = new_val.lower()
                        if DRY:
                            print(f"{firm['slug']}: upgrade {rows[0]['value']} -> {new_val}")
                        else:
                            # Avoid UNIQUE collision if somehow present
                            exists = db.execute(
                                """
                                SELECT id FROM profile_identifiers
                                WHERE profile_id=? AND lower(scheme)='ticker' AND normalized_value=?
                                """,
                                (firm["id"], new_norm),
                            ).fetchone()
                            if exists:
                                db.execute("DELETE FROM profile_identifiers WHERE id=?", (rows[0]["id"],))
                                deleted += 1
                            else:
                                db.execute(
                                    """
                                    UPDATE profile_identifiers
                                    SET value=?, normalized_value=?
                                    WHERE id=?
                                    """,
                                    (new_val, new_norm, rows[0]["id"]),
                                )
                                upgraded += 1
                continue

            if len(rows) < 2:
                continue
            qualified = [r for r in rows if ":" in (r["value"] or "")]
            bare = [r for r in rows if ":" not in (r["value"] or "")]
            keep = qualified[0] if qualified else rows[0]
            drop = [r for r in rows if r["id"] != keep["id"]]
            # Prefer dropping bare duplicates; if multiple qualified, keep first (usually US:NYSE:…)
            if bare:
                drop = bare + [r for r in qualified[1:]]
            for r in drop:
                print(f"{firm['slug']}: delete ticker {r['value']} (keep {keep['value']})")
                if not DRY:
                    db.execute("DELETE FROM profile_identifiers WHERE id=?", (r["id"],))
                deleted += 1

        if not DRY:
            db.commit()

    if DRY:
        print(f"DRY_RUN would delete={deleted} upgrade={upgraded}")
    else:
        print(f"DONE deleted={deleted} upgraded={upgraded}")
    db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
