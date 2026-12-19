/**
 * Phase 2 write lane: SSE profile_events outbox off profiles.sqlite.
 * Soft refs by entity_slug / profile_id — no FK to the graph SoR.
 */
import type { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as DatabaseSyncCtor } from 'node:sqlite';
import { getProfilesDbPath, getProfilesEventsDbPath } from '@/lib/research/profiles/paths';

const g = globalThis as typeof globalThis & {
	__researchProfilesEventsDb?: DatabaseSync;
	__researchProfilesEventsDbPath?: string;
	__researchProfilesEventsMigrated?: boolean;
	__researchProfilesEventsSeeded?: boolean;
};

function applyEventsPragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	const busyMs = Math.max(1_000, Number(process.env.PROFILES_EVENTS_BUSY_TIMEOUT_MS || 10_000) || 10_000);
	db.exec(`PRAGMA busy_timeout = ${busyMs};`);
	db.exec('PRAGMA synchronous = NORMAL;');
	db.exec('PRAGMA cache_size = -32768;'); // 32 MiB
	db.exec('PRAGMA mmap_size = 134217728;'); // 128 MiB
	db.exec('PRAGMA temp_store = MEMORY;');
}

export function migrateProfilesEventsDb(db: DatabaseSync): void {
	db.exec(`
CREATE TABLE IF NOT EXISTS profile_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_slug TEXT NOT NULL,
  profile_id TEXT,
  event_type TEXT NOT NULL,
  version_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_profile_events_id ON profile_events(event_id);
CREATE INDEX IF NOT EXISTS idx_profile_events_slug_id ON profile_events(entity_slug, event_id);

CREATE TABLE IF NOT EXISTS events_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);
}

/**
 * One-time seed: copy recent SoR outbox rows so open SSE ?after= cursors stay valid.
 * Idempotent via events_meta.seeded_from_sor.
 */
export function seedEventsFromSorIfEmpty(eventsDb: DatabaseSync): void {
	if (g.__researchProfilesEventsSeeded) return;
	try {
		const seeded = eventsDb.prepare(`SELECT value FROM events_meta WHERE key = 'seeded_from_sor'`).get() as
			| { value?: string }
			| undefined;
		if (seeded?.value === '1') {
			g.__researchProfilesEventsSeeded = true;
			return;
		}
		const countRow = eventsDb.prepare(`SELECT COUNT(*) AS n FROM profile_events`).get() as { n?: number };
		if (Number(countRow?.n || 0) > 0) {
			eventsDb
				.prepare(
					`INSERT INTO events_meta(key, value) VALUES ('seeded_from_sor', '1')
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
				)
				.run();
			g.__researchProfilesEventsSeeded = true;
			return;
		}

		const sorPath = getProfilesDbPath();
		const keep = Math.max(1_000, Math.min(50_000, Number(process.env.PROFILES_EVENTS_SEED_KEEP || 50_000) || 50_000));
		// ATTACH SoR read-only for the copy; release immediately after.
		eventsDb.exec(`ATTACH DATABASE '${sorPath.replace(/'/g, "''")}' AS sor`);
		try {
			const has = eventsDb
				.prepare(
					`SELECT 1 AS ok FROM sor.sqlite_master WHERE type = 'table' AND name = 'profile_events' LIMIT 1`,
				)
				.get() as { ok?: number } | undefined;
			if (has?.ok) {
				const maxRow = eventsDb.prepare(`SELECT MAX(event_id) AS m FROM sor.profile_events`).get() as
					| { m?: number | null }
					| undefined;
				const maxId = Number(maxRow?.m || 0) || 0;
				if (maxId > 0) {
					const cutoff = Math.max(0, maxId - keep);
					eventsDb
						.prepare(
							`INSERT INTO profile_events(event_id, entity_slug, profile_id, event_type, version_hash, created_at)
               SELECT event_id, entity_slug, profile_id, event_type, version_hash, created_at
               FROM sor.profile_events
               WHERE event_id > ?`,
						)
						.run(cutoff);
					// Keep AUTOINCREMENT ahead of copied ids (sqlite_sequence is internal).
					const copiedMax = Number(
						(eventsDb.prepare(`SELECT MAX(event_id) AS m FROM profile_events`).get() as { m?: number | null })
							?.m || 0,
					);
					if (copiedMax > 0) {
						try {
							const seqRow = eventsDb
								.prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'profile_events'`)
								.get() as { seq?: number } | undefined;
							if (seqRow == null) {
								eventsDb
									.prepare(`INSERT INTO sqlite_sequence(name, seq) VALUES ('profile_events', ?)`)
									.run(copiedMax);
							} else if (Number(seqRow.seq || 0) < copiedMax) {
								eventsDb
									.prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = 'profile_events'`)
									.run(copiedMax);
							}
						} catch {
							/* sequence sync best-effort */
						}
					}
				}
			}
		} finally {
			try {
				eventsDb.exec('DETACH DATABASE sor');
			} catch {
				/* ignore */
			}
		}
		eventsDb
			.prepare(
				`INSERT INTO events_meta(key, value) VALUES ('seeded_from_sor', '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
			)
			.run();
		g.__researchProfilesEventsSeeded = true;
	} catch {
		/* seed is best-effort — empty outbox still works (cold cursor) */
		g.__researchProfilesEventsSeeded = true;
	}
}

export function getProfilesEventsDb(): DatabaseSync {
	const dbPath = getProfilesEventsDbPath();
	if (g.__researchProfilesEventsDb && g.__researchProfilesEventsDbPath === dbPath) {
		if (!g.__researchProfilesEventsMigrated) {
			applyEventsPragmas(g.__researchProfilesEventsDb);
			migrateProfilesEventsDb(g.__researchProfilesEventsDb);
			g.__researchProfilesEventsMigrated = true;
			seedEventsFromSorIfEmpty(g.__researchProfilesEventsDb);
		}
		return g.__researchProfilesEventsDb;
	}
	if (g.__researchProfilesEventsDb) {
		try {
			g.__researchProfilesEventsDb.close();
		} catch {
			/* ignore */
		}
	}
	const db = new DatabaseSyncCtor(dbPath);
	applyEventsPragmas(db);
	migrateProfilesEventsDb(db);
	g.__researchProfilesEventsDb = db;
	g.__researchProfilesEventsDbPath = dbPath;
	g.__researchProfilesEventsMigrated = true;
	seedEventsFromSorIfEmpty(db);
	return db;
}

export function getEventsStats(): {
	path: string;
	totalEvents: number;
	latestEventId: number;
	seededFromSor: boolean;
} {
	const db = getProfilesEventsDb();
	const path = getProfilesEventsDbPath();
	const totalEvents = Number(
		(db.prepare(`SELECT COUNT(*) AS n FROM profile_events`).get() as { n?: number })?.n || 0,
	);
	const latestEventId = Number(
		(db.prepare(`SELECT MAX(event_id) AS m FROM profile_events`).get() as { m?: number | null })?.m || 0,
	);
	const seeded = db.prepare(`SELECT value FROM events_meta WHERE key = 'seeded_from_sor'`).get() as
		| { value?: string }
		| undefined;
	return {
		path,
		totalEvents,
		latestEventId,
		seededFromSor: seeded?.value === '1',
	};
}
