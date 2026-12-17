import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { getProfilesDbPath } from '@/lib/research/profiles/paths';
import {
	ensureRealEstateLawDirs,
	getRealEstateLawDbPath,
} from '@/lib/research/realEstateLaw/paths';

const g = globalThis as typeof globalThis & {
	__researchRealEstateLawDb?: DatabaseSync;
	__researchRealEstateLawDbPath?: string;
};

function applyPragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	db.exec('PRAGMA busy_timeout = 30000;');
	db.exec('PRAGMA synchronous = NORMAL;');
}

/**
 * Open (or reuse) the real-estate law sidecar SQLite DB.
 * Does not migrate profiles.sqlite — schema is applied via scripts/init-real-estate-law-sidecar.mjs.
 */
export function getRealEstateLawDb(): DatabaseSync {
	ensureRealEstateLawDirs();
	const dbPath = getRealEstateLawDbPath();
	if (g.__researchRealEstateLawDb && g.__researchRealEstateLawDbPath === dbPath) {
		return g.__researchRealEstateLawDb;
	}
	if (g.__researchRealEstateLawDb) {
		try {
			g.__researchRealEstateLawDb.close();
		} catch {
			/* ignore */
		}
	}
	const db = new DatabaseSync(dbPath);
	applyPragmas(db);
	g.__researchRealEstateLawDb = db;
	g.__researchRealEstateLawDbPath = dbPath;
	return db;
}

/**
 * ATTACH profiles.sqlite as `profiles` for entity_slug joins.
 * Caller must DETACH when done if using a short-lived connection.
 */
export function attachProfilesToRealEstateLawDb(
	db: DatabaseSync = getRealEstateLawDb(),
	alias = 'profiles',
): { ok: true; profilesPath: string; alias: string } | { ok: false; error: string } {
	const profilesPath = getProfilesDbPath();
	if (!fs.existsSync(profilesPath)) {
		return { ok: false, error: `profiles DB missing: ${profilesPath}` };
	}
	// Escape single quotes in path for SQL literal
	const lit = profilesPath.replace(/'/g, "''");
	try {
		db.exec(`ATTACH DATABASE '${lit}' AS ${alias}`);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		// Already attached is fine
		if (!/already in use/i.test(msg)) {
			return { ok: false, error: msg };
		}
	}
	return { ok: true, profilesPath, alias };
}

export function detachProfilesFromRealEstateLawDb(
	db: DatabaseSync = getRealEstateLawDb(),
	alias = 'profiles',
): void {
	try {
		db.exec(`DETACH DATABASE ${alias}`);
	} catch {
		/* ignore */
	}
}

/** Edges for a parcel with optional resolved profile name/type from ATTACHed profiles DB. */
export function listParcelEdgesWithProfiles(parcelId: string): Array<{
	edge_id: string;
	role_type: string;
	entity_slug: string | null;
	profile_name: string | null;
	profile_type: string | null;
	instrument_id: string | null;
	authority_id: string | null;
	confidence: number;
	notes: string | null;
}> {
	const db = getRealEstateLawDb();
	const attached = attachProfilesToRealEstateLawDb(db);
	if (!attached.ok) {
		return db
			.prepare(
				`SELECT edge_id, role_type, entity_slug, NULL AS profile_name, NULL AS profile_type,
            instrument_id, authority_id, confidence, notes
     FROM re_legal_edge WHERE parcel_id = ? ORDER BY role_type, edge_id`,
			)
			.all(parcelId) as ReturnType<typeof listParcelEdgesWithProfiles>;
	}
	try {
		return db
			.prepare(
				`SELECT e.edge_id, e.role_type, e.entity_slug,
            p.name AS profile_name, p.profile_type AS profile_type,
            e.instrument_id, e.authority_id, e.confidence, e.notes
     FROM re_legal_edge e
     LEFT JOIN profiles.profiles p ON p.slug = e.entity_slug
     WHERE e.parcel_id = ?
     ORDER BY e.role_type, e.edge_id`,
			)
			.all(parcelId) as ReturnType<typeof listParcelEdgesWithProfiles>;
	} finally {
		detachProfilesFromRealEstateLawDb(db);
	}
}

/** Active encumbrance-like instruments for a parcel, ordered by priority_rank. */
export function listParcelPriorityStack(parcelId: string) {
	const db = getRealEstateLawDb();
	return db
		.prepare(
			`SELECT i.instrument_id, i.instrument_type, i.okcr_type_code, i.filing_date,
            i.priority_rank, i.status, i.instrument_num, i.book_page
     FROM re_instrument i
     JOIN re_legal_edge e ON e.instrument_id = i.instrument_id
     WHERE e.parcel_id = ?
       AND i.instrument_type IN (
         'mortgage','deed_of_trust','tax_lien','mechanics_lien','judgment_lien','hoa_lien','lis_pendens'
       )
       AND IFNULL(i.status, 'active') IN ('active','litigated','unknown')
     GROUP BY i.instrument_id
     ORDER BY CASE WHEN i.priority_rank IS NULL THEN 9999 ELSE i.priority_rank END ASC,
              i.filing_date ASC`,
		)
		.all(parcelId);
}

export function listAuthoritiesByLayer(layer: string) {
	const db = getRealEstateLawDb();
	return db
		.prepare(
			`SELECT authority_id, domain, jurisdiction, citation, title, summary, source_url, layer
     FROM law_authority WHERE layer = ? ORDER BY citation`,
		)
		.all(layer);
}
