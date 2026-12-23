import { DatabaseSync } from 'node:sqlite';
import { getProfilesDbPath } from '@/lib/research/profiles/paths';
import { migrateProfilesDb } from '@/lib/research/profiles/schema';
import { instrumentSlowQueries } from '@/lib/research/profiles/slowQueryLog';
import { PROFILES_SCHEMA_VERSION } from '@/lib/research/profiles/types';

const g = globalThis as typeof globalThis & {
	__researchProfilesDb?: DatabaseSync;
	__researchProfilesDbPath?: string;
	__researchProfilesMigratedVersion?: string;
};

function applyProfilesDbPragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	// Bulk deed associate + next-server can contend; 120s avoids spurious lock failures.
	const busyMs = Math.max(5_000, Number(process.env.PROFILES_BUSY_TIMEOUT_MS || 120_000) || 120_000);
	db.exec(`PRAGMA busy_timeout = ${busyMs};`);
	db.exec('PRAGMA synchronous = NORMAL;');
	db.exec('PRAGMA cache_size = -262144;');
	db.exec('PRAGMA mmap_size = 2147483648;');
	db.exec('PRAGMA temp_store = MEMORY;');
	db.exec('PRAGMA wal_autocheckpoint = 2000;');
}

export function getProfilesDb(): DatabaseSync {
	const dbPath = getProfilesDbPath();
	if (g.__researchProfilesDb && g.__researchProfilesDbPath === dbPath) {
		if (g.__researchProfilesMigratedVersion !== PROFILES_SCHEMA_VERSION) {
			applyProfilesDbPragmas(g.__researchProfilesDb);
			migrateProfilesDb(g.__researchProfilesDb);
			g.__researchProfilesMigratedVersion = PROFILES_SCHEMA_VERSION;
		}
		instrumentSlowQueries(g.__researchProfilesDb, dbPath);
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
	instrumentSlowQueries(db, dbPath);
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
