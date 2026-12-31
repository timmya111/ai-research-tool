#!/usr/bin/env python3
"""
Extract Moultrie + Doerun CAD owners + deed/sales from Colquitt Beacon dump.

Map-book prefixes (verified against situs / city-owned parcels):
  M*  → City of Moultrie
  D*  → City of Doerun
Plus any county (C*/other) row whose situs or place_hints contain the city token.

Writes under .data/florida-ga-cad/colquitt/:
  moultrie-owners.jsonl / moultrie-sales-deeds.jsonl
  doerun-owners.jsonl / doerun-sales-deeds.jsonl
  moultrie-doerun-parker-owners.jsonl
  moultrie-doerun-extract-summary-2026-12-30.json
"""
from __future__ import annotations

import json
import re
import time
from collections import Counter
from pathlib import Path

OUT = Path("/home/techno/Dev/webDev/ai-research-tool/.data/florida-ga-cad/colquitt")
OWNERS = OUT / "colquitt-county-owners.jsonl"
SALES = OUT / "colquitt-county-sales-prior.jsonl"
NOW = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def map_prefix(parcel_id: str | None) -> str:
    pid = (parcel_id or "").strip()
    m = re.match(r"^([A-Za-z]+)", pid)
    return m.group(1).upper() if m else ""


def classify(owner_row: dict) -> set[str]:
    """Return {'MOULTRIE'} and/or {'DOERUN'} membership tags."""
    tags: set[str] = set()
    pref = map_prefix(owner_row.get("parcel_id"))
    situs = (owner_row.get("situs") or "").upper()
    hints = "|".join(owner_row.get("place_hints") or []).upper()
    blob = f"{situs}|{hints}"
    if pref == "M" or "MOULTRIE" in blob:
        tags.add("MOULTRIE")
    if pref == "D" or "DOERUN" in blob:
        tags.add("DOERUN")
    return tags


def key_of(row: dict) -> str:
    return str(row.get("key_value") or row.get("parcel_id") or "").strip()


def is_parker(name: str | None) -> bool:
    return bool(re.search(r"\bPARKER\b", (name or "").upper()))


def main() -> None:
    moultrie_keys: set[str] = set()
    doerun_keys: set[str] = set()
    moultrie_owners: list[dict] = []
    doerun_owners: list[dict] = []
    parker_rows: list[dict] = []
    reason_m = Counter()
    reason_d = Counter()

    with OWNERS.open() as f:
        for line in f:
            row = json.loads(line)
            tags = classify(row)
            if not tags:
                continue
            pref = map_prefix(row.get("parcel_id"))
            enriched = dict(row)
            enriched["extract_places"] = sorted(tags)
            enriched["map_prefix"] = pref
            enriched["extract_at"] = NOW
            k = key_of(row)
            if "MOULTRIE" in tags:
                moultrie_keys.add(k)
                moultrie_owners.append(enriched)
                reason_m["prefix_M" if pref == "M" else "situs_or_hint"] += 1
            if "DOERUN" in tags:
                doerun_keys.add(k)
                doerun_owners.append(enriched)
                reason_d["prefix_D" if pref == "D" else "situs_or_hint"] += 1
            owner_name = row.get("owner") or ""
            if is_parker(owner_name):
                parker_rows.append(enriched)

    # Join sales/deeds
    moultrie_sales: list[dict] = []
    doerun_sales: list[dict] = []
    deed_events_m = deed_events_d = 0
    with SALES.open() as f:
        for line in f:
            row = json.loads(line)
            k = key_of(row)
            n_sales = len(row.get("sales") or [])
            if k in moultrie_keys:
                out = dict(row)
                out["extract_places"] = ["MOULTRIE"]
                if k in doerun_keys:
                    out["extract_places"] = ["MOULTRIE", "DOERUN"]
                out["extract_at"] = NOW
                moultrie_sales.append(out)
                deed_events_m += n_sales
            if k in doerun_keys:
                out = dict(row)
                out["extract_places"] = ["DOERUN"]
                if k in moultrie_keys:
                    out["extract_places"] = ["MOULTRIE", "DOERUN"]
                out["extract_at"] = NOW
                doerun_sales.append(out)
                deed_events_d += n_sales

    def write_jsonl(path: Path, rows: list[dict]) -> int:
        with path.open("w") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
        return len(rows)

    n_mo = write_jsonl(OUT / "moultrie-owners.jsonl", moultrie_owners)
    n_do = write_jsonl(OUT / "doerun-owners.jsonl", doerun_owners)
    n_ms = write_jsonl(OUT / "moultrie-sales-deeds.jsonl", moultrie_sales)
    n_ds = write_jsonl(OUT / "doerun-sales-deeds.jsonl", doerun_sales)
    n_pk = write_jsonl(OUT / "moultrie-doerun-parker-owners.jsonl", parker_rows)

    summary = {
        "corpus": "moultrie-doerun-cad-deed-extract-2026-12-30",
        "county": "Colquitt",
        "state": "GA",
        "source_owners": str(OWNERS),
        "source_sales": str(SALES),
        "source_meta": "Beacon AppID=665 ColquittCountyGA full-county pull 2026-12-28",
        "extracted_at": NOW,
        "classification": {
            "moultrie": "parcel_id map prefix M* OR situs/place_hints contain MOULTRIE",
            "doerun": "parcel_id map prefix D* OR situs/place_hints contain DOERUN",
            "note": "Most city situs lines are street-only; M*/D* map books are the primary city filter.",
        },
        "moultrie": {
            "owners": n_mo,
            "sales_detail_parcels": n_ms,
            "deed_sale_events": deed_events_m,
            "tag_reasons": dict(reason_m),
            "files": ["moultrie-owners.jsonl", "moultrie-sales-deeds.jsonl"],
        },
        "doerun": {
            "owners": n_do,
            "sales_detail_parcels": n_ds,
            "deed_sale_events": deed_events_d,
            "tag_reasons": dict(reason_d),
            "files": ["doerun-owners.jsonl", "doerun-sales-deeds.jsonl"],
        },
        "overlap_keys": len(moultrie_keys & doerun_keys),
        "parker_owners_in_extract": n_pk,
        "parker_file": "moultrie-doerun-parker-owners.jsonl",
        "deed_fields": [
            "sale_date",
            "deed_book_page",
            "plat_book_page",
            "sale_price",
            "reason",
            "grantor",
            "grantee",
        ],
    }
    (OUT / "moultrie-doerun-extract-summary-2026-12-30.json").write_text(
        json.dumps(summary, indent=2) + "\n"
    )
    print(json.dumps(summary, indent=2))
    print("DONE_EXTRACT")


if __name__ == "__main__":
    main()
