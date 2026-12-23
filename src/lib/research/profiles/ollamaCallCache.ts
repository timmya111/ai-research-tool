import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ollamaChat, type OllamaChatMessage } from '@/lib/research/ollama';
import { getOllamaCallCacheDbPath } from '@/lib/research/profiles/paths';

/**
 * Content-addressed idempotency for Ollama calls (server-only; `ollama.ts` is also imported
 * by client components, so the sidecar DB lives here, not there).
 *
 * Key = sha256(model + messages + tools + format + think + runner options). A hit returns the
 * stored assistant message without touching Ollama, so re-running enrichment over unchanged
 * evidence costs nothing. Only responses the caller's `accept` check approves are stored, so a
 * malformed answer is never pinned and the caller's retry/fallback path still runs.
 *
 * RESEARCH_OLLAMA_CACHE=0 disables; RESEARCH_OLLAMA_CACHE_TTL_DAYS (default 30) bounds reuse.
 */

const CACHE_KEY_VERSION = 1;

type OllamaChatOptions = Parameters<typeof ollamaChat>[0];
type OllamaChatResult = Awaited<ReturnType<typeof ollamaChat>>;

export type OllamaCacheOptions = {
	/** Short label stored with the row (e.g. `profile-synthesis`) for inventory / purges. */
	purpose: string;
	/** Store the response only when this returns true (e.g. it parsed as the expected JSON). */
	accept?: (message: OllamaChatMessage) => boolean;
	/** Skip the lookup (still stores the fresh answer). */
	bypass?: boolean;
	ttlDays?: number;
};

export type CachedOllamaChatResult = OllamaChatResult & { cached: boolean; cacheKey: string | null };

const g = globalThis as typeof globalThis & {
	__researchOllamaCacheDb?: DatabaseSync;
	__researchOllamaCacheDbPath?: string;
};

function cacheEnabled(): boolean {
	return String(process.env.RESEARCH_OLLAMA_CACHE ?? '1').trim() !== '0';
}

function defaultTtlDays(): number {
	const n = Number(process.env.RESEARCH_OLLAMA_CACHE_TTL_DAYS || 30);
	return Number.isFinite(n) && n > 0 ? n : 30;
}

function getCacheDb(): DatabaseSync {
	const dbPath = getOllamaCallCacheDbPath();
	if (g.__researchOllamaCacheDb && g.__researchOllamaCacheDbPath === dbPath) return g.__researchOllamaCacheDb;
	const db = new DatabaseSync(dbPath);
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA busy_timeout = 5000;');
	db.exec('PRAGMA synchronous = NORMAL;');
	db.exec(`CREATE TABLE IF NOT EXISTS ollama_call_cache (
		cache_key TEXT PRIMARY KEY,
		purpose TEXT NOT NULL,
		model TEXT NOT NULL,
		message_json TEXT NOT NULL,
		created_at TEXT NOT NULL,
		last_hit_at TEXT,
		hits INTEGER NOT NULL DEFAULT 0
	);`);
	db.exec('CREATE INDEX IF NOT EXISTS idx_ollama_call_cache_purpose ON ollama_call_cache(purpose, created_at);');
	g.__researchOllamaCacheDb = db;
	g.__researchOllamaCacheDbPath = dbPath;
	return db;
}

/** Sort object keys so semantically identical payloads hash identically. */
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const k of Object.keys(value as Record<string, unknown>).sort()) {
			const v = (value as Record<string, unknown>)[k];
			if (v !== undefined) out[k] = canonical(v);
		}
		return out;
	}
	return value;
}

export function ollamaCallCacheKey(options: OllamaChatOptions): string {
	const material = canonical({
		v: CACHE_KEY_VERSION,
		model: options.model ?? null,
		messages: options.messages,
		tools: options.tools ?? null,
		format: options.format ?? null,
		think: options.think ?? null,
		optionMode: options.optionMode ?? null,
		ollamaOptions: options.ollamaOptions ?? null,
		numCtx: options.numCtx ?? null,
	});
	return crypto.createHash('sha256').update(JSON.stringify(material)).digest('hex');
}

export async function ollamaChatCached(
	options: OllamaChatOptions,
	cache: OllamaCacheOptions,
): Promise<CachedOllamaChatResult> {
	if (!cacheEnabled()) return { ...(await ollamaChat(options)), cached: false, cacheKey: null };

	const key = ollamaCallCacheKey(options);
	const ttlMs = (cache.ttlDays ?? defaultTtlDays()) * 86_400_000;
	let db: DatabaseSync | null = null;
	try {
		db = getCacheDb();
	} catch {
		db = null;
	}

	if (db && !cache.bypass) {
		try {
			const row = db
				.prepare('SELECT message_json, created_at FROM ollama_call_cache WHERE cache_key = ?')
				.get(key) as { message_json?: string; created_at?: string } | undefined;
			if (row?.message_json && Date.now() - Date.parse(String(row.created_at)) <= ttlMs) {
				const message = JSON.parse(row.message_json) as OllamaChatMessage;
				db.prepare('UPDATE ollama_call_cache SET hits = hits + 1, last_hit_at = ? WHERE cache_key = ?').run(
					new Date().toISOString(),
					key,
				);
				return {
					message,
					raw: { cached: true },
					stats: {} as OllamaChatResult['stats'],
					cached: true,
					cacheKey: key,
				};
			}
		} catch {
			/* cache is best-effort */
		}
	}

	const result = await ollamaChat(options);
	if (db && (!cache.accept || cache.accept(result.message))) {
		try {
			db.prepare(
				`INSERT INTO ollama_call_cache (cache_key, purpose, model, message_json, created_at, hits)
				 VALUES (?, ?, ?, ?, ?, 0)
				 ON CONFLICT(cache_key) DO UPDATE SET message_json = excluded.message_json, created_at = excluded.created_at`,
			).run(key, cache.purpose, String(options.model || ''), JSON.stringify(result.message), new Date().toISOString());
		} catch {
			/* cache is best-effort */
		}
	}
	return { ...result, cached: false, cacheKey: key };
}

/** True when the assistant text parses as a JSON object (after stripping ``` fences). */
export function messageParsesAsJsonObject(message: OllamaChatMessage): boolean {
	let raw = String(message.content || '').trim();
	if (/^```/.test(raw)) raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
	try {
		const parsed = JSON.parse(raw) as unknown;
		return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
	} catch {
		return false;
	}
}
