-- Funeral establishment + CMS/obituary registry (OK/TX first).
-- Separate DB: .data/funeral/funeral_registry.sqlite

PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=60000;

CREATE TABLE IF NOT EXISTS establishments (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('OK', 'TX') OR length(state) = 2),
  license_id TEXT NOT NULL,
  license_scheme TEXT NOT NULL, -- ok_funeral_est | tx_funeral_est
  name TEXT NOT NULL,
  dba_name TEXT,
  address_line1 TEXT,
  address_line2 TEXT,
  city TEXT,
  state_abbrev TEXT,
  postal_code TEXT,
  county TEXT,
  status TEXT, -- active | inactive | unknown
  facility_kind TEXT, -- funeral_establishment | commercial_embalming | crematory | other
  phone TEXT,
  website TEXT,
  google_place_id TEXT,
  lat REAL,
  lng REAL,
  parent_org_name TEXT,
  profile_id TEXT, -- profiles.sqlite profiles.id when linked
  profile_slug TEXT,
  source_corpus TEXT,
  raw_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (state, license_id)
);

CREATE INDEX IF NOT EXISTS idx_est_place ON establishments(google_place_id);
CREATE INDEX IF NOT EXISTS idx_est_profile ON establishments(profile_id);
CREATE INDEX IF NOT EXISTS idx_est_city ON establishments(state, city);

CREATE TABLE IF NOT EXISTS domains_and_feeds (
  id TEXT PRIMARY KEY,
  establishment_id TEXT REFERENCES establishments(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  cms_vendor TEXT, -- tukios | frazer | legacy | frontrunner | funeralone | passare | dignity | unknown
  feed_url TEXT,
  sitemap_url TEXT,
  robots_ok INTEGER, -- 1/0/null
  is_primary INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  last_fingerprint_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (domain, establishment_id)
);

CREATE INDEX IF NOT EXISTS idx_dom_vendor ON domains_and_feeds(cms_vendor);
CREATE INDEX IF NOT EXISTS idx_dom_domain ON domains_and_feeds(domain);

CREATE TABLE IF NOT EXISTS cms_fingerprints (
  id TEXT PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE,
  cms_vendor TEXT NOT NULL,
  evidence_json TEXT,
  http_status INTEGER,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS obituaries (
  id TEXT PRIMARY KEY,
  establishment_id TEXT REFERENCES establishments(id),
  domain TEXT,
  cms_vendor TEXT,
  deceased_name TEXT NOT NULL,
  death_date TEXT,
  birth_date TEXT,
  publish_date TEXT,
  source_url TEXT NOT NULL UNIQUE,
  city TEXT,
  state_abbrev TEXT,
  person_profile_id TEXT,
  person_profile_slug TEXT,
  raw_json TEXT,
  captured_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_obit_death ON obituaries(death_date);
CREATE INDEX IF NOT EXISTS idx_obit_name ON obituaries(deceased_name);
CREATE INDEX IF NOT EXISTS idx_obit_est ON obituaries(establishment_id);
