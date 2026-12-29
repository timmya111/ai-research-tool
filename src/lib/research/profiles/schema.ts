import type { DatabaseSync } from 'node:sqlite';
import { PROFILES_SCHEMA_VERSION } from '@/lib/research/profiles/types';

export const PROFILES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  profile_type TEXT NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  summary TEXT NOT NULL DEFAULT '',
  start_date TEXT,
  end_date TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_aliases (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  normalized_alias TEXT NOT NULL,
  alias_kind TEXT NOT NULL DEFAULT 'name',
  confidence REAL NOT NULL DEFAULT 1.0,
  source_corpus TEXT,
  UNIQUE (profile_id, normalized_alias, alias_kind)
);

CREATE TABLE IF NOT EXISTS profile_identifiers (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  scheme TEXT NOT NULL,
  value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  source_corpus TEXT,
  UNIQUE (scheme, normalized_value, profile_id)
);

CREATE TABLE IF NOT EXISTS profile_locations (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  raw TEXT NOT NULL,
  city TEXT,
  county TEXT,
  state TEXT,
  country TEXT,
  geo_key TEXT NOT NULL,
  lat REAL,
  lon REAL,
  role TEXT NOT NULL DEFAULT 'associated',
  source_corpus TEXT,
  confirmed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (profile_id, geo_key, role)
);

CREATE TABLE IF NOT EXISTS source_records (
  id TEXT PRIMARY KEY,
  corpus TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  source_url TEXT,
  title TEXT NOT NULL,
  published_date TEXT,
  excerpt TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (corpus, source_ref)
);

