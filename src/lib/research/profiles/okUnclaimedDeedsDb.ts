/**
 * Oklahoma unclaimed tax-resale excess proceeds (68 O.S. § 3131).
 * Sidecar SQLite — raw treasurer listings stay off profiles.sqlite until promoted
 * via linked_profile_slug / linked_profile_id.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as DatabaseSyncCtor } from 'node:sqlite';
import { getOkUnclaimedDeedsDbPath } from '@/lib/research/profiles/paths';

const g = globalThis as typeof globalThis & {
	__okUnclaimedDeedsDb?: DatabaseSync;
	__okUnclaimedDeedsDbPath?: string;
	__okUnclaimedDeedsMigrated?: boolean;
};

export const OK_UNCLAIMED_DEEDS_HUB_SLUG = 'dataset:ok-unclaimed-deeds';
export const OK_UNCLAIMED_STATUTE = '68 O.S. § 3131';

export type OkUnclaimedListingStatus =
	| 'open'
	| 'paid_out'
	| 'otc_offset'
	| 'escheated'
	| 'needs_verification'
	| 'partial_ingest';

export type OkUnclaimedEntityType = 'person' | 'llc_corp' | 'estate_trust' | 'unknown';

export type OkUnclaimedYearStatus = 'open_claim_window' | 'escheated' | 'partial_ingest';

export type OkUnclaimedYearMeta = {
	year: number;
	saleDate: string | null;
	claimDeadline: string | null;
	status: OkUnclaimedYearStatus;
	countiesIngested: number;
	listingCount: number;
	totalExcessUsd: number;
	paidUsd: number;
	remainingOpenUsd: number;
	notes: string | null;
};

export type OkUnclaimedListing = {
	id: string;
	year: number;
	county: string;
	parcelId: string | null;
	taxId: string | null;
	recordOwnerRaw: string;
	entityType: OkUnclaimedEntityType;
	linkedProfileSlug: string | null;
	linkedProfileId: string | null;
	situsAddress: string | null;
	mailingAddress: string | null;
	resaleDate: string | null;
	claimDeadline: string | null;
	excessAmount: number | null;
	otcOffsetAmount: number | null;
	paidAmount: number | null;
	paidDate: string | null;
	paidTo: string | null;
	status: OkUnclaimedListingStatus;
	sourceDocument: string | null;
	sourceUrl: string | null;
	ingestedAt: string;
	updatedAt: string;
};

export type OkUnclaimedCountyProvenance = {
	id: string;
	year: number;
	county: string;
	sourceDocument: string | null;
	sourceUrl: string | null;
	ingestedAt: string | null;
	updateMode: string | null;
	notes: string | null;
};

export type OkUnclaimedListingsQuery = {
	year: number;
	county?: string | null;
	status?: string | null;
	entityType?: string | null;
	q?: string | null;
	limit?: number;
	offset?: number;
};

function applyPragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	db.exec('PRAGMA busy_timeout = 15000;');
	db.exec('PRAGMA synchronous = NORMAL;');
	db.exec('PRAGMA temp_store = MEMORY;');
}

export function migrateOkUnclaimedDeedsDb(db: DatabaseSync): void {
	db.exec(`
CREATE TABLE IF NOT EXISTS ok_unclaimed_year_meta (
  year INTEGER PRIMARY KEY,
  sale_date TEXT,
  claim_deadline TEXT,
  status TEXT NOT NULL DEFAULT 'partial_ingest',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ok_unclaimed_listings (
  id TEXT PRIMARY KEY,
  year INTEGER NOT NULL,
  county TEXT NOT NULL,
  parcel_id TEXT,
  tax_id TEXT,
  record_owner_raw TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'unknown',
  linked_profile_slug TEXT,
  linked_profile_id TEXT,
  situs_address TEXT,
  mailing_address TEXT,
  resale_date TEXT,
  claim_deadline TEXT,
  excess_amount REAL,
  otc_offset_amount REAL DEFAULT 0,
  paid_amount REAL,
  paid_date TEXT,
  paid_to TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  source_document TEXT,
  source_url TEXT,
  ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ok_unclaimed_listings_year ON ok_unclaimed_listings(year);
CREATE INDEX IF NOT EXISTS idx_ok_unclaimed_listings_county ON ok_unclaimed_listings(year, county);
CREATE INDEX IF NOT EXISTS idx_ok_unclaimed_listings_status ON ok_unclaimed_listings(year, status);
CREATE INDEX IF NOT EXISTS idx_ok_unclaimed_listings_owner ON ok_unclaimed_listings(record_owner_raw);
CREATE INDEX IF NOT EXISTS idx_ok_unclaimed_listings_slug ON ok_unclaimed_listings(linked_profile_slug);

CREATE TABLE IF NOT EXISTS ok_unclaimed_county_provenance (
  id TEXT PRIMARY KEY,
  year INTEGER NOT NULL,
  county TEXT NOT NULL,
  source_document TEXT,
  source_url TEXT,
  ingested_at TEXT,
  update_mode TEXT,
  notes TEXT,
  UNIQUE(year, county, source_document)
);
CREATE INDEX IF NOT EXISTS idx_ok_unclaimed_prov_year ON ok_unclaimed_county_provenance(year);

CREATE TABLE IF NOT EXISTS ok_unclaimed_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);
}

/** Default June tax-resale shells (sale Monday approximations; refine on ingest). */
const YEAR_SHELLS: Array<{
	year: number;
	saleDate: string;
	claimDeadline: string;
	status: OkUnclaimedYearStatus;
	notes: string;
}> = [
	{
		year: 2026,
		saleDate: '2026-06-08',
		claimDeadline: '2027-06-08',
		status: 'open_claim_window',
		notes: 'Shell year — await county excess PDFs from oktaxrolls.com / treasurer Open Records.',
	},
	{
		year: 2025,
		saleDate: '2025-06-09',
		claimDeadline: '2026-06-09',
		status: 'escheated',
		notes: 'Claim window closed ~June 2026; unclaimed excess credits to County Resale Property Fund (68 O.S. § 3131).',
	},
	{
		year: 2024,
		saleDate: '2024-06-10',
		claimDeadline: '2025-06-10',
		status: 'escheated',
		notes: 'Claim window closed ~June 2025; unclaimed excess credited to County Resale Property Fund.',
	},
];

