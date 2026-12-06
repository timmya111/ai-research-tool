import type { DatabaseSync } from 'node:sqlite';

/**
 * SQLite settings for this host (~12 GiB RAM, ~7 GiB profiles + ~7 GiB knowledge).
 * mmap 0: COUNT/index walks still use the page cache; extra mmap reserved RSS
 * that previously locked the machine. Keep cache tiny and temps on disk.
 */
export function applyLocalSqlitePragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	db.exec('PRAGMA busy_timeout = 5000;');
	db.exec('PRAGMA synchronous = NORMAL;');
	db.exec('PRAGMA cache_size = -8192;'); // 8 MiB
	db.exec('PRAGMA mmap_size = 0;');
	db.exec('PRAGMA temp_store = FILE;');
}
