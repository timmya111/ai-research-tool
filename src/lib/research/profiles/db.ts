import { DatabaseSync } from 'node:sqlite';
import { getProfilesDbPath } from '@/lib/research/profiles/paths';
import { migrateProfilesDb } from '@/lib/research/profiles/schema';
import { PROFILES_SCHEMA_VERSION } from '@/lib/research/profiles/types';
import { applyLocalSqlitePragmas } from '@/lib/research/sqlitePragmas';

const g = globalThis as typeof globalThis & {
	__researchProfilesDb?: DatabaseSync;
	__researchProfilesDbPath?: string;
	__researchProfilesMigratedVersion?: string;
};

function applyProfilesDbPragmas(db: DatabaseSync): void {
	applyLocalSqlitePragmas(db);
}

export function getProfilesDb(): DatabaseSync {
	const dbPath = getProfilesDbPath();
	if (g.__researchProfilesDb && g.__researchProfilesDbPath === dbPath) {
		if (g.__researchProfilesMigratedVersion !== PROFILES_SCHEMA_VERSION) {
			applyProfilesDbPragmas(g.__researchProfilesDb);
			migrateProfilesDb(g.__researchProfilesDb);
			g.__researchProfilesMigratedVersion = PROFILES_SCHEMA_VERSION;
		}
		return g.__researchProfilesDb;
	}
	if (g.__researchProfilesDb) {
		try {
			g.__researchProfilesDb.close();
		} catch {
			/* ignore */
		}
	}
	const db = new DatabaseSync(dbPath);
	applyProfilesDbPragmas(db);
	migrateProfilesDb(db);
	g.__researchProfilesDb = db;
	g.__researchProfilesDbPath = dbPath;
	g.__researchProfilesMigratedVersion = PROFILES_SCHEMA_VERSION;
	return db;
}

export function withProfilesTransaction<T>(fn: (db: DatabaseSync) => T): T {
	const db = getProfilesDb();
	db.exec('BEGIN IMMEDIATE;');
	try {
		const out = fn(db);
		db.exec('COMMIT;');
		return out;
	} catch (error) {
		try {
			db.exec('ROLLBACK;');
		} catch {
			/* ignore */
		}
		throw error;
	}
}
