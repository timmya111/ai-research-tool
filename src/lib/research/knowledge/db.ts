import { DatabaseSync } from 'node:sqlite';
import { ensureKnowledgeDir, getKnowledgeSqlitePath } from '@/lib/research/knowledge/paths';
import { migrate } from '@/lib/research/knowledge/schema';
import { applyLocalSqlitePragmas } from '@/lib/research/sqlitePragmas';

type GlobalWithDb = typeof globalThis & {
	__researchKnowledgeDb?: DatabaseSync;
};

/** Apply host-safe SQLite pragmas (small mmap/cache; see sqlitePragmas.ts). */
export function applyKnowledgeDbPragmas(db: DatabaseSync): void {
	applyLocalSqlitePragmas(db);
}

/**
 * Process-global DatabaseSync singleton (HMR-safe via globalThis).
 * Single-process writers only. Embeds must happen outside write transactions.
 */
export function getKnowledgeDb(): DatabaseSync {
	const g = globalThis as GlobalWithDb;
	if (g.__researchKnowledgeDb) return g.__researchKnowledgeDb;

	ensureKnowledgeDir();
	const file = getKnowledgeSqlitePath();
	const db = new DatabaseSync(file);
	applyKnowledgeDbPragmas(db);
	migrate(db);
	g.__researchKnowledgeDb = db;
	return db;
}

/** Run work inside an explicit transaction. Do not await embeds inside `fn`. */
export function withKnowledgeTransaction<T>(fn: (db: DatabaseSync) => T): T {
	const db = getKnowledgeDb();
	db.exec('BEGIN');
	try {
		const result = fn(db);
		db.exec('COMMIT');
		return result;
	} catch (error) {
		try {
			db.exec('ROLLBACK');
		} catch {
			/* ignore */
		}
		throw error;
	}
}

/** Test helper: close and clear singleton (e.g. after smoke against temp dir). */
export function closeKnowledgeDbForTests(): void {
	const g = globalThis as GlobalWithDb;
	const db = g.__researchKnowledgeDb;
	if (!db) return;
	try {
		db.close();
	} catch {
		/* ignore */
	}
	delete g.__researchKnowledgeDb;
}