export function seedOkUnclaimedYearShells(db: DatabaseSync): void {
	const seeded = db.prepare(`SELECT value FROM ok_unclaimed_meta WHERE key = 'year_shells_v1'`).get() as
		| { value?: string }
		| undefined;
	if (seeded?.value === '1') return;

	const upsert = db.prepare(`
INSERT INTO ok_unclaimed_year_meta(year, sale_date, claim_deadline, status, notes, updated_at)
VALUES (?, ?, ?, ?, ?, datetime('now'))
ON CONFLICT(year) DO UPDATE SET
  sale_date = COALESCE(ok_unclaimed_year_meta.sale_date, excluded.sale_date),
  claim_deadline = COALESCE(ok_unclaimed_year_meta.claim_deadline, excluded.claim_deadline),
  status = CASE
    WHEN ok_unclaimed_year_meta.status = 'partial_ingest' THEN excluded.status
    ELSE ok_unclaimed_year_meta.status
  END,
  notes = COALESCE(ok_unclaimed_year_meta.notes, excluded.notes),
  updated_at = datetime('now')
`);
	for (const y of YEAR_SHELLS) {
		upsert.run(y.year, y.saleDate, y.claimDeadline, y.status, y.notes);
	}
	db.prepare(
		`INSERT INTO ok_unclaimed_meta(key, value) VALUES ('year_shells_v1', '1')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
	).run();
}

export function getOkUnclaimedDeedsDb(): DatabaseSync {
	const dbPath = getOkUnclaimedDeedsDbPath();
	if (g.__okUnclaimedDeedsDb && g.__okUnclaimedDeedsDbPath === dbPath) {
		return g.__okUnclaimedDeedsDb;
	}
	const db = new DatabaseSyncCtor(dbPath);
	applyPragmas(db);
	migrateOkUnclaimedDeedsDb(db);
	seedOkUnclaimedYearShells(db);
	g.__okUnclaimedDeedsDb = db;
	g.__okUnclaimedDeedsDbPath = dbPath;
	g.__okUnclaimedDeedsMigrated = true;
	return db;
}

function num(v: unknown): number {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
}

function mapYearRollup(row: Record<string, unknown>, meta: Record<string, unknown> | undefined): OkUnclaimedYearMeta {
	const year = Number(row.year || meta?.year || 0);
	const listingCount = num(row.listing_count);
	const totalExcessUsd = num(row.total_excess);
	const paidUsd = num(row.paid_usd);
	const remainingOpenUsd = num(row.remaining_open);
	return {
		year,
		saleDate: (meta?.sale_date as string) || null,
		claimDeadline: (meta?.claim_deadline as string) || null,
		status: ((meta?.status as OkUnclaimedYearStatus) || 'partial_ingest') as OkUnclaimedYearStatus,
		countiesIngested: num(row.counties_ingested),
		listingCount,
		totalExcessUsd,
		paidUsd,
		remainingOpenUsd,
		notes: (meta?.notes as string) || null,
	};
}

export function listOkUnclaimedYearSummaries(dbOverride?: DatabaseSync): OkUnclaimedYearMeta[] {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const metas = db
		.prepare(
			`SELECT year, sale_date, claim_deadline, status, notes FROM ok_unclaimed_year_meta ORDER BY year DESC`,
		)
		.all() as Array<Record<string, unknown>>;
	const rollups = db
		.prepare(
			`SELECT
         year,
         COUNT(*) AS listing_count,
         COUNT(DISTINCT county) AS counties_ingested,
         COALESCE(SUM(excess_amount), 0) AS total_excess,
         COALESCE(SUM(paid_amount), 0) AS paid_usd,
         COALESCE(SUM(CASE WHEN status = 'open' THEN excess_amount ELSE 0 END), 0) AS remaining_open
       FROM ok_unclaimed_listings
       GROUP BY year`,
		)
		.all() as Array<Record<string, unknown>>;
	const byYear = new Map(rollups.map((r) => [Number(r.year), r]));
	const years = new Set<number>([...metas.map((m) => Number(m.year)), ...byYear.keys()]);
	return [...years]
		.sort((a, b) => b - a)
		.map((year) => {
			const meta = metas.find((m) => Number(m.year) === year);
			const roll = byYear.get(year) || { year, listing_count: 0, counties_ingested: 0, total_excess: 0, paid_usd: 0, remaining_open: 0 };
			return mapYearRollup(roll, meta);
		});
}

function mapListing(row: Record<string, unknown>): OkUnclaimedListing {
	return {
		id: String(row.id),
		year: Number(row.year),
		county: String(row.county || ''),
		parcelId: (row.parcel_id as string) || null,
		taxId: (row.tax_id as string) || null,
		recordOwnerRaw: String(row.record_owner_raw || ''),
		entityType: (String(row.entity_type || 'unknown') as OkUnclaimedEntityType) || 'unknown',
		linkedProfileSlug: (row.linked_profile_slug as string) || null,
		linkedProfileId: (row.linked_profile_id as string) || null,
		situsAddress: (row.situs_address as string) || null,
		mailingAddress: (row.mailing_address as string) || null,
		resaleDate: (row.resale_date as string) || null,
		claimDeadline: (row.claim_deadline as string) || null,
		excessAmount: row.excess_amount == null ? null : num(row.excess_amount),
		otcOffsetAmount: row.otc_offset_amount == null ? null : num(row.otc_offset_amount),
		paidAmount: row.paid_amount == null ? null : num(row.paid_amount),
		paidDate: (row.paid_date as string) || null,
		paidTo: (row.paid_to as string) || null,
		status: (String(row.status || 'open') as OkUnclaimedListingStatus) || 'open',
		sourceDocument: (row.source_document as string) || null,
		sourceUrl: (row.source_url as string) || null,
		ingestedAt: String(row.ingested_at || ''),
		updatedAt: String(row.updated_at || ''),
	};
}

export function getOkUnclaimedYearMeta(year: number, dbOverride?: DatabaseSync): OkUnclaimedYearMeta | null {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const y = Math.trunc(Number(year));
	if (!Number.isFinite(y)) return null;
	const summaries = listOkUnclaimedYearSummaries(db);
	return summaries.find((s) => s.year === y) || null;
}

export function listOkUnclaimedListings(
	query: OkUnclaimedListingsQuery,
	dbOverride?: DatabaseSync,
): { rows: OkUnclaimedListing[]; total: number } {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const year = Math.trunc(Number(query.year));
	const limit = Math.max(1, Math.min(500, Number(query.limit) || 100));
	const offset = Math.max(0, Number(query.offset) || 0);
	const where: string[] = ['year = ?'];
	const params: Array<string | number> = [year];

	const county = String(query.county || '').trim();
	if (county) {
		where.push('LOWER(county) = LOWER(?)');
		params.push(county);
	}
	const status = String(query.status || '').trim();
	if (status) {
		where.push('status = ?');
		params.push(status);
	}
	const entityType = String(query.entityType || '').trim();
	if (entityType) {
		where.push('entity_type = ?');
		params.push(entityType);
	}
	const q = String(query.q || '').trim();
	if (q) {
		where.push(
			`(record_owner_raw LIKE ? OR IFNULL(parcel_id,'') LIKE ? OR IFNULL(situs_address,'') LIKE ? OR IFNULL(mailing_address,'') LIKE ?)`,
		);
		const like = `%${q.replace(/[%_]/g, '')}%`;
		params.push(like, like, like, like);
	}

	const whereSql = where.join(' AND ');
	const total = num(
		(db.prepare(`SELECT COUNT(*) AS n FROM ok_unclaimed_listings WHERE ${whereSql}`).get(...params) as { n?: number })
			?.n,
	);
	const rows = db
		.prepare(
			`SELECT * FROM ok_unclaimed_listings
       WHERE ${whereSql}
       ORDER BY county ASC, record_owner_raw ASC
       LIMIT ? OFFSET ?`,
		)
		.all(...params, limit, offset) as Array<Record<string, unknown>>;
	return { rows: rows.map(mapListing), total };
}

export function listOkUnclaimedCounties(year: number, dbOverride?: DatabaseSync): string[] {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const y = Math.trunc(Number(year));
	return (
		db
			.prepare(
				`SELECT DISTINCT county FROM ok_unclaimed_listings WHERE year = ? ORDER BY county ASC`,
			)
			.all(y) as Array<{ county: string }>
	).map((r) => r.county);
}

export function listOkUnclaimedCountyProvenance(
	year: number,
	dbOverride?: DatabaseSync,
): OkUnclaimedCountyProvenance[] {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const y = Math.trunc(Number(year));
	const rows = db
		.prepare(
			`SELECT * FROM ok_unclaimed_county_provenance WHERE year = ? ORDER BY county ASC, ingested_at DESC`,
		)
		.all(y) as Array<Record<string, unknown>>;
	return rows.map((r) => ({
		id: String(r.id),
		year: Number(r.year),
		county: String(r.county || ''),
		sourceDocument: (r.source_document as string) || null,
		sourceUrl: (r.source_url as string) || null,
		ingestedAt: (r.ingested_at as string) || null,
		updateMode: (r.update_mode as string) || null,
		notes: (r.notes as string) || null,
	}));
}

export function listCrossYearRepeatOwners(
	dbOverride?: DatabaseSync,
	limit = 25,
): Array<{ recordOwnerRaw: string; years: number[]; counties: string[]; listingCount: number }> {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const lim = Math.max(1, Math.min(100, limit));
	const rows = db
		.prepare(
			`SELECT record_owner_raw,
              COUNT(*) AS listing_count,
              COUNT(DISTINCT year) AS year_n,
              GROUP_CONCAT(DISTINCT year) AS years,
              GROUP_CONCAT(DISTINCT county) AS counties
       FROM ok_unclaimed_listings
       GROUP BY UPPER(TRIM(record_owner_raw))
       HAVING year_n > 1 OR listing_count > 1
       ORDER BY year_n DESC, listing_count DESC
       LIMIT ?`,
		)
		.all(lim) as Array<Record<string, unknown>>;
	return rows.map((r) => ({
		recordOwnerRaw: String(r.record_owner_raw || ''),
		years: String(r.years || '')
			.split(',')
			.map((x) => Number(x))
			.filter((n) => Number.isFinite(n)),
		counties: String(r.counties || '')
			.split(',')
			.map((x) => x.trim())
			.filter(Boolean),
		listingCount: num(r.listing_count),
	}));
}

export type UpsertOkUnclaimedListingInput = {
	id?: string;
	year: number;
	county: string;
	parcelId?: string | null;
	taxId?: string | null;
	recordOwnerRaw: string;
	entityType?: OkUnclaimedEntityType;
	linkedProfileSlug?: string | null;
	linkedProfileId?: string | null;
	situsAddress?: string | null;
	mailingAddress?: string | null;
	resaleDate?: string | null;
	claimDeadline?: string | null;
	excessAmount?: number | null;
	otcOffsetAmount?: number | null;
	paidAmount?: number | null;
	paidDate?: string | null;
	paidTo?: string | null;
	status?: OkUnclaimedListingStatus;
	sourceDocument?: string | null;
	sourceUrl?: string | null;
};

export function upsertOkUnclaimedListing(
	input: UpsertOkUnclaimedListingInput,
	dbOverride?: DatabaseSync,
): OkUnclaimedListing {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const id = String(input.id || randomUUID());
	db.prepare(
		`INSERT INTO ok_unclaimed_listings(
       id, year, county, parcel_id, tax_id, record_owner_raw, entity_type,
       linked_profile_slug, linked_profile_id, situs_address, mailing_address,
       resale_date, claim_deadline, excess_amount, otc_offset_amount,
       paid_amount, paid_date, paid_to, status, source_document, source_url,
       ingested_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       year = excluded.year,
       county = excluded.county,
       parcel_id = excluded.parcel_id,
       tax_id = excluded.tax_id,
       record_owner_raw = excluded.record_owner_raw,
       entity_type = excluded.entity_type,
       linked_profile_slug = excluded.linked_profile_slug,
       linked_profile_id = excluded.linked_profile_id,
       situs_address = excluded.situs_address,
       mailing_address = excluded.mailing_address,
       resale_date = excluded.resale_date,
       claim_deadline = excluded.claim_deadline,
       excess_amount = excluded.excess_amount,
       otc_offset_amount = excluded.otc_offset_amount,
       paid_amount = excluded.paid_amount,
       paid_date = excluded.paid_date,
       paid_to = excluded.paid_to,
       status = excluded.status,
       source_document = excluded.source_document,
       source_url = excluded.source_url,
       updated_at = datetime('now')`,
	).run(
		id,
		Math.trunc(Number(input.year)),
		String(input.county || '').trim(),
		input.parcelId ?? null,
		input.taxId ?? null,
		String(input.recordOwnerRaw || '').trim(),
		input.entityType || 'unknown',
		input.linkedProfileSlug ?? null,
		input.linkedProfileId ?? null,
		input.situsAddress ?? null,
		input.mailingAddress ?? null,
		input.resaleDate ?? null,
		input.claimDeadline ?? null,
		input.excessAmount ?? null,
		input.otcOffsetAmount ?? 0,
		input.paidAmount ?? null,
		input.paidDate ?? null,
		input.paidTo ?? null,
		input.status || 'open',
		input.sourceDocument ?? null,
		input.sourceUrl ?? null,
	);
	const row = db.prepare(`SELECT * FROM ok_unclaimed_listings WHERE id = ?`).get(id) as Record<string, unknown>;
	return mapListing(row);
}

export function linkOkUnclaimedListingToProfile(
	listingId: string,
	opts: { linkedProfileSlug: string; linkedProfileId?: string | null },
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getOkUnclaimedDeedsDb();
	const info = db
		.prepare(
			`UPDATE ok_unclaimed_listings
       SET linked_profile_slug = ?, linked_profile_id = ?, updated_at = datetime('now')
       WHERE id = ?`,
		)
		.run(opts.linkedProfileSlug, opts.linkedProfileId ?? null, listingId);
	return Number(info.changes || 0) > 0;
}
