#!/usr/bin/env python3
"""Fix BNP dense deed summaries: drop bare role-only Grantor/Grantee lead-in that breaks UI party parse."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone

PROFILES_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
PID = "007232bc-328c-453c-9d7d-3054595a3e99"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

# Leading "Grantor: BNP…\n" or "Grantee: BNP…\n" before Type:/Grantor:…→ line
LEAD_ROLE_RE = re.compile(
    r"^(Grantor|Grantee):\s*BNP PARIBAS(?:\s*S\.?A\.?)?\s*\n(?=Type:)",
    re.I,
)


def fix_summary(s: str) -> str:
    s2 = LEAD_ROLE_RE.sub("", s or "", count=1)
    # Also collapse "Grantor: X → Grantee: —" when grantee missing but Legal present — leave as-is
    return s2


def main() -> None:
    pdb = sqlite3.connect(PROFILES_DB, timeout=60)
    pdb.execute("PRAGMA busy_timeout=60000")
    pdb.row_factory = sqlite3.Row
    rows = pdb.execute(
        """SELECT id, title, summary, metadata_json FROM timeline_entries
           WHERE profile_id=? AND angle='land_records'""",
        (PID,),
    ).fetchall()
    fixed = 0
    for r in rows:
        s = r["summary"] or ""
        s2 = fix_summary(s)
        if s2 == s:
            continue
        meta = json.loads(r["metadata_json"] or "{}")
        meta["deedPartyLineFixedAt"] = NOW
        pdb.execute(
            "UPDATE timeline_entries SET summary=?, metadata_json=? WHERE id=?",
            (s2, json.dumps(meta, ensure_ascii=False), r["id"]),
        )
        fixed += 1
        print(f"fixed {r['title'][:70]}")
        print("  before:", s.splitlines()[0][:80])
        print("  after: ", s2.splitlines()[0][:80])
    pdb.commit()
    print(f"done fixed={fixed}")

    # sanity: show Murray 1965/1967 party lines
    for needle in ("I-2024-001965", "I-2024-001967", "I-2025-000201"):
        r = pdb.execute(
            """SELECT title, summary FROM timeline_entries
               WHERE profile_id=? AND title LIKE ? LIMIT 1""",
            (PID, f"%{needle}%"),
        ).fetchone()
        if r:
            print("---", needle)
            print(r["summary"][:280])


if __name__ == "__main__":
    main()
