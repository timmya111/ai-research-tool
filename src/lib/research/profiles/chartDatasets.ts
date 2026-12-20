/**
 * Named SQLite datasets for Chart & Flow Studio.
 * Ollama only sees metadata + tiny samples; numbers always come from here.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfilesDeedsDb } from '@/lib/research/profiles/deedsDb';
import { attachNameAtDateToRows } from '@/lib/research/profiles/nameAtDate';
import type { ChartPreset } from '@/lib/research/profiles/chartSpec';

export const DATASET_IDS = [
	'valuations_history',
	'tenure_spans',
	'ownership_flow',
	'timeline_milestones',
	'alias_history',
	'locations_geo',
	'deeds_by_year',
] as const;

export type DatasetId = (typeof DATASET_IDS)[number];

export type SeriesGrain = 'year' | 'quarter' | 'month' | 'day';

export type DatasetMeta = {
	dataset_id: DatasetId;
	columns: string[];
	row_count: number;
	date_min: string | null;
	date_max: string | null;
	sample: Record<string, unknown>[];
};

export type SeriesResult = {
	dataset_id: DatasetId;
	columns: string[];
	rows: Record<string, unknown>[];
	grain?: SeriesGrain;
};

function resolveProfile(
	db: DatabaseSync,
	type: string,
	slugPart: string,
): { id: string; slug: string; name: string; profile_type: string } | null {
	const typeClean = String(type || '').trim().toLowerCase();
	const slugClean = String(slugPart || '').trim();
	const fullSlug = slugClean.includes(':') ? slugClean : `${typeClean}:${slugClean}`;
	const row = db
		.prepare(
			`SELECT id, slug, name, profile_type FROM profiles WHERE slug = ? OR id = ? LIMIT 1`,
		)
		.get(fullSlug, slugClean) as
		| { id?: string; slug?: string; name?: string; profile_type?: string }
		| undefined;
	if (!row?.id) return null;
	return {
		id: String(row.id),
		slug: String(row.slug || ''),
		name: String(row.name || ''),
		profile_type: String(row.profile_type || ''),
	};
}

export function resolveProfileForChart(
	type: string,
	slugPart: string,
	dbOverride?: DatabaseSync,
) {
	const db = dbOverride ?? getProfilesDb();
	return resolveProfile(db, type, slugPart);
}

function yearExpr(col: string): string {
	return `substr(trim(coalesce(${col},'')), 1, 4)`;
}

export function listDatasetMetaForProfile(
	type: string,
	slugPart: string,
	dbOverride?: DatabaseSync,
): { profile: NonNullable<ReturnType<typeof resolveProfile>>; datasets: DatasetMeta[] } | null {
	const db = dbOverride ?? getProfilesDb();
	const profile = resolveProfile(db, type, slugPart);
	if (!profile) return null;
	const datasets: DatasetMeta[] = [];
	for (const id of DATASET_IDS) {
		const series = loadDataset(profile, id, { grain: 'year', limit: 5000 }, db);
		const dateKeys = ['as_of_date', 'start_date', 'year', 'event_date', 'valid_from'];
		let date_min: string | null = null;
		let date_max: string | null = null;
		for (const row of series.rows) {
			for (const k of dateKeys) {
				const v = row[k];
				if (v == null || v === '') continue;
				const s = String(v);
				if (!date_min || s < date_min) date_min = s;
				if (!date_max || s > date_max) date_max = s;
			}
		}
		datasets.push({
			dataset_id: id,
			columns: series.columns,
			row_count: series.rows.length,
			date_min,
			date_max,
			sample: series.rows.slice(0, 3),
		});
	}
	return { profile, datasets };
}

export function loadDataset(
	profile: { id: string; slug: string; name: string; profile_type: string },
	datasetId: DatasetId | string,
	opts?: { grain?: SeriesGrain; from?: string | null; to?: string | null; limit?: number },
	dbOverride?: DatabaseSync,
): SeriesResult {
	const db = dbOverride ?? getProfilesDb();
	const grain = opts?.grain || 'year';
	const limit = Math.min(Math.max(opts?.limit ?? 5000, 1), 20_000);
	const from = opts?.from ? String(opts.from).trim() : null;
	const to = opts?.to ? String(opts.to).trim() : null;

	switch (datasetId) {
		case 'valuations_history': {
			const rows = db
				.prepare(
					`
        SELECT as_of_date, metric_type, amount_usd, amount_display, confidence_tier,
               source_record_id, source_corpus
        FROM entity_valuations
        WHERE profile_id = ?
          AND (? IS NULL OR as_of_date >= ?)
          AND (? IS NULL OR as_of_date <= ?)
        ORDER BY as_of_date ASC
        LIMIT ?
      `,
				)
				.all(profile.id, from, from, to, to, limit) as Record<string, unknown>[];
			const withNames = attachNameAtDateToRows(profile.id, rows, 'as_of_date', db);
			return {
				dataset_id: 'valuations_history',
				columns: [
					'as_of_date',
					'metric_type',
					'amount_usd',
					'amount_display',
					'confidence_tier',
					'source_record_id',
					'name_at_date',
				],
				rows: withNames,
				grain,
			};
		}
		case 'tenure_spans': {
			const isPerson = profile.profile_type === 'person';
			const rows = db
				.prepare(
					`
        SELECT
          pl.id AS link_id,
          CASE WHEN fp.profile_type = 'person' THEN fp.slug ELSE tp.slug END AS person_slug,
          CASE WHEN fp.profile_type = 'person' THEN fp.name ELSE tp.name END AS person_name,
          CASE WHEN fp.profile_type = 'person' THEN tp.slug ELSE fp.slug END AS firm_slug,
          CASE WHEN fp.profile_type = 'person' THEN tp.name ELSE fp.name END AS firm_name,
          pl.role_label,
          pl.role_class,
          coalesce(pl.tenure_status,
            CASE WHEN pl.end_date IS NOT NULL AND trim(pl.end_date) != '' THEN 'historical'
                 WHEN pl.start_date IS NOT NULL AND trim(pl.start_date) != '' THEN 'current'
                 ELSE 'unknown' END) AS tenure_status,
          pl.start_date,
          coalesce(pl.start_precision, 'unknown') AS start_precision,
          pl.end_date,
          coalesce(pl.end_precision, 'unknown') AS end_precision,
          pl.as_of_date,
          coalesce(pl.tenure_verification, pl.status, 'observed') AS tenure_verification,
          pl.source_corpus
        FROM profile_links pl
        JOIN profiles fp ON fp.id = pl.from_profile_id
        JOIN profiles tp ON tp.id = pl.to_profile_id
        WHERE pl.relation_type = 'employed_by'
          AND coalesce(pl.status,'') != 'archived'
          AND coalesce(pl.role_class, '') != 'staff_or_inventor'
          AND (
            (? = 1 AND pl.from_profile_id = ?)
            OR (? = 0 AND pl.to_profile_id = ?)
          )
          AND (? IS NULL OR coalesce(pl.start_date, pl.end_date, '') >= ?)
          AND (? IS NULL OR coalesce(pl.start_date, '0000') <= ?)
        ORDER BY
          CASE pl.role_class WHEN 'chair' THEN 0 WHEN 'c_suite' THEN 1 WHEN 'government_cabinet' THEN 1 WHEN 'board' THEN 2 ELSE 9 END,
          pl.start_date ASC
        LIMIT ?
      `,
				)
				.all(
					isPerson ? 1 : 0,
					profile.id,
					isPerson ? 1 : 0,
					profile.id,
					from,
					from,
					to,
					to,
					limit,
				) as Record<string, unknown>[];
			return {
				dataset_id: 'tenure_spans',
				columns: [
					'person_name',
					'role_label',
					'role_class',
					'start_date',
					'end_date',
					'tenure_status',
					'start_precision',
					'tenure_verification',
					'as_of_date',
				],
				rows,
				grain,
			};
		}
		case 'ownership_flow': {
			const rows = db
				.prepare(
					`
        SELECT
          fp.slug AS source,
          fp.name AS source_name,
          tp.slug AS target,
          tp.name AS target_name,
          pl.role_label,
          pl.start_date,
          pl.end_date,
          pl.status,
          1 AS value
        FROM profile_links pl
        JOIN profiles fp ON fp.id = pl.from_profile_id
        JOIN profiles tp ON tp.id = pl.to_profile_id
        WHERE pl.relation_type IN ('owned_by', 'business_tie')
          AND coalesce(pl.status,'') != 'archived'
          AND (pl.from_profile_id = ? OR pl.to_profile_id = ?)
        ORDER BY pl.start_date ASC
        LIMIT ?
      `,
				)
				.all(profile.id, profile.id, limit) as Record<string, unknown>[];
			return {
				dataset_id: 'ownership_flow',
				columns: [
					'source',
					'source_name',
					'target',
					'target_name',
					'role_label',
					'start_date',
					'end_date',
					'value',
				],
				rows,
			};
		}
		case 'timeline_milestones': {
			const rows = db
				.prepare(
					`
        SELECT
          ${yearExpr('event_date')} AS year,
          count(*) AS count,
          min(title) AS sample_title
        FROM timeline_entries
        WHERE profile_id = ?
          AND coalesce(angle,'') != 'land_records'
          AND event_date IS NOT NULL AND trim(event_date) != ''
          AND length(${yearExpr('event_date')}) = 4
          AND (? IS NULL OR event_date >= ?)
          AND (? IS NULL OR event_date <= ?)
        GROUP BY ${yearExpr('event_date')}
        ORDER BY year ASC
        LIMIT ?
      `,
				)
				.all(profile.id, from, from, to, to, limit) as Record<string, unknown>[];
			return {
				dataset_id: 'timeline_milestones',
				columns: ['year', 'count', 'sample_title'],
				rows,
				grain: 'year',
			};
		}
		case 'alias_history': {
			const rows = db
				.prepare(
					`
        SELECT alias, alias_kind, name_kind, valid_from, valid_to, confidence, source_corpus
        FROM profile_aliases
        WHERE profile_id = ?
          AND coalesce(alias_kind,'') NOT IN ('slug','crd','cik','ein','domain','handle')
        ORDER BY coalesce(valid_from, '0000'), alias
        LIMIT ?
      `,
				)
				.all(profile.id, limit) as Record<string, unknown>[];
			return {
				dataset_id: 'alias_history',
				columns: ['alias', 'alias_kind', 'name_kind', 'valid_from', 'valid_to', 'confidence'],
				rows,
			};
		}
		case 'locations_geo': {
			const rows = db
				.prepare(
					`
        SELECT raw, city, state, country, role, lat, lon, geo_key
        FROM profile_locations
        WHERE profile_id = ?
          AND lat IS NOT NULL AND lon IS NOT NULL
        ORDER BY role ASC
        LIMIT ?
      `,
				)
				.all(profile.id, limit) as Record<string, unknown>[];
			return {
				dataset_id: 'locations_geo',
				columns: ['raw', 'city', 'state', 'country', 'role', 'lat', 'lon'],
				rows,
			};
		}
		case 'deeds_by_year': {
			try {
				const deeds = getProfilesDeedsDb();
				const rows = deeds
					.prepare(
						`
          SELECT
            ${yearExpr('event_date')} AS year,
            count(*) AS count
          FROM timeline_entries
          WHERE profile_id = ?
            AND coalesce(angle,'') = 'land_records'
            AND event_date IS NOT NULL AND trim(event_date) != ''
            AND length(${yearExpr('event_date')}) = 4
          GROUP BY ${yearExpr('event_date')}
          ORDER BY year ASC
          LIMIT ?
        `,
					)
					.all(profile.id, limit) as Record<string, unknown>[];
				return {
					dataset_id: 'deeds_by_year',
					columns: ['year', 'count'],
					rows,
					grain: 'year',
				};
			} catch {
				return { dataset_id: 'deeds_by_year', columns: ['year', 'count'], rows: [] };
			}
		}
		default:
			return { dataset_id: datasetId as DatasetId, columns: [], rows: [] };
	}
}

export function datasetIdForPreset(preset: ChartPreset): DatasetId {
	switch (preset) {
		case 'valuation':
			return 'valuations_history';
		case 'tenure':
			return 'tenure_spans';
		case 'ownership':
			return 'ownership_flow';
		case 'milestones':
			return 'timeline_milestones';
		case 'locations':
			return 'locations_geo';
		case 'deeds_by_year':
			return 'deeds_by_year';
		default:
			return 'timeline_milestones';
	}
}
