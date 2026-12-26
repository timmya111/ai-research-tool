/**
 * Thin SQL facade for dual-write / Postgres reads.
 * SQLite remains available via getProfilesDb(); this module talks to Postgres schemas.
 */
import type { PoolClient, QueryResultRow } from 'pg';
import {
	getProfilesDbBackend,
	getProfilesPgPool,
	recordPgSyncLag,
	withProfilesPg,
} from '@/lib/research/profiles/pgPool';

export type SqlParams = unknown[];

export async function pgQuery<T extends QueryResultRow = QueryResultRow>(
	sql: string,
	params: SqlParams = [],
	client?: PoolClient,
): Promise<{ rows: T[]; rowCount: number }> {
	if (client) {
		const res = await client.query<T>(sql, params);
		return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
	}
	const pool = getProfilesPgPool();
	const res = await pool.query<T>(sql, params);
	return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
}

export async function pgGet<T extends QueryResultRow = QueryResultRow>(
	sql: string,
	params: SqlParams = [],
): Promise<T | undefined> {
	const { rows } = await pgQuery<T>(sql, params);
	return rows[0];
}

export async function pgAll<T extends QueryResultRow = QueryResultRow>(
	sql: string,
	params: SqlParams = [],
): Promise<T[]> {
	const { rows } = await pgQuery<T>(sql, params);
	return rows;
}

export async function pgRun(sql: string, params: SqlParams = []): Promise<number> {
	const { rowCount } = await pgQuery(sql, params);
	return rowCount;
}

/**
 * Fire-and-forget dual-write shadow. Never throws to caller.
 * Used when PROFILES_DB_BACKEND=dual after a successful SQLite mutation.
 */
export function shadowPgWrite(input: {
	schemaName: string;
	tableName: string;
	op: string;
	run: () => Promise<void>;
	payload?: unknown;
}): void {
	if (getProfilesDbBackend() !== 'dual' && getProfilesDbBackend() !== 'postgres') return;
	void input
		.run()
		.catch((error) =>
			recordPgSyncLag({
				schemaName: input.schemaName,
				tableName: input.tableName,
				op: input.op,
				payload: input.payload,
				error,
			}),
		);
}

/** Upsert a profile row into profiles.profiles (shadow / postgres write). */
export async function pgUpsertProfileRow(row: {
	id: string;
	slug: string;
	profile_type: string;
	name: string;
	normalized_name: string;
	status: string;
	summary: string;
	start_date: string | null;
	end_date: string | null;
	metadata_json: string;
	created_at: string;
	updated_at: string;
}): Promise<void> {
	await pgRun(
		`INSERT INTO profiles.profiles (
      id, slug, profile_type, name, normalized_name, status, summary,
      start_date, end_date, metadata_json, created_at, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
    )
    ON CONFLICT (id) DO UPDATE SET
      slug = EXCLUDED.slug,
      profile_type = EXCLUDED.profile_type,
      name = EXCLUDED.name,
      normalized_name = EXCLUDED.normalized_name,
      status = EXCLUDED.status,
      summary = EXCLUDED.summary,
      start_date = EXCLUDED.start_date,
      end_date = EXCLUDED.end_date,
      metadata_json = EXCLUDED.metadata_json,
      updated_at = EXCLUDED.updated_at`,
		[
			row.id,
			row.slug,
			row.profile_type,
			row.name,
			row.normalized_name,
			row.status,
			row.summary,
			row.start_date,
			row.end_date,
			row.metadata_json,
			row.created_at,
			row.updated_at,
		],
	);
}

export async function pgUpsertIdentifierRow(row: {
	id: string;
	profile_id: string;
	scheme: string;
	value: string;
	normalized_value: string;
	source_corpus: string | null;
}): Promise<void> {
	await pgRun(
		`INSERT INTO profiles.profile_identifiers (
      id, profile_id, scheme, value, normalized_value, source_corpus
    ) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (scheme, normalized_value, profile_id) DO UPDATE SET
      value = EXCLUDED.value,
      source_corpus = COALESCE(EXCLUDED.source_corpus, profiles.profile_identifiers.source_corpus)`,
		[row.id, row.profile_id, row.scheme, row.value, row.normalized_value, row.source_corpus],
	);
}

