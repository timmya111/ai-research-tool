#!/usr/bin/env python3
"""
Ollama-powered duplicate profile finder and merger for profiles.sqlite.
Requires >= 2 independent indicators (configurable via --min-indicators)
confirmed by Ollama before merging.
"""
import argparse
import json
import re
import sqlite3
import time
import urllib.request
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_DB = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/profiles.sqlite"
DEFAULT_AUDIT = "/home/techno/Dev/webDev/ai-research-tool/.data/profiles/ollama-dedupe-audit.jsonl"
DEFAULT_OLLAMA = "http://127.0.0.1:11434"
DEFAULT_MODEL = "qwen2.5:7b"

LEGAL_SUFFIXES = {
    "inc", "incorporated", "llc", "l.l.c", "llp", "l.l.p", "lp", "l.p",
    "pc", "p.c", "pllc", "ltd", "limited", "corp", "corporation",
    "co", "company", "plc", "sa", "ag", "gmbh", "na", "n.a", "fsb",
}
DOMAIN_RE = re.compile(r"https?://(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})|@([a-z0-9.-]+\.[a-z]{2,})", re.I)

SYSTEM_PROMPT = """You are a precise entity-resolution adjudicator for a knowledge graph.
Decide whether Profile A and Profile B represent the EXACT SAME real-world entity.
Rules:
1. A merge REQUIRES MORE THAN ONE independent positive indicator (at least 2) that they are the same entity. Valid positive indicators include:
   - matching_name_or_legal_variant (e.g. "Boston Consulting Group" vs "The Boston Consulting Group (BCG)", "Suncor Energy" vs "Suncor Energy Inc.", "Alcatel-Lucent" vs "Alcatel-Lucent S.A.")
   - matching_industry_or_description (summaries describe the same company/person/activity)
   - shared_neighbors (overlapping connected people/firms/links)
   - shared_location (same city/state/country)
   - shared_domain_or_identifier (same website, email domain, CRD, CIK, ticker)
2. Missing fields on one profile (e.g., a thin stub with no locations/identifiers/domains yet) are NOT contradictions. Never treat "different slugs" as a reason to reject a merge.
3. Do NOT merge distinct regional subsidiaries or branches (e.g., "HCL Technologies Shanghai Limited" vs "HCL Technologies Ltd", or "A.T. Kearney Hong Kong Ltd" vs "A.T. Kearney"), nor two different people who only share a common name with no other overlap.
4. Put ONLY positive matching indicators in "indicators" (leave empty if same_entity is false).
5. Choose "canonical" as "A" or "B" (prefer the older, more complete profile with cleaner slug and richer summary/links).
Return ONLY valid JSON matching the schema."""

RESPONSE_SCHEMA = {
    "type": "object",
    "properties": {
        "same_entity": {"type": "boolean"},
        "confidence": {"type": "number"},
        "indicators": {"type": "array", "items": {"type": "string"}},
        "canonical": {"type": "string", "enum": ["A", "B"]},
        "reason": {"type": "string"},
    },
    "required": ["same_entity", "confidence", "indicators", "canonical", "reason"],
}


def canon_key(name: str) -> str:
    s = (name or "").lower()
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    tokens = [t for t in s.split() if t and t not in LEGAL_SUFFIXES]
    if tokens and tokens[0] == "the":
        tokens = tokens[1:]
    return " ".join(tokens)


def extract_domains(text: str) -> set:
    out = set()
    for m in DOMAIN_RE.finditer(text or ""):
        d = (m.group(1) or m.group(2) or "").lower()
        if d and not d.endswith(("wikipedia.org", "sec.gov", "occ.ok.gov", "finra.org")):
            out.add(d)
    return out


def fetch_profile_context(cur, pid: str) -> dict:
    p = dict(cur.execute(
        "SELECT id, slug, profile_type, name, status, summary, created_at FROM profiles WHERE id = ?",
        (pid,),
    ).fetchone())
    locs = [r[0] for r in cur.execute(
        "SELECT COALESCE(raw, geo_key) FROM profile_locations WHERE profile_id = ? LIMIT 8", (pid,)
    ).fetchall()]
    idents = [f"{r[0]}:{r[1]}" for r in cur.execute(
        "SELECT scheme, value FROM profile_identifiers WHERE profile_id = ? LIMIT 8", (pid,)
    ).fetchall()]
    links = cur.execute("""
        SELECT l.relation_type,
               CASE WHEN l.from_profile_id = ? THEN p2.name ELSE p1.name END AS other_name,
               CASE WHEN l.from_profile_id = ? THEN l.to_profile_id ELSE l.from_profile_id END AS other_id
        FROM profile_links l
        LEFT JOIN profiles p1 ON p1.id = l.from_profile_id
        LEFT JOIN profiles p2 ON p2.id = l.to_profile_id
        WHERE l.from_profile_id = ? OR l.to_profile_id = ?
        LIMIT 12
    """, (pid, pid, pid, pid)).fetchall()
    p["locations"] = locs
    p["identifiers"] = idents
    p["neighbor_ids"] = {r[2] for r in links if r[2]}
    p["links_preview"] = [f"{r[0]}:{r[1]}" for r in links if r[1]]
    p["domains"] = sorted(extract_domains(p.get("summary") or ""))
    p["link_count"] = cur.execute(
        "SELECT COUNT(*) FROM profile_links WHERE from_profile_id = ? OR to_profile_id = ?", (pid, pid)
    ).fetchone()[0]
    return p


