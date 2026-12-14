import type { DatabaseSync } from 'node:sqlite';

/**
 * SQLite settings for techno (~32 GiB RAM, large profiles.sqlite + knowledge/*.sqlite).
 * WAL + NORMAL sync; modest cache; mmap for read-heavy knowledge walks.
 * profiles.sqlite uses stronger settings in profiles/db.ts (applyProfilesDbPragmas).
 */
export function applyLocalSqlitePragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	db.exec('PRAGMA busy_timeout = 5000;');
	db.exec('PRAGMA synchronous = NORMAL;');
	db.exec('PRAGMA cache_size = -131072;'); // 128 MiB
	db.exec('PRAGMA mmap_size = 536870912;'); // 512 MiB
	db.exec('PRAGMA temp_store = MEMORY;');
	db.exec('PRAGMA wal_autocheckpoint = 2000;');
}
