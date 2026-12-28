import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfile } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type UnreadRow = { id: string; slug: string };
type UnreadCache = { at: number; keys: string[]; rows: UnreadRow[]; count: number };
let unreadCache: UnreadCache | null = null;
const UNREAD_CACHE_MS = 5_000;

/**
 * Profiles marked for left-rail purple (milestone / hydrate unread).
 * GET → { keys: string[], rows: { id, slug }[] }
 * Optional `?source=crd-gap-scan` filters to cron-discovered CRD pins only (safe to import).
 * POST { clear: true, keys: string[] } → clear leftRailUnreadAt on those profiles
 *
 * Uses idx_profiles_left_rail_unread. Do not add `status IN (...)` to the SELECT —
 * that makes SQLite prefer idx_profiles_status and full-scan json_extract (~4s on 1M+ rows).
 * Clients should prefer `rows` so id/slug pairs are not double-counted as "fresh" on reload.
 * Unfiltered GET is still not bulk-imported on Profiles reload (can be hundreds).
 */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 200)));
	const source = String(url.searchParams.get('source') || '').trim();
	const now = Date.now();
	// Only cache the unfiltered list — source-filtered polls stay fresh for cron pins.
	if (!source && unreadCache && now - unreadCache.at < UNREAD_CACHE_MS) {
		return NextResponse.json(
			{
				ok: true,
				keys: unreadCache.keys,
				rows: unreadCache.rows,
				count: unreadCache.count,
				cached: true,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	}

	try {
		const db = getProfilesDb();
		db.exec('PRAGMA busy_timeout=30000');
		const rows = (
			source
				? (db
						.prepare(
							`
			SELECT id, slug
			FROM profiles
			WHERE json_extract(metadata_json, '$.leftRailUnreadAt') IS NOT NULL
			  AND length(trim(coalesce(json_extract(metadata_json, '$.leftRailUnreadAt'), ''))) > 0
			  AND json_extract(metadata_json, '$.leftRailUnreadSource') = ?
			ORDER BY json_extract(metadata_json, '$.leftRailUnreadAt') DESC
			LIMIT ?
			`,
						)
						.all(source, limit) as UnreadRow[])
				: (db
						.prepare(
							`
			SELECT id, slug
			FROM profiles
			WHERE json_extract(metadata_json, '$.leftRailUnreadAt') IS NOT NULL
			  AND length(trim(coalesce(json_extract(metadata_json, '$.leftRailUnreadAt'), ''))) > 0
			ORDER BY json_extract(metadata_json, '$.leftRailUnreadAt') DESC
			LIMIT ?
			`,
						)
						.all(limit) as UnreadRow[])
		);

		const keys = [...new Set(rows.flatMap((r) => [r.id, r.slug].filter(Boolean)))];
		if (!source) unreadCache = { at: now, keys, rows, count: rows.length };
		return NextResponse.json(
			{ ok: true, keys, rows, count: rows.length, source: source || null },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
	}

	if (body.clear !== true) {
		return NextResponse.json({ ok: false, error: 'provide clear:true' }, { status: 400 });
	}

	const rawKeys = Array.isArray(body.keys) ? body.keys : [];
	const keys = [
		...new Set(rawKeys.map((k) => String(k || '').trim()).filter(Boolean)),
	].slice(0, 40);

	const db = getProfilesDb();
	db.exec('PRAGMA busy_timeout=30000');
	const clearStmt = db.prepare(
		`UPDATE profiles
     SET metadata_json = json_remove(
           json_remove(coalesce(metadata_json, '{}'), '$.leftRailUnreadAt'),
           '$.leftRailUnreadSource'
         ),
         updated_at = ?
     WHERE id = ?`,
	);
	const now = new Date().toISOString();
	let cleared = 0;
	for (const key of keys) {
		const p = getProfile(key);
		if (!p) continue;
		const meta = (p.metadata || {}) as Record<string, unknown>;
		if (meta.leftRailUnreadAt == null) continue;
		clearStmt.run(now, p.id);
		cleared += 1;
	}

	unreadCache = null;

	return NextResponse.json(
		{ ok: true, cleared },
		{ headers: { 'Cache-Control': 'no-store' } },
	);
}