def call_ollama(ollama_url: str, model: str, a: dict, b: dict, num_ctx: int = 4096) -> dict:
    shared_neighbors = len(a["neighbor_ids"] & b["neighbor_ids"])
    shared_domains = sorted(set(a["domains"]) & set(b["domains"]))
    shared_idents = sorted(set(a["identifiers"]) & set(b["identifiers"]))
    shared_locs = sorted(set(x.lower() for x in a["locations"]) & set(x.lower() for x in b["locations"]))

    user_payload = {
        "deterministic_overlaps": {
            "same_type": a["profile_type"] == b["profile_type"],
            "shared_neighbor_count": shared_neighbors,
            "shared_domains": shared_domains,
            "shared_identifiers": shared_idents,
            "shared_locations": shared_locs,
        },
        "A": {
            "slug": a["slug"], "type": a["profile_type"], "name": a["name"],
            "created_at": a["created_at"], "link_count": a["link_count"],
            "locations": a["locations"][:5], "identifiers": a["identifiers"][:5],
            "domains": a["domains"][:4], "links": a["links_preview"][:8],
            "summary": (a["summary"] or "")[:600],
        },
        "B": {
            "slug": b["slug"], "type": b["profile_type"], "name": b["name"],
            "created_at": b["created_at"], "link_count": b["link_count"],
            "locations": b["locations"][:5], "identifiers": b["identifiers"][:5],
            "domains": b["domains"][:4], "links": b["links_preview"][:8],
            "summary": (b["summary"] or "")[:600],
        },
    }

    req_body = json.dumps({
        "model": model,
        "stream": False,
        "keep_alive": "30m",
        "format": RESPONSE_SCHEMA,
        "options": {"temperature": 0, "num_ctx": num_ctx, "num_predict": 256},
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(user_payload)},
        ],
    }).encode("utf-8")

    req = urllib.request.Request(
        f"{ollama_url.rstrip('/')}/api/chat",
        data=req_body,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    content = data["message"]["content"]
    return json.loads(content)


def merge_profiles(conn, dup_id: str, canon_id: str, dup_slug: str, now: str):
    cur = conn.cursor()
    with conn:
        for l in cur.execute("SELECT * FROM profile_links WHERE from_profile_id = ?", (dup_id,)).fetchall():
            to_id = l["to_profile_id"]
            if to_id == canon_id:
                cur.execute("DELETE FROM profile_links WHERE id = ?", (l["id"],))
                continue
            rl = l["role_label"] or ""
            new_dk = f"{canon_id}|{to_id}|{l['relation_type']}|{rl}"
            if cur.execute("SELECT 1 FROM profile_links WHERE dedupe_key = ?", (new_dk,)).fetchone():
                cur.execute("DELETE FROM profile_links WHERE id = ?", (l["id"],))
            else:
                cur.execute(
                    "UPDATE profile_links SET from_profile_id = ?, dedupe_key = ?, updated_at = ? WHERE id = ?",
                    (canon_id, new_dk, now, l["id"]),
                )

        for l in cur.execute("SELECT * FROM profile_links WHERE to_profile_id = ?", (dup_id,)).fetchall():
            fr_id = l["from_profile_id"]
            if fr_id == canon_id:
                cur.execute("DELETE FROM profile_links WHERE id = ?", (l["id"],))
                continue
            rl = l["role_label"] or ""
            new_dk = f"{fr_id}|{canon_id}|{l['relation_type']}|{rl}"
            if cur.execute("SELECT 1 FROM profile_links WHERE dedupe_key = ?", (new_dk,)).fetchone():
                cur.execute("DELETE FROM profile_links WHERE id = ?", (l["id"],))
            else:
                cur.execute(
                    "UPDATE profile_links SET to_profile_id = ?, dedupe_key = ?, updated_at = ? WHERE id = ?",
                    (canon_id, new_dk, now, l["id"]),
                )

        cur.execute("UPDATE OR IGNORE profile_locations SET profile_id = ? WHERE profile_id = ?", (canon_id, dup_id))
        cur.execute("DELETE FROM profile_locations WHERE profile_id = ?", (dup_id,))

        cur.execute("UPDATE OR IGNORE profile_identifiers SET profile_id = ? WHERE profile_id = ?", (canon_id, dup_id))
        cur.execute("DELETE FROM profile_identifiers WHERE profile_id = ?", (dup_id,))

        cur.execute("UPDATE OR IGNORE timeline_entries SET profile_id = ? WHERE profile_id = ?", (canon_id, dup_id))
        cur.execute("DELETE FROM timeline_entries WHERE profile_id = ?", (dup_id,))

        cur.execute("UPDATE OR IGNORE profile_aliases SET profile_id = ? WHERE profile_id = ?", (canon_id, dup_id))
        cur.execute("DELETE FROM profile_aliases WHERE profile_id = ?", (dup_id,))
        cur.execute("""
            INSERT OR IGNORE INTO profile_aliases (id, profile_id, alias, normalized_alias, alias_kind, confidence, source_corpus)
            VALUES (?, ?, ?, ?, 'retired_slug', 1.0, 'ollama-dedupe-merge')
        """, (str(uuid.uuid4()), canon_id, dup_slug, dup_slug))

        cur.execute("DELETE FROM profiles WHERE id = ?", (dup_id,))


def main():
    ap = argparse.ArgumentParser(description="Ollama-powered duplicate profile finder & merger")
    ap.add_argument("--db", default=DEFAULT_DB)
    ap.add_argument("--audit", default=DEFAULT_AUDIT)
    ap.add_argument("--ollama-url", default=DEFAULT_OLLAMA)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--type", default="firm", help="profile_type filter (firm, person, government, nonprofit, education, all)")
    ap.add_argument("--limit", type=int, default=20, help="Max candidate pairs to adjudicate")
    ap.add_argument("--min-indicators", type=int, default=2)
    ap.add_argument("--min-confidence", type=float, default=0.85)
    ap.add_argument("--apply", action="store_true", help="Apply merges (default is dry-run)")
    args = ap.parse_args()

    conn = sqlite3.connect(args.db, timeout=30)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    if args.type == "all":
        rows = cur.execute(
            "SELECT id, slug, profile_type, name FROM profiles WHERE status = 'active' AND profile_type != 'structure'"
        ).fetchall()
    else:
        rows = cur.execute(
            "SELECT id, slug, profile_type, name FROM profiles WHERE status = 'active' AND profile_type = ?",
            (args.type,),
        ).fetchall()

    buckets = defaultdict(list)
    for r in rows:
        k = canon_key(r["name"])
        if len(k) >= 4:
            buckets[(r["profile_type"], k)].append(r["id"])

    pairs = []
    for (ptype, k), pids in buckets.items():
        if 2 <= len(pids) <= 4:
            for i in range(len(pids)):
                for j in range(i + 1, len(pids)):
                    pairs.append((pids[i], pids[j], k))

    print(f"Found {len(pairs)} candidate pairs for type={args.type}. Evaluating up to {args.limit} with {args.model}...")
    merged_ids = set()
    merges_done = 0
    evaluated = 0
    t0 = time.time()
    audit_path = Path(args.audit)
    audit_path.parent.mkdir(parents=True, exist_ok=True)

    for pid_a, pid_b, key in pairs:
        if evaluated >= args.limit:
            break
        if pid_a in merged_ids or pid_b in merged_ids:
            continue
        a = fetch_profile_context(cur, pid_a)
        b = fetch_profile_context(cur, pid_b)
        evaluated += 1
        ts = time.time()
        try:
            verdict = call_ollama(args.ollama_url, args.model, a, b)
        except Exception as e:
            print(f"[ERR] {a['slug']} vs {b['slug']}: {e}")
            continue
        dt = time.time() - ts
        inds = verdict.get("indicators") or []
        approve = (
            bool(verdict.get("same_entity"))
            and len(inds) >= args.min_indicators
            and float(verdict.get("confidence", 0)) >= args.min_confidence
        )

        canon, dup = (a, b) if verdict.get("canonical") == "A" else (b, a)
        status_tag = "MERGE" if approve else "SKIP "
        print(
            f"[{status_tag}] ({dt:.2f}s) {dup['slug']} -> {canon['slug']} "
            f"| conf={float(verdict.get('confidence', 0)):.2f} | inds={len(inds)} {inds[:3]} "
            f"| {verdict.get('reason', '')[:90]}"
        )

        record = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "model": args.model,
            "applied": bool(approve and args.apply),
            "approve": approve,
            "dup_id": dup["id"], "dup_slug": dup["slug"],
            "canon_id": canon["id"], "canon_slug": canon["slug"],
            "verdict": verdict,
        }
        if approve and args.apply:
            now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
            merge_profiles(conn, dup["id"], canon["id"], dup["slug"], now)
            merged_ids.add(dup["id"])
            merges_done += 1

        with audit_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(record) + "\n")

    print(f"Done in {time.time()-t0:.1f}s: evaluated={evaluated}, merged={merges_done}, apply={args.apply}, audit={args.audit}")


if __name__ == "__main__":
    main()
