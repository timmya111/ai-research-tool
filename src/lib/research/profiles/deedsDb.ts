/**
 * Phase 3 write lane: land_records / deed timeline rows off profiles.sqlite.
 * Soft profile_id (no FK to SoR). Dual-read until SoR purge completes.
 */
import type { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as DatabaseSyncCtor } from 'node:sqlite';
import { clearBankLineageCache, seedBankLineage } from '@/lib/research/profiles/bankLineage';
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

-- Structured instrument fidelity (stage-1 index + stage-2 OCR).
-- timeline_entries stay as thin profile pins; never collapse these rows away.
CREATE TABLE IF NOT EXISTS deed_instruments (
  instrument_uid TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  county TEXT NOT NULL,
  instrument_number TEXT,
  book_page TEXT,
  instrument_type TEXT,
  recorded_date TEXT,
  instrument_date TEXT,
  consideration_usd REAL,
  mortgage_amount_usd REAL,
  filing_fee_usd REAL,
  legal_raw TEXT,
  -- Verbatim clerk string stays in legal_raw; classify for display (Survey vs Legal).
  -- Values: tx_survey | tx_subdivision | ok_plss | ok_platted_lot
  legal_kind TEXT,
  -- Clerk/OKCR "Partial" flag: instrument covers less than the full lot/tract.
  -- Keep legal_raw as indexed (e.g. "… L8 Partial"); do not invent cutout feet from the index line.
  is_partial_legal INTEGER NOT NULL DEFAULT 0,
  section_num TEXT,
  township TEXT,
  range_dir TEXT,
  source_url TEXT,
  detail_fetched_at TEXT,
  ocr_status TEXT NOT NULL DEFAULT 'pending',
  page_count INTEGER,
  raw_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deed_inst_state_county_num
  ON deed_instruments(state, county, instrument_number);
CREATE INDEX IF NOT EXISTS idx_deed_inst_ocr
  ON deed_instruments(ocr_status);
CREATE INDEX IF NOT EXISTS idx_deed_inst_recorded
  ON deed_instruments(recorded_date DESC);
CREATE INDEX IF NOT EXISTS idx_deed_inst_partial
  ON deed_instruments(is_partial_legal);

CREATE TABLE IF NOT EXISTS deed_parties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_uid TEXT NOT NULL REFERENCES deed_instruments(instrument_uid) ON DELETE CASCADE,
  party_role TEXT NOT NULL,
  party_name_raw TEXT NOT NULL,
  party_name_norm TEXT NOT NULL,
  matched_profile_slug TEXT,
  match_confidence REAL
);
CREATE INDEX IF NOT EXISTS idx_deed_parties_uid
  ON deed_parties(instrument_uid);
CREATE INDEX IF NOT EXISTS idx_deed_parties_norm
  ON deed_parties(party_name_norm);
CREATE INDEX IF NOT EXISTS idx_deed_parties_slug
  ON deed_parties(matched_profile_slug);

-- Soft join from SoR profile → instrument (keeps profiles.sqlite free of deed rail bloat).
CREATE TABLE IF NOT EXISTS deed_profile_links (
  instrument_uid TEXT NOT NULL REFERENCES deed_instruments(instrument_uid) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  entity_slug TEXT,
  party_role TEXT,
  timeline_entry_id TEXT,
  PRIMARY KEY (instrument_uid, profile_id, party_role)
);
CREATE INDEX IF NOT EXISTS idx_deed_profile_links_profile
  ON deed_profile_links(profile_id);

