/**
 * Phase 3 write lane: land_records / deed timeline rows off profiles.sqlite.
 * Soft profile_id (no FK to SoR). Dual-read until SoR purge completes.
 */
import type { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as DatabaseSyncCtor } from 'node:sqlite';
import { getProfilesDeedsDbPath } from '@/lib/research/profiles/paths';

const g = globalThis as typeof globalThis & {
	__researchProfilesDeedsDb?: DatabaseSync;
	__researchProfilesDeedsDbPath?: string;
	__researchProfilesDeedsMigrated?: boolean;
};

/** Corpora that belong on the deeds lane (with angle=land_records). */
export const DEED_TIMELINE_CORPORA = [
	'publicsearch-deeds-jsonl',
	'tyler-deeds-jsonl',
	'knowledge-sqlite',
	'okcr-deeds-match',
] as const;

export function isDeedTimelineWrite(opts: {
	angle?: string | null;
	sourceCorpus?: string | null;
}): boolean {
	const angle = String(opts.angle || '').toLowerCase();
	if (angle === 'land_records') return true;
	const corpus = String(opts.sourceCorpus || '').toLowerCase();
	if (!corpus) return false;
	if (corpus.includes('deed') || corpus.includes('okcr')) return true;
	return (DEED_TIMELINE_CORPORA as readonly string[]).includes(corpus);
}

function applyDeedsPragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	const busyMs = Math.max(5_000, Number(process.env.PROFILES_DEEDS_BUSY_TIMEOUT_MS || 60_000) || 60_000);
	db.exec(`PRAGMA busy_timeout = ${busyMs};`);
	db.exec('PRAGMA synchronous = NORMAL;');
	db.exec('PRAGMA cache_size = -131072;'); // 128 MiB
	db.exec('PRAGMA mmap_size = 536870912;'); // 512 MiB
	db.exec('PRAGMA temp_store = MEMORY;');
	db.exec('PRAGMA wal_autocheckpoint = 2000;');
}

export function migrateProfilesDeedsDb(db: DatabaseSync): void {
	db.exec(`
CREATE TABLE IF NOT EXISTS timeline_entries (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  profile_id TEXT NOT NULL,
  event_date TEXT,
  date_precision TEXT NOT NULL DEFAULT 'day',
  end_date TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  angle TEXT NOT NULL DEFAULT 'land_records',
  entry_kind TEXT NOT NULL DEFAULT 'event',
  geo_key TEXT,
  geo_label TEXT,
  confidence REAL NOT NULL DEFAULT 1.0,
  source_corpus TEXT NOT NULL,
  source_record_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deeds_te_profile_date
  ON timeline_entries(profile_id, event_date DESC);
CREATE INDEX IF NOT EXISTS idx_deeds_te_profile_angle
  ON timeline_entries(profile_id, angle);
CREATE INDEX IF NOT EXISTS idx_deeds_te_corpus
  ON timeline_entries(source_corpus);
CREATE INDEX IF NOT EXISTS idx_deeds_te_created
  ON timeline_entries(created_at DESC);

CREATE TABLE IF NOT EXISTS deeds_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);
}

export function getProfilesDeedsDb(): DatabaseSync {
	const dbPath = getProfilesDeedsDbPath();
	if (g.__researchProfilesDeedsDb && g.__researchProfilesDeedsDbPath === dbPath) {
		if (!g.__researchProfilesDeedsMigrated) {
			applyDeedsPragmas(g.__researchProfilesDeedsDb);
			migrateProfilesDeedsDb(g.__researchProfilesDeedsDb);
			g.__researchProfilesDeedsMigrated = true;
		}
		return g.__researchProfilesDeedsDb;
	}
	if (g.__researchProfilesDeedsDb) {
		try {
			g.__researchProfilesDeedsDb.close();
		} catch {
			/* ignore */
		}
	}
	const db = new DatabaseSyncCtor(dbPath);
	applyDeedsPragmas(db);
	migrateProfilesDeedsDb(db);
	g.__researchProfilesDeedsDb = db;
	g.__researchProfilesDeedsDbPath = dbPath;
	g.__researchProfilesDeedsMigrated = true;
	return db;
}

export function getDeedsStats(): {
	path: string;
	totalEntries: number;
	byCorpus: Array<{ corpus: string; n: number }>;
	backfillStatus: string | null;
	purgeStatus: string | null;
} {
	const db = getProfilesDeedsDb();
	const path = getProfilesDeedsDbPath();
	const totalEntries = Number(
		(db.prepare(`SELECT COUNT(*) AS n FROM timeline_entries`).get() as { n?: number })?.n || 0,
	);
	const byCorpus = db
		.prepare(
			`SELECT source_corpus AS corpus, COUNT(*) AS n
       FROM timeline_entries GROUP BY 1 ORDER BY 2 DESC LIMIT 20`,
		)
		.all() as Array<{ corpus: string; n: number }>;
	const meta = (key: string) => {
		const row = db.prepare(`SELECT value FROM deeds_meta WHERE key = ?`).get(key) as
			| { value?: string }
			| undefined;
		return row?.value ?? null;
	};
	return {
		path,
		totalEntries,
		byCorpus,
		backfillStatus: meta('backfill_status'),
		purgeStatus: meta('purge_status'),
	};
}

export function setDeedsMeta(key: string, value: string): void {
	const db = getProfilesDeedsDb();
	db.prepare(
		`INSERT INTO deeds_meta(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
	).run(key, value);
}

/** Count land_records for a profile on the deeds lane. */
export function countDeedTimelineForProfile(profileId: string): number {
	const db = getProfilesDeedsDb();
	const row = db
		.prepare(`SELECT COUNT(*) AS n FROM timeline_entries WHERE profile_id = ? AND angle = 'land_records'`)
		.get(profileId) as { n?: number };
	return Number(row?.n || 0);
}

export function listDeedTimelineRowsForProfile(
	profileId: string,
	opts: { limit?: number; orderDesc?: boolean } = {},
): Array<Record<string, unknown>> {
	const db = getProfilesDeedsDb();
	const lim = Math.max(1, Math.min(100_000, opts.limit ?? 500));
	const order = opts.orderDesc === false ? 'ASC' : 'DESC';
	return db
		.prepare(
			`SELECT * FROM timeline_entries
       WHERE profile_id = ? AND angle = 'land_records'
       ORDER BY event_date IS NULL ASC, event_date ${order}, created_at ${order}
       LIMIT ?`,
		)
		.all(profileId, lim) as Array<Record<string, unknown>>;
}