CREATE TABLE IF NOT EXISTS timeline_entries (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  event_date TEXT,
  date_precision TEXT NOT NULL DEFAULT 'day',
  end_date TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  angle TEXT NOT NULL DEFAULT 'general',
  entry_kind TEXT NOT NULL DEFAULT 'event',
  geo_key TEXT,
  geo_label TEXT,
  confidence REAL NOT NULL DEFAULT 1.0,
  source_corpus TEXT NOT NULL,
  source_record_id TEXT REFERENCES source_records(id) ON DELETE SET NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_links (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  from_profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  to_profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  role_label TEXT,
  start_date TEXT,
  end_date TEXT,
  status TEXT NOT NULL DEFAULT 'observed',
  confidence REAL NOT NULL DEFAULT 0.8,
  angle TEXT NOT NULL DEFAULT 'general',
  source_corpus TEXT NOT NULL,
  source_record_id TEXT REFERENCES source_records(id) ON DELETE SET NULL,
  evidence_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Tenure semantics (schema v8): explicit status/precision — do not infer from blank end_date alone
  tenure_status TEXT,
  start_precision TEXT NOT NULL DEFAULT 'unknown',
  end_precision TEXT NOT NULL DEFAULT 'unknown',
  as_of_date TEXT,
  tenure_verification TEXT NOT NULL DEFAULT 'observed',
  role_class TEXT
);

CREATE TABLE IF NOT EXISTS alignment_candidates (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  alignment_kind TEXT NOT NULL,
  left_profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  right_profile_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  score REAL NOT NULL DEFAULT 0.5,
  caution_tier TEXT NOT NULL DEFAULT 'observation',
  status TEXT NOT NULL DEFAULT 'proposed',
  rationale TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS timeline_milestone_candidates (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  historic_event_profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  event_date TEXT,
  date_precision TEXT NOT NULL DEFAULT 'day',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  score REAL NOT NULL DEFAULT 0.5,
  status TEXT NOT NULL DEFAULT 'proposed',
  rationale TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  source_corpus TEXT NOT NULL,
  source_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_field_audit (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  field_path TEXT NOT NULL,
  old_value_json TEXT,
  new_value_json TEXT,
  source_corpus TEXT,
  source_record_id TEXT,
  run_id TEXT,
  changed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_bookmarks (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_profiles_type ON profiles(profile_type);
CREATE INDEX IF NOT EXISTS idx_profiles_norm_name ON profiles(normalized_name);
CREATE INDEX IF NOT EXISTS idx_profiles_lower_name ON profiles(lower(name));
CREATE INDEX IF NOT EXISTS idx_profiles_status ON profiles(status);
CREATE INDEX IF NOT EXISTS idx_profiles_updated_name ON profiles(updated_at DESC, name ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_type_updated_name ON profiles(profile_type, updated_at DESC, name ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_status_updated_name ON profiles(status, updated_at DESC, name ASC);
/* Left-rail purple unread — partial expr index; query must NOT add status IN (…) or SQLite prefers idx_profiles_status (~4s scan). */
CREATE INDEX IF NOT EXISTS idx_profiles_left_rail_unread
  ON profiles (json_extract(metadata_json, '$.leftRailUnreadAt') DESC)
  WHERE json_extract(metadata_json, '$.leftRailUnreadAt') IS NOT NULL
    AND length(trim(coalesce(json_extract(metadata_json, '$.leftRailUnreadAt'), ''))) > 0;
CREATE INDEX IF NOT EXISTS idx_aliases_norm ON profile_aliases(normalized_alias);
CREATE INDEX IF NOT EXISTS idx_aliases_profile ON profile_aliases(profile_id);
CREATE INDEX IF NOT EXISTS idx_ident_scheme_val ON profile_identifiers(scheme, normalized_value);
CREATE INDEX IF NOT EXISTS idx_ident_norm_val ON profile_identifiers(normalized_value);
CREATE INDEX IF NOT EXISTS idx_ident_profile ON profile_identifiers(profile_id);
CREATE INDEX IF NOT EXISTS idx_loc_geo ON profile_locations(geo_key);
CREATE INDEX IF NOT EXISTS idx_loc_profile ON profile_locations(profile_id);
CREATE INDEX IF NOT EXISTS idx_loc_country ON profile_locations(lower(country));
CREATE INDEX IF NOT EXISTS idx_loc_city_state ON profile_locations(lower(city), upper(state));
CREATE INDEX IF NOT EXISTS idx_loc_lat_lon ON profile_locations(lat, lon) WHERE lat IS NOT NULL AND lon IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sources_corpus ON source_records(corpus);
CREATE INDEX IF NOT EXISTS idx_timeline_profile_date ON timeline_entries(profile_id, event_date);
CREATE INDEX IF NOT EXISTS idx_timeline_date ON timeline_entries(event_date);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created ON profile_bookmarks(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_timeline_geo ON timeline_entries(geo_key);
CREATE INDEX IF NOT EXISTS idx_timeline_corpus ON timeline_entries(source_corpus);
CREATE INDEX IF NOT EXISTS idx_timeline_angle ON timeline_entries(angle);
CREATE INDEX IF NOT EXISTS idx_links_from ON profile_links(from_profile_id);
CREATE INDEX IF NOT EXISTS idx_links_to ON profile_links(to_profile_id);
CREATE INDEX IF NOT EXISTS idx_links_rel ON profile_links(relation_type);
CREATE INDEX IF NOT EXISTS idx_align_left ON alignment_candidates(left_profile_id);
CREATE INDEX IF NOT EXISTS idx_align_right ON alignment_candidates(right_profile_id);
CREATE INDEX IF NOT EXISTS idx_align_status_score ON alignment_candidates(status, score DESC);
CREATE INDEX IF NOT EXISTS idx_align_kind ON alignment_candidates(alignment_kind);
CREATE INDEX IF NOT EXISTS idx_tml_cand_profile ON timeline_milestone_candidates(profile_id);
CREATE INDEX IF NOT EXISTS idx_tml_cand_status_score ON timeline_milestone_candidates(status, score DESC);
CREATE INDEX IF NOT EXISTS idx_tml_cand_event ON timeline_milestone_candidates(historic_event_profile_id);
CREATE INDEX IF NOT EXISTS idx_field_audit_profile_time ON profile_field_audit(profile_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_field_audit_run ON profile_field_audit(run_id);
CREATE INDEX IF NOT EXISTS idx_field_audit_path ON profile_field_audit(field_path);
`;

const PROFILES_FTS_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS profiles_fts USING fts5(
  name,
  summary,
  slug,
  content='profiles',
  content_rowid='rowid'
);

CREATE VIRTUAL TABLE IF NOT EXISTS profile_aliases_fts USING fts5(
  alias,
  content='profile_aliases',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS profile_aliases_ai AFTER INSERT ON profile_aliases BEGIN
  INSERT INTO profile_aliases_fts(rowid, alias) VALUES (new.rowid, new.alias);
END;

CREATE TRIGGER IF NOT EXISTS profile_aliases_ad AFTER DELETE ON profile_aliases BEGIN
  INSERT INTO profile_aliases_fts(profile_aliases_fts, rowid, alias) VALUES ('delete', old.rowid, old.alias);
END;

CREATE TRIGGER IF NOT EXISTS profile_aliases_au AFTER UPDATE OF alias ON profile_aliases BEGIN
  INSERT INTO profile_aliases_fts(profile_aliases_fts, rowid, alias) VALUES ('delete', old.rowid, old.alias);
  INSERT INTO profile_aliases_fts(rowid, alias) VALUES (new.rowid, new.alias);
END;

CREATE TRIGGER IF NOT EXISTS profiles_ai AFTER INSERT ON profiles BEGIN
  INSERT INTO profiles_fts(rowid, name, summary, slug) VALUES (new.rowid, new.name, new.summary, new.slug);
END;

CREATE TRIGGER IF NOT EXISTS profiles_ad AFTER DELETE ON profiles BEGIN
  INSERT INTO profiles_fts(profiles_fts, rowid, name, summary, slug) VALUES ('delete', old.rowid, old.name, old.summary, old.slug);
END;

CREATE TRIGGER IF NOT EXISTS profiles_au AFTER UPDATE OF name, summary, slug ON profiles BEGIN
  INSERT INTO profiles_fts(profiles_fts, rowid, name, summary, slug) VALUES ('delete', old.rowid, old.name, old.summary, old.slug);
  INSERT INTO profiles_fts(rowid, name, summary, slug) VALUES (new.rowid, new.name, new.summary, new.slug);
END;

CREATE VIRTUAL TABLE IF NOT EXISTS timeline_entries_fts USING fts5(
  title,
  summary,
  angle,
  geo_label,
  content='timeline_entries',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS timeline_entries_ai AFTER INSERT ON timeline_entries BEGIN
  INSERT INTO timeline_entries_fts(rowid, title, summary, angle, geo_label)
  VALUES (new.rowid, new.title, new.summary, new.angle, COALESCE(new.geo_label, ''));
END;

CREATE TRIGGER IF NOT EXISTS timeline_entries_ad AFTER DELETE ON timeline_entries BEGIN
  INSERT INTO timeline_entries_fts(timeline_entries_fts, rowid, title, summary, angle, geo_label)
  VALUES ('delete', old.rowid, old.title, old.summary, old.angle, COALESCE(old.geo_label, ''));
END;

CREATE TRIGGER IF NOT EXISTS timeline_entries_au AFTER UPDATE OF title, summary, angle, geo_label ON timeline_entries BEGIN
  INSERT INTO timeline_entries_fts(timeline_entries_fts, rowid, title, summary, angle, geo_label)
  VALUES ('delete', old.rowid, old.title, old.summary, old.angle, COALESCE(old.geo_label, ''));
  INSERT INTO timeline_entries_fts(rowid, title, summary, angle, geo_label)
  VALUES (new.rowid, new.title, new.summary, new.angle, COALESCE(new.geo_label, ''));
END;
`;

/** Always-ensure entity_valuations (schema v9). Safe on every open. */
export function ensureEntityValuationsTable(db: DatabaseSync): void {
	db.exec(`
CREATE TABLE IF NOT EXISTS entity_valuations (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  entity_slug TEXT NOT NULL,
  metric_type TEXT NOT NULL,
  amount_usd REAL,
  amount_display TEXT NOT NULL,
  as_of_date TEXT NOT NULL,
  confidence_tier TEXT NOT NULL,
  source_record_id TEXT,
  key_assets_json TEXT NOT NULL DEFAULT '[]',
  source_corpus TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ev_profile_metric
  ON entity_valuations(profile_id, metric_type);
CREATE INDEX IF NOT EXISTS idx_ev_slug_date
  ON entity_valuations(entity_slug, as_of_date DESC);
`);
}

/** Always-ensure temporal bounds on profile_aliases (schema v9 hygiene). Safe on every open. */
export function ensureProfileAliasTemporalColumns(db: DatabaseSync): void {
	const cols = db.prepare(`PRAGMA table_info(profile_aliases)`).all() as Array<{ name?: string }>;
	const names = new Set(cols.map((c) => String(c.name || '')));
	const add = (name: string, ddl: string) => {
		if (names.has(name)) return;
		db.exec(`ALTER TABLE profile_aliases ADD COLUMN ${ddl}`);
		names.add(name);
	};
	add('valid_from', 'valid_from TEXT');
	add('valid_to', 'valid_to TEXT');
	add('name_kind', 'name_kind TEXT');
	db.exec(`
CREATE INDEX IF NOT EXISTS idx_aliases_temporal
  ON profile_aliases(profile_id, valid_from, valid_to);
`);
}

/** Always-ensure tenure columns on profile_links (schema v8). Safe on every open. */
export function ensureProfileLinkTenureColumns(db: DatabaseSync): void {
	const cols = db.prepare(`PRAGMA table_info(profile_links)`).all() as Array<{ name?: string }>;
	const names = new Set(cols.map((c) => String(c.name || '')));
	const add = (name: string, ddl: string) => {
		if (names.has(name)) return;
		db.exec(`ALTER TABLE profile_links ADD COLUMN ${ddl}`);
		names.add(name);
	};
	add('tenure_status', 'tenure_status TEXT');
	add('start_precision', "start_precision TEXT NOT NULL DEFAULT 'unknown'");
	add('end_precision', "end_precision TEXT NOT NULL DEFAULT 'unknown'");
	add('as_of_date', 'as_of_date TEXT');
	add('tenure_verification', "tenure_verification TEXT NOT NULL DEFAULT 'observed'");
	add('role_class', 'role_class TEXT');
	db.exec(`
CREATE INDEX IF NOT EXISTS idx_links_role_class_tenure
  ON profile_links(role_class, tenure_status);
CREATE INDEX IF NOT EXISTS idx_links_tenure_verification
  ON profile_links(tenure_verification);
`);
	// Logical audit view (Gemini-style person_firm_tenures) over live UUID graph.
	db.exec(`DROP VIEW IF EXISTS person_firm_tenures`);
	db.exec(`
CREATE VIEW person_firm_tenures AS
SELECT
  pl.id AS tenure_id,
  CASE WHEN fp.profile_type = 'person' THEN fp.slug ELSE tp.slug END AS person_slug,
  CASE WHEN fp.profile_type = 'person' THEN tp.slug ELSE fp.slug END AS firm_slug,
  pl.relation_type AS edge_type,
  COALESCE(pl.role_label, '') AS role_code,
  pl.role_label AS role_title,
  pl.role_class AS role_class,
  COALESCE(
    pl.tenure_status,
    CASE
      WHEN pl.end_date IS NOT NULL AND trim(pl.end_date) != '' THEN 'historical'
      WHEN pl.start_date IS NOT NULL AND trim(pl.start_date) != '' THEN 'current'
      ELSE 'unknown'
    END
  ) AS tenure_status,
  pl.start_date AS start_date,
  COALESCE(pl.start_precision, 'unknown') AS start_precision,
  pl.end_date AS end_date,
  COALESCE(pl.end_precision, 'unknown') AS end_precision,
  pl.as_of_date AS as_of_date,
  COALESCE(pl.tenure_verification, pl.status, 'observed') AS verification_status,
  pl.source_record_id AS source_record_id,
  pl.source_corpus AS corpus_tag,
  pl.evidence_note AS notes,
  pl.from_profile_id AS from_profile_id,
  pl.to_profile_id AS to_profile_id,
  pl.status AS link_status
FROM profile_links pl
JOIN profiles fp ON fp.id = pl.from_profile_id
JOIN profiles tp ON tp.id = pl.to_profile_id
WHERE pl.relation_type IN ('employed_by', 'affiliated_with', 'registered_at');
`);
}

export function migrateProfilesDb(db: DatabaseSync): void {
	db.exec('PRAGMA foreign_keys = ON;');
	db.exec(`
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);`);
	// Additive tables: create even when schema_meta version already matches
	// so a partial deploy cannot leave hosts without bookmarks / events support.
	db.exec(`
CREATE TABLE IF NOT EXISTS profile_bookmarks (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created ON profile_bookmarks(created_at DESC);
`);

	db.exec(`
CREATE TABLE IF NOT EXISTS research_notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'chat',
  linked_profile_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_research_notes_updated ON research_notes(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_research_notes_title ON research_notes(lower(title));
`);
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
`);
	// Tenure columns + audit view — always ensure (hosts already on schema_meta v7/v8).
	try {
		ensureProfileLinkTenureColumns(db);
	} catch (error: unknown) {
		const msg = error instanceof Error ? error.message : String(error);
		if (!/no such table: profile_links/i.test(msg)) throw error;
	}
	// Valuations banner table — always ensure (schema v9).
	try {
		ensureEntityValuationsTable(db);
	} catch (error: unknown) {
		const msg = error instanceof Error ? error.message : String(error);
		if (!/no such table: profiles/i.test(msg)) throw error;
	}
	// Temporal alias bounds for long-range charts (schema v9 hygiene).
	try {
		ensureProfileAliasTemporalColumns(db);
	} catch (error: unknown) {
		const msg = error instanceof Error ? error.message : String(error);
		if (!/no such table: profile_aliases/i.test(msg)) throw error;
	}
	const row = db.prepare('SELECT value FROM schema_meta WHERE key = ?').get('version') as
		| { value?: string }
		| undefined;
	if (row?.value === PROFILES_SCHEMA_VERSION) {
		return;
	}

	db.exec(PROFILES_SCHEMA_SQL);
	try {
		db.exec(PROFILES_FTS_SQL);
	} catch (error: unknown) {
		const msg = error instanceof Error ? error.message : String(error);
		if (!/already exists/i.test(msg)) throw error;
	}

	const locCols = db.prepare(`PRAGMA table_info(profile_locations)`).all() as Array<{ name?: string }>;
	const locColNames = new Set(locCols.map((c) => String(c.name || '')));
	if (!locColNames.has('confirmed')) {
		db.exec(`ALTER TABLE profile_locations ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 0`);
	}

	// Never FTS-rebuild on open: that scans aliases and can lock a 12 GiB host.
	db.prepare(
		`INSERT INTO schema_meta(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
	).run('version', PROFILES_SCHEMA_VERSION);
}