export async function findProfileByStrictIdentifierPg(input: {
	scheme: string;
	value: string;
	profileType?: string | null;
	excludeProfileId?: string | null;
}): Promise<{ id: string; slug: string; profile_type: string; name: string; matchReason: string } | null> {
	const scheme = String(input.scheme || '')
		.trim()
		.toLowerCase();
	const value = String(input.value || '').trim();
	if (!scheme || !value) return null;
	const excludeId = input.excludeProfileId ? String(input.excludeProfileId) : '';

	if (scheme === 'finra_crd') {
		const crd = value.replace(/\D/g, '') || value;
		const wantPerson = String(input.profileType || '') === 'person';
		const typeSql = wantPerson ? `p.profile_type = 'person'` : `p.profile_type <> 'person'`;
		const row = await pgGet<{
			id: string;
			slug: string;
			profile_type: string;
			name: string;
		}>(
			`SELECT p.id, p.slug, p.profile_type, p.name
       FROM profiles.profiles p
       LEFT JOIN profiles.profile_identifiers pi
         ON pi.profile_id = p.id AND pi.scheme = 'finra_crd'
       WHERE p.status IN ('active', 'pinned')
         AND p.id <> $1
         AND ${typeSql}
         AND (
           pi.value = $2
           OR pi.normalized_value = $2
           OR (p.metadata_json::jsonb->>'finraCrd') = $2
         )
       ORDER BY CASE WHEN p.profile_type = 'firm' THEN 0 ELSE 1 END,
                CASE WHEN p.status = 'pinned' THEN 0 ELSE 1 END
       LIMIT 1`,
			[excludeId, crd],
		);
		return row ? { ...row, matchReason: 'matching finra_crd identifier' } : null;
	}

	const normVal = value.toLowerCase().replace(/\s+/g, '');
	const row = await pgGet<{
		id: string;
		slug: string;
		profile_type: string;
		name: string;
	}>(
		`SELECT p.id, p.slug, p.profile_type, p.name
     FROM profiles.profiles p
     JOIN profiles.profile_identifiers pi ON pi.profile_id = p.id
     WHERE p.status IN ('active', 'pinned')
       AND p.id <> $1
       AND pi.scheme = $2
       AND pi.normalized_value = $3
     LIMIT 1`,
		[excludeId, scheme, normVal],
	);
	return row ? { ...row, matchReason: `matching ${scheme} identifier` } : null;
}

export async function getProfileRowPg(idOrSlug: string): Promise<Record<string, unknown> | null> {
	const key = String(idOrSlug || '').trim();
	if (!key) return null;
	const row = await pgGet(
		`SELECT * FROM profiles.profiles
     WHERE id = $1 OR slug = $1
     LIMIT 1`,
		[key],
	);
	return row || null;
}

export async function listProfilesPg(input: {
	limit?: number;
	offset?: number;
}): Promise<Array<Record<string, unknown>>> {
	const limit = Math.max(1, Math.min(100, input.limit ?? 5));
	const offset = Math.max(0, input.offset ?? 0);
	return pgAll(
		`SELECT id, slug, profile_type, name, status, updated_at
     FROM profiles.profiles
     WHERE status IN ('active', 'pinned')
     ORDER BY updated_at DESC, name ASC
     LIMIT $1 OFFSET $2`,
		[limit, offset],
	);
}

export async function countProfilesPg(): Promise<number> {
	const row = await pgGet<{ c: string }>(`SELECT COUNT(*)::text AS c FROM profiles.profiles`);
	return Number(row?.c || 0);
}

export async function searchProfilesFtsPg(q: string, limit = 20): Promise<Array<Record<string, unknown>>> {
	const query = String(q || '').trim();
	if (!query) return [];
	return withProfilesPg(async (client) => {
		const res = await client.query(
			`SELECT id, slug, profile_type, name, status,
              ts_rank(fts, plainto_tsquery('english', $1)) AS rank
       FROM profiles.profiles
       WHERE status IN ('active', 'pinned')
         AND fts @@ plainto_tsquery('english', $1)
       ORDER BY rank DESC, updated_at DESC
       LIMIT $2`,
			[query, limit],
		);
		return res.rows;
	});
}
