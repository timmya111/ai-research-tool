/**
 * Local Postgres pool for profiles_app (four schemas).
 * Redis remains CRD-cache-only; this is the relational SoR path.
 */
import pg from 'pg';

const g = globalThis as typeof globalThis & {
	__profilesPgPool?: pg.Pool;
};

export type ProfilesDbBackend = 'sqlite' | 'postgres' | 'dual';

export function getProfilesDbBackend(): ProfilesDbBackend {
	const raw = String(process.env.PROFILES_DB_BACKEND || 'sqlite')
		.trim()
		.toLowerCase();
	if (raw === 'postgres' || raw === 'pg') return 'postgres';
	if (raw === 'dual') return 'dual';
	return 'sqlite';
}

export function getProfilesDatabaseUrl(): string {
	const url = String(process.env.DATABASE_URL || '').trim();
	if (url) return url;
	return 'postgresql://profiles_app:profiles_local_dev_change_me@127.0.0.1:5432/profiles_app';
}

export function getProfilesPgPool(): pg.Pool {
	if (g.__profilesPgPool) return g.__profilesPgPool;
	const pool = new pg.Pool({
		connectionString: getProfilesDatabaseUrl(),
		max: Math.max(2, Math.min(20, Number(process.env.PROFILES_PG_POOL_MAX || 8) || 8)),
		idleTimeoutMillis: 30_000,
		connectionTimeoutMillis: 15_000,
	});
	pool.on('error', (err) => {
		console.error('[profiles-pg] pool error', err.message);
	});
	g.__profilesPgPool = pool;
	return pool;
}

export async function withProfilesPg<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
	const client = await getProfilesPgPool().connect();
	try {
		return await fn(client);
	} finally {
		client.release();
	}
}

export async function withProfilesPgTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
	return withProfilesPg(async (client) => {
		await client.query('BEGIN');
		try {
			const out = await fn(client);
			await client.query('COMMIT');
			return out;
		} catch (e) {
			try {
				await client.query('ROLLBACK');
			} catch {
				/* ignore */
			}
			throw e;
		}
	});
}

/** Record a failed dual-write shadow op for later replay. */
export async function recordPgSyncLag(input: {
	schemaName: string;
	tableName: string;
	op: string;
	payload?: unknown;
	error: unknown;
}): Promise<void> {
	try {
		const pool = getProfilesPgPool();
		await pool.query(
			`INSERT INTO staging.pg_sync_lag (schema_name, table_name, op, payload_json, error)
       VALUES ($1, $2, $3, $4, $5)`,
			[
				input.schemaName,
				input.tableName,
				input.op,
				JSON.stringify(input.payload ?? {}).slice(0, 50_000),
				String(input.error instanceof Error ? input.error.message : input.error).slice(0, 4000),
			],
		);
	} catch (e) {
		console.error('[profiles-pg] failed to record sync lag', e);
	}
}
