-- profiles_app DDL: four schemas mirroring SQLite SoR + sidecars.
-- Apply: PGPASSWORD=… psql -h 127.0.0.1 -U profiles_app -d profiles_app -f 001_schemas_ddl.sql

BEGIN;

-- ─── profiles (SoR) ───────────────────────────────────────────────────────────
SET search_path TO profiles, public;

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
  confidence DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  source_corpus TEXT,
  valid_from TEXT,
  valid_to TEXT,
  name_kind TEXT,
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
  lat DOUBLE PRECISION,
  lon DOUBLE PRECISION,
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
  confidence DOUBLE PRECISION NOT NULL DEFAULT 1.0,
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
  confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
  angle TEXT NOT NULL DEFAULT 'general',
  source_corpus TEXT NOT NULL,
  source_record_id TEXT REFERENCES source_records(id) ON DELETE SET NULL,
  evidence_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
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
  score DOUBLE PRECISION NOT NULL DEFAULT 0.5,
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
  score DOUBLE PRECISION NOT NULL DEFAULT 0.5,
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

CREATE TABLE IF NOT EXISTS profile_events (
  event_id BIGSERIAL PRIMARY KEY,
  entity_slug TEXT NOT NULL,
  profile_id TEXT,
  event_type TEXT NOT NULL,
  version_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (now()::text)
);

CREATE TABLE IF NOT EXISTS entity_valuations (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  entity_slug TEXT NOT NULL,
  metric_type TEXT NOT NULL,
  amount_usd DOUBLE PRECISION,
  amount_display TEXT NOT NULL,
  as_of_date TEXT NOT NULL,
  confidence_tier TEXT NOT NULL,
  source_record_id TEXT,
  key_assets_json TEXT NOT NULL DEFAULT '[]',
  source_corpus TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_profiles_type ON profiles(profile_type);
CREATE INDEX IF NOT EXISTS idx_profiles_norm_name ON profiles(normalized_name);
CREATE INDEX IF NOT EXISTS idx_profiles_lower_name ON profiles(lower(name));
CREATE INDEX IF NOT EXISTS idx_profiles_status ON profiles(status);
CREATE INDEX IF NOT EXISTS idx_profiles_updated_name ON profiles(updated_at DESC, name ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_type_updated_name ON profiles(profile_type, updated_at DESC, name ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_status_updated_name ON profiles(status, updated_at DESC, name ASC);
CREATE INDEX IF NOT EXISTS idx_aliases_norm ON profile_aliases(normalized_alias);
CREATE INDEX IF NOT EXISTS idx_aliases_profile ON profile_aliases(profile_id);
CREATE INDEX IF NOT EXISTS idx_aliases_temporal ON profile_aliases(profile_id, valid_from, valid_to);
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
CREATE INDEX IF NOT EXISTS idx_links_role_class_tenure ON profile_links(role_class, tenure_status);
CREATE INDEX IF NOT EXISTS idx_links_tenure_verification ON profile_links(tenure_verification);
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_ev_profile_metric ON entity_valuations(profile_id, metric_type);
CREATE INDEX IF NOT EXISTS idx_ev_slug_date ON entity_valuations(entity_slug, as_of_date DESC);
CREATE INDEX IF NOT EXISTS idx_profile_events_id ON profile_events(event_id);
CREATE INDEX IF NOT EXISTS idx_profile_events_slug_id ON profile_events(entity_slug, event_id);

-- FTS via generated tsvector + GIN (replaces SQLite FTS5)
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS fts tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(slug, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(summary, '')), 'B')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_profiles_fts ON profiles USING GIN (fts);

ALTER TABLE profile_aliases ADD COLUMN IF NOT EXISTS fts tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce(alias, ''))) STORED;
CREATE INDEX IF NOT EXISTS idx_aliases_fts ON profile_aliases USING GIN (fts);

ALTER TABLE timeline_entries ADD COLUMN IF NOT EXISTS fts tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(summary, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(angle, '')), 'C') ||
    setweight(to_tsvector('english', coalesce(geo_label, '')), 'C')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_timeline_fts ON timeline_entries USING GIN (fts);

-- Left-rail unread expression index (json path)
CREATE INDEX IF NOT EXISTS idx_profiles_left_rail_unread
  ON profiles (((metadata_json::jsonb)->>'leftRailUnreadAt') DESC NULLS LAST)
  WHERE (metadata_json::jsonb)->>'leftRailUnreadAt' IS NOT NULL
    AND length(trim(coalesce((metadata_json::jsonb)->>'leftRailUnreadAt', ''))) > 0;

-- ─── deeds ────────────────────────────────────────────────────────────────────
SET search_path TO deeds, public;

CREATE TABLE IF NOT EXISTS deeds_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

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
  confidence DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  source_corpus TEXT NOT NULL,
  source_record_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deeds_te_profile_date ON timeline_entries(profile_id, event_date DESC);
CREATE INDEX IF NOT EXISTS idx_deeds_te_profile_angle ON timeline_entries(profile_id, angle);
CREATE INDEX IF NOT EXISTS idx_deeds_te_corpus ON timeline_entries(source_corpus);
CREATE INDEX IF NOT EXISTS idx_deeds_te_created ON timeline_entries(created_at DESC);

