import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfile, rowToProfile } from '@/lib/research/profiles/store';
import type { Profile } from '@/lib/research/profiles/types';

function nowIso(): string {
	return new Date().toISOString();
}

function resolveProfileId(idOrSlug: string, db: DatabaseSync): string | null {
	const profile = getProfile(idOrSlug, db);
	return profile?.id ?? null;
}

export function isProfileBookmarked(idOrSlug: string, dbOverride?: DatabaseSync): boolean {
	const db = dbOverride ?? getProfilesDb();
	const id = resolveProfileId(idOrSlug, db);
	if (!id) return false;
	const row = db.prepare(`SELECT 1 AS ok FROM profile_bookmarks WHERE profile_id = ? LIMIT 1`).get(id) as
		| { ok?: number }
		| undefined;
	return Boolean(row?.ok);
}

export function addProfileBookmark(
	idOrSlug: string,
	opts?: { note?: string },
	dbOverride?: DatabaseSync,
): { ok: true; profileId: string; createdAt: string } | { ok: false; error: string } {
	const db = dbOverride ?? getProfilesDb();
	const profile = getProfile(idOrSlug, db);
	if (!profile) return { ok: false, error: 'Profile not found' };
	const createdAt = nowIso();
	const note = String(opts?.note || '').trim();
	db.prepare(
		`INSERT INTO profile_bookmarks(profile_id, created_at, note)
     VALUES (?, ?, ?)
     ON CONFLICT(profile_id) DO UPDATE SET
       note = CASE WHEN excluded.note != '' THEN excluded.note ELSE profile_bookmarks.note END`,
	).run(profile.id, createdAt, note);
	return { ok: true, profileId: profile.id, createdAt };
}

export function removeProfileBookmark(
	idOrSlug: string,
	dbOverride?: DatabaseSync,
): { ok: true; removed: boolean } | { ok: false; error: string } {
	const db = dbOverride ?? getProfilesDb();
	const id = resolveProfileId(idOrSlug, db);
	if (!id) return { ok: false, error: 'Profile not found' };
	const info = db.prepare(`DELETE FROM profile_bookmarks WHERE profile_id = ?`).run(id) as {
		changes?: number;
	};
	return { ok: true, removed: Number(info.changes || 0) > 0 };
}

export function toggleProfileBookmark(
	idOrSlug: string,
	dbOverride?: DatabaseSync,
):
	| { ok: true; bookmarked: boolean; profileId: string }
	| { ok: false; error: string } {
	const db = dbOverride ?? getProfilesDb();
	if (isProfileBookmarked(idOrSlug, db)) {
		const rem = removeProfileBookmark(idOrSlug, db);
		if (!rem.ok) return rem;
		const id = resolveProfileId(idOrSlug, db);
		return { ok: true, bookmarked: false, profileId: id || '' };
	}
	const add = addProfileBookmark(idOrSlug, undefined, db);
	if (!add.ok) return add;
	return { ok: true, bookmarked: true, profileId: add.profileId };
}

export function listBookmarkedProfileIds(dbOverride?: DatabaseSync): string[] {
	const db = dbOverride ?? getProfilesDb();
	return (db.prepare(`SELECT profile_id FROM profile_bookmarks`).all() as Array<{ profile_id: string }>).map((r) => r.profile_id);
}

export function countProfileBookmarks(dbOverride?: DatabaseSync): number {
	const db = dbOverride ?? getProfilesDb();
	const row = db.prepare(`SELECT COUNT(*) AS c FROM profile_bookmarks`).get() as { c?: number } | undefined;
	return Number(row?.c || 0);
}

export function listProfileBookmarks(
	opts: { q?: string; limit?: number; offset?: number } = {},
	dbOverride?: DatabaseSync,
): { profiles: Profile[]; total: number } {
	const db = dbOverride ?? getProfilesDb();
	const limit = Math.max(1, Math.min(200, Number(opts.limit || 60)));
	const offset = Math.max(0, Number(opts.offset || 0));
	const q = String(opts.q || '').trim().toLowerCase();

	let total = 0;
	let rows: Array<Record<string, unknown>> = [];

	if (q) {
		const like = `%${q.replace(/[%_]/g, '')}%`;
		const totalRow = db
			.prepare(
				`SELECT COUNT(*) AS c
         FROM profile_bookmarks b
         JOIN profiles p ON p.id = b.profile_id
         WHERE lower(p.name) LIKE ? OR lower(p.slug) LIKE ? OR lower(p.normalized_name) LIKE ?`,
			)
			.get(like, like, like) as { c?: number } | undefined;
		total = Number(totalRow?.c || 0);
		rows = db
			.prepare(
				`SELECT p.*
         FROM profile_bookmarks b
         JOIN profiles p ON p.id = b.profile_id
         WHERE lower(p.name) LIKE ? OR lower(p.slug) LIKE ? OR lower(p.normalized_name) LIKE ?
         ORDER BY b.created_at DESC
         LIMIT ? OFFSET ?`,
			)
			.all(like, like, like, limit, offset) as Array<Record<string, unknown>>;
	} else {
		const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM profile_bookmarks`).get() as
			| { c?: number }
			| undefined;
		total = Number(totalRow?.c || 0);
		rows = db
			.prepare(
				`SELECT p.*
         FROM profile_bookmarks b
         JOIN profiles p ON p.id = b.profile_id
         ORDER BY b.created_at DESC
         LIMIT ? OFFSET ?`,
			)
			.all(limit, offset) as Array<Record<string, unknown>>;
	}

	return { profiles: rows.map((r) => rowToProfile(r)), total };
}