-- Failed-bank / merger lineage for deed party routing (f/k/a, s/b/m, FDIC RCVR).
-- Never extend predecessor endDate when predecessor_active = 0.
CREATE TABLE IF NOT EXISTS bank_lineage (
  lineage_id TEXT PRIMARY KEY,
  predecessor_slug TEXT NOT NULL,
  predecessor_name TEXT NOT NULL,
  predecessor_fdic_cert TEXT,
  successor_slug TEXT NOT NULL,
  successor_name TEXT NOT NULL,
  successor_fdic_cert TEXT,
  intermediary_slug TEXT,
  transfer_type TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  predecessor_active INTEGER NOT NULL DEFAULT 0,
  match_patterns_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bank_lineage_pred
  ON bank_lineage(predecessor_slug);
CREATE INDEX IF NOT EXISTS idx_bank_lineage_succ
  ON bank_lineage(successor_slug);
CREATE INDEX IF NOT EXISTS idx_bank_lineage_type
  ON bank_lineage(transfer_type);
`);
	// Additive columns for DBs created before legal_kind / is_partial_legal existed.
	const instCols = db.prepare(`PRAGMA table_info(deed_instruments)`).all() as Array<{ name?: string }>;
	const instColNames = new Set(instCols.map((c) => String(c.name || '')));
	if (!instColNames.has('is_partial_legal')) {
		db.exec(`ALTER TABLE deed_instruments ADD COLUMN is_partial_legal INTEGER NOT NULL DEFAULT 0`);
	}
	if (!instColNames.has('legal_kind')) {
		db.exec(`ALTER TABLE deed_instruments ADD COLUMN legal_kind TEXT`);
	}
	if (!instColNames.has('verification_state')) {
		db.exec(`ALTER TABLE deed_instruments ADD COLUMN verification_state TEXT`);
	}
	if (!instColNames.has('content_hash')) {
		db.exec(`ALTER TABLE deed_instruments ADD COLUMN content_hash TEXT`);
	}
	if (!instColNames.has('locked')) {
		db.exec(`ALTER TABLE deed_instruments ADD COLUMN locked INTEGER NOT NULL DEFAULT 0`);
	}
	db.exec(`CREATE INDEX IF NOT EXISTS idx_deed_inst_partial ON deed_instruments(is_partial_legal)`);
	db.exec(`CREATE INDEX IF NOT EXISTS idx_deed_inst_legal_kind ON deed_instruments(legal_kind)`);
	db.exec(`CREATE INDEX IF NOT EXISTS idx_deed_inst_verification ON deed_instruments(verification_state)`);
	db.exec(`
CREATE TABLE IF NOT EXISTS deed_parcels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_uid TEXT NOT NULL REFERENCES deed_instruments(instrument_uid) ON DELETE CASCADE,
  canonical_key TEXT,
  system TEXT NOT NULL,
  display TEXT,
  subdivision TEXT,
  block TEXT,
  lot TEXT,
  lot_end TEXT,
  lot_range_json TEXT,
  is_contiguous_range INTEGER NOT NULL DEFAULT 0,
  is_partial INTEGER NOT NULL DEFAULT 0,
  section_num TEXT,
  township TEXT,
  range_dir TEXT,
  aliquot TEXT,
  acres REAL,
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_deed_parcels_uid ON deed_parcels(instrument_uid);
CREATE INDEX IF NOT EXISTS idx_deed_parcels_key ON deed_parcels(canonical_key);
CREATE INDEX IF NOT EXISTS idx_deed_parcels_subdiv ON deed_parcels(subdivision);

CREATE TABLE IF NOT EXISTS deed_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_uid TEXT NOT NULL REFERENCES deed_instruments(instrument_uid) ON DELETE CASCADE,
  source_kind TEXT NOT NULL,
  source_url TEXT,
  content_hash TEXT,
  fetched_at TEXT NOT NULL,
  raw_json TEXT,
  verification_state TEXT
);
CREATE INDEX IF NOT EXISTS idx_deed_sources_uid ON deed_sources(instrument_uid);
CREATE INDEX IF NOT EXISTS idx_deed_sources_hash ON deed_sources(content_hash);
`);
	const seeded = seedBankLineage(db);
	clearBankLineageCache();
	db.prepare(
		`INSERT INTO deeds_meta(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
	).run('bank_lineage_seeded', String(seeded));
}

/** Attach profiles_deeds.sqlite onto a SoR connection as schema `deeds` (idempotent). */
export function ensureDeedsAttachedToSor(sorDb: DatabaseSync): void {
	const path = getProfilesDeedsDbPath();
	const listed = sorDb.prepare(`PRAGMA database_list`).all() as Array<{ name?: string }>;
	if (listed.some((r) => String(r.name || "") === "deeds")) return;
	sorDb.exec(`ATTACH DATABASE '${path.replace(/'/g, "''")}' AS deeds`);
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
