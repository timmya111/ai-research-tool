import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfile } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Profiles marked for left-rail purple (milestone / hydrate unread).
 * GET → { keys: string[] } (id + slug)
 * POST { clear: true, keys: string[] } → clear leftRailUnreadAt on those profiles
 */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 200)));

	try {
		const db = getProfilesDb();
		db.exec('PRAGMA busy_timeout=30000');
		const rows = db
			.prepare(
				`
			SELECT id, slug
			FROM profiles
			WHERE status IN ('active','pinned')
			  AND json_type(metadata_json, '$.leftRailUnreadAt') IS NOT NULL
			  AND json_type(metadata_json, '$.leftRailUnreadAt') != 'null'
			  AND length(trim(coalesce(json_extract(metadata_json, '$.leftRailUnreadAt'), ''))) > 0
			ORDER BY json_extract(metadata_json, '$.leftRailUnreadAt') DESC
			LIMIT ?
			`,
			)
			.all(limit) as Array<{ id: string; slug: string }>;

		const keys = [...new Set(rows.flatMap((r) => [r.id, r.slug].filter(Boolean)))];
		return NextResponse.json(
			{ ok: true, keys, count: rows.length },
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
     SET metadata_json = json_remove(coalesce(metadata_json, '{}'), '$.leftRailUnreadAt'),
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

	return NextResponse.json(
		{ ok: true, cleared },
		{ headers: { 'Cache-Control': 'no-store' } },
	);
}