CREATE TABLE IF NOT EXISTS deed_instruments (
  instrument_uid TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  county TEXT NOT NULL,
  instrument_number TEXT,
  book_page TEXT,
  instrument_type TEXT,
  recorded_date TEXT,
  instrument_date TEXT,
  consideration_usd DOUBLE PRECISION,
  mortgage_amount_usd DOUBLE PRECISION,
  filing_fee_usd DOUBLE PRECISION,
  legal_raw TEXT,
  legal_kind TEXT,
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
CREATE INDEX IF NOT EXISTS idx_deed_inst_ocr ON deed_instruments(ocr_status);
CREATE INDEX IF NOT EXISTS idx_deed_inst_recorded ON deed_instruments(recorded_date DESC);
CREATE INDEX IF NOT EXISTS idx_deed_inst_partial ON deed_instruments(is_partial_legal);
-- Plan uniqueness: collapse duplicate clerk filings
CREATE UNIQUE INDEX IF NOT EXISTS uq_deed_inst_filing
  ON deed_instruments (state, county, instrument_number, recorded_date)
  WHERE instrument_number IS NOT NULL AND recorded_date IS NOT NULL;

CREATE TABLE IF NOT EXISTS deed_parties (
  id BIGSERIAL PRIMARY KEY,
  instrument_uid TEXT NOT NULL REFERENCES deed_instruments(instrument_uid) ON DELETE CASCADE,
  party_role TEXT NOT NULL,
  party_name_raw TEXT NOT NULL,
  party_name_norm TEXT NOT NULL,
  matched_profile_slug TEXT,
  match_confidence DOUBLE PRECISION
);
CREATE INDEX IF NOT EXISTS idx_deed_parties_uid ON deed_parties(instrument_uid);
CREATE INDEX IF NOT EXISTS idx_deed_parties_norm ON deed_parties(party_name_norm);
CREATE INDEX IF NOT EXISTS idx_deed_parties_slug ON deed_parties(matched_profile_slug);

CREATE TABLE IF NOT EXISTS deed_profile_links (
  instrument_uid TEXT NOT NULL REFERENCES deed_instruments(instrument_uid) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  entity_slug TEXT,
  party_role TEXT,
  timeline_entry_id TEXT,
  PRIMARY KEY (instrument_uid, profile_id, party_role)
);
CREATE INDEX IF NOT EXISTS idx_deed_profile_links_profile ON deed_profile_links(profile_id);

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

-- ─── staging ──────────────────────────────────────────────────────────────────
SET search_path TO staging, public;

CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  profile_id TEXT,
  entity_slug TEXT,
  status TEXT NOT NULL,
  step TEXT,
  error TEXT,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_runs_slug ON job_runs(entity_slug, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_runs_status ON job_runs(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS staging_blobs (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES job_runs(id) ON DELETE CASCADE,
  profile_id TEXT,
  kind TEXT NOT NULL,
  content_type TEXT,
  body BYTEA,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blobs_job ON staging_blobs(job_id);

CREATE TABLE IF NOT EXISTS fetch_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  profile_id TEXT,
  provider TEXT NOT NULL,
  url TEXT,
  ok INTEGER NOT NULL,
  http_status INTEGER,
  error TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fetch_profile ON fetch_attempts(profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fetch_job ON fetch_attempts(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS promote_queue (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  profile_id TEXT,
  entity_slug TEXT,
  payload_kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  promoted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_promote_status ON promote_queue(status, created_at DESC);

CREATE TABLE IF NOT EXISTS pipeline_spans (
  seq BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  span_id TEXT NOT NULL UNIQUE,
  parent_span_id TEXT,
  stage TEXT NOT NULL,
  lane TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_ms INTEGER,
  vram_mb DOUBLE PRECISION,
  summary TEXT NOT NULL DEFAULT '',
  role_chip TEXT,
  gate_pin TEXT,
  diff_json TEXT NOT NULL DEFAULT '{}',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pipeline_spans_run ON pipeline_spans(run_id, seq);
CREATE INDEX IF NOT EXISTS idx_pipeline_spans_slug ON pipeline_spans(slug, updated_at DESC);

-- Dual-write lag / failed shadow writes
CREATE TABLE IF NOT EXISTS pg_sync_lag (
  id BIGSERIAL PRIMARY KEY,
  schema_name TEXT NOT NULL,
  table_name TEXT NOT NULL,
  op TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pg_sync_lag_open ON pg_sync_lag(created_at DESC) WHERE resolved_at IS NULL;

-- ─── events ───────────────────────────────────────────────────────────────────
SET search_path TO events, public;

CREATE TABLE IF NOT EXISTS profile_events (
  event_id BIGSERIAL PRIMARY KEY,
  entity_slug TEXT NOT NULL,
  profile_id TEXT,
  event_type TEXT NOT NULL,
  version_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (now()::text)
);
CREATE INDEX IF NOT EXISTS idx_profile_events_id ON profile_events(event_id);
CREATE INDEX IF NOT EXISTS idx_profile_events_slug_id ON profile_events(entity_slug, event_id);

CREATE TABLE IF NOT EXISTS events_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

COMMIT;
