/**
 * Profile SSE outbox — Phase 2 write lane.
 * Writes go to profiles_events.sqlite (not the graph SoR).
 * Emit only on promoted SoR mutations (create/update/edge/touch) — never staging ticks.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesEventsDb } from '@/lib/research/profiles/eventsDb';

export type ProfileEventType = 'CREATED' | 'UPDATED' | 'EDGE_ADDED' | 'TOUCHED';

export type ProfileEventRow = {
	eventId: number;
	entitySlug: string;
	profileId: string | null;
	eventType: ProfileEventType;
	versionHash: string | null;
	createdAt: string;
};

const INSERT_SQL = `INSERT INTO profile_events(entity_slug, profile_id, event_type, version_hash, created_at)
  VALUES (?, ?, ?, ?, ?)`;

/**
 * Best-effort outbox row for SSE invalidation. Never throws into callers.
 * Always writes to profiles_events.sqlite. `dbOverride` is accepted for call-site
 * compatibility (store still passes the SoR handle) but is ignored — the outbox
 * must not share the graph WAL.
 */
export function emitProfileEvent(
	opts: {
		entitySlug: string;
		profileId?: string | null;
		eventType: ProfileEventType;
		versionHash?: string | null;
		createdAt?: string;
	},
	_dbOverride?: DatabaseSync,
): void {
	const slug = String(opts.entitySlug || '').trim();
	if (!slug) return;
	try {
		const db = getProfilesEventsDb();
		const createdAt = opts.createdAt || new Date().toISOString();
		db.prepare(INSERT_SQL).run(
			slug,
			opts.profileId ? String(opts.profileId) : null,
			opts.eventType,
			opts.versionHash ? String(opts.versionHash).slice(0, 64) : null,
			createdAt,
		);
	} catch {
		/* non-fatal — UI falls back to quiet poll */
	}
}

export function versionHashFromProfile(p: {
	updatedAt?: string | null;
	summary?: string | null;
	slug?: string | null;
}): string {
	const updated = String(p.updatedAt || '');
	const sumLen = String(p.summary || '').length;
	const slug = String(p.slug || '');
	return `${updated}|${sumLen}|${slug}`.slice(0, 64);
}

export function listProfileEventsAfter(afterEventId: number, limit = 100): ProfileEventRow[] {
	const db = getProfilesEventsDb();
	const lim = Math.max(1, Math.min(500, Math.floor(limit)));
	const after = Math.max(0, Math.floor(Number(afterEventId) || 0));
	const rows = db
		.prepare(
			`SELECT event_id, entity_slug, profile_id, event_type, version_hash, created_at
       FROM profile_events
       WHERE event_id > ?
       ORDER BY event_id ASC
       LIMIT ?`,
		)
		.all(after, lim) as Array<Record<string, unknown>>;
	return rows.map((r) => ({
		eventId: Number(r.event_id),
		entitySlug: String(r.entity_slug || ''),
		profileId: r.profile_id != null ? String(r.profile_id) : null,
		eventType: String(r.event_type || 'UPDATED') as ProfileEventType,
		versionHash: r.version_hash != null ? String(r.version_hash) : null,
		createdAt: String(r.created_at || ''),
	}));
}

export function getLatestProfileEventId(): number {
	const db = getProfilesEventsDb();
	const row = db.prepare(`SELECT MAX(event_id) AS m FROM profile_events`).get() as
		| { m?: number | null }
		| undefined;
	return Number(row?.m || 0) || 0;
}

/** Keep the outbox bounded (fill-all can emit many rows). */
export function pruneProfileEvents(keepLast = 50_000): number {
	const db = getProfilesEventsDb();
	const keep = Math.max(1_000, Math.floor(keepLast));
	const maxRow = db.prepare(`SELECT MAX(event_id) AS m FROM profile_events`).get() as
		| { m?: number | null }
		| undefined;
	const maxId = Number(maxRow?.m || 0) || 0;
	if (maxId <= keep) return 0;
	const cutoff = maxId - keep;
	const result = db.prepare(`DELETE FROM profile_events WHERE event_id < ?`).run(cutoff);
	return Number(result.changes || 0);
}
