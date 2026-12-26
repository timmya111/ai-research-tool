/**
 * Dual-write / shadow sync: after SQLite mutations, push the touched profile
 * (and related identifier rows) into local Postgres when
 * PROFILES_DB_BACKEND=dual|postgres.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfilesDbBackend } from '@/lib/research/profiles/pgPool';
import {
	pgUpsertIdentifierRow,
	pgUpsertProfileRow,
	shadowPgWrite,
} from '@/lib/research/profiles/profilesSql';

function shouldShadow(): boolean {
	const b = getProfilesDbBackend();
	return b === 'dual' || b === 'postgres';
}

/** Copy one profile + identifiers from SQLite → Postgres (async, best-effort). */
export async function syncProfileRowToPostgres(
	profileId: string,
	dbOverride?: DatabaseSync,
): Promise<void> {
	const db = dbOverride ?? getProfilesDb();
	const row = db.prepare(`SELECT * FROM profiles WHERE id = ?`).get(profileId) as
		| Record<string, unknown>
		| undefined;
	if (!row) return;
	await pgUpsertProfileRow({
		id: String(row.id),
		slug: String(row.slug),
		profile_type: String(row.profile_type),
		name: String(row.name),
		normalized_name: String(row.normalized_name),
		status: String(row.status || 'active'),
		summary: String(row.summary || ''),
		start_date: row.start_date == null ? null : String(row.start_date),
		end_date: row.end_date == null ? null : String(row.end_date),
		metadata_json: String(row.metadata_json || '{}'),
		created_at: String(row.created_at),
		updated_at: String(row.updated_at),
	});
	const idents = db
		.prepare(
			`SELECT id, profile_id, scheme, value, normalized_value, source_corpus
       FROM profile_identifiers WHERE profile_id = ?`,
		)
		.all(profileId) as Array<Record<string, unknown>>;
	for (const ident of idents) {
		await pgUpsertIdentifierRow({
			id: String(ident.id),
			profile_id: String(ident.profile_id),
			scheme: String(ident.scheme),
			value: String(ident.value),
			normalized_value: String(ident.normalized_value),
			source_corpus: ident.source_corpus == null ? null : String(ident.source_corpus),
		});
	}
}

/** Fire-and-forget shadow after a successful SQLite profile mutation. */
export function scheduleProfileShadowSync(profileId: string, dbOverride?: DatabaseSync): void {
	if (!shouldShadow()) return;
	const id = String(profileId || '').trim();
	if (!id) return;
	shadowPgWrite({
		schemaName: 'profiles',
		tableName: 'profiles',
		op: 'shadow_sync',
		payload: { profileId: id },
		run: () => syncProfileRowToPostgres(id, dbOverride),
	});
}
