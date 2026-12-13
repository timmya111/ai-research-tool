import { getOllamaBaseUrl } from '@/lib/research/ollama';
import { DEFAULT_EMBED_MODEL, EXPECTED_EMBED_DIMS } from '@/lib/research/knowledge/types';

export { DEFAULT_EMBED_MODEL, EXPECTED_EMBED_DIMS };

/** Correct for sliced Float32Array views — not Buffer.from(arr.buffer) alone. */
export function packEmbedding(arr: Float32Array): Buffer {
	return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

export function unpackEmbedding(buf: Buffer, dims = EXPECTED_EMBED_DIMS): Float32Array {
	if (buf.byteLength !== dims * 4) {
		throw new Error(`embedding blob size ${buf.byteLength} != ${dims * 4}`);
	}
	return new Float32Array(buf.buffer, buf.byteOffset, dims);
}

export function l2Normalize(v: Float32Array): Float32Array {
	let s = 0;
	for (let i = 0; i < v.length; i++) s += v[i] * v[i];
	const n = Math.sqrt(s) || 1;
	const out = new Float32Array(v.length);
	for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
	return out;
}

/** Cosine similarity for already L2-normalized vectors equals dot product. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
	const n = Math.min(a.length, b.length);
	let dot = 0;
	for (let i = 0; i < n; i++) dot += a[i] * b[i];
	return dot;
}

function normalizeEmbedVector(arr: unknown): Float32Array {
	if (!Array.isArray(arr) || arr.length !== EXPECTED_EMBED_DIMS) {
		throw new Error(
			`expected ${EXPECTED_EMBED_DIMS}-d embedding, got ${Array.isArray(arr) ? arr.length : typeof arr}`,
		);
	}
	return l2Normalize(Float32Array.from(arr as number[]));
}

async function ollamaLegacyEmbedSingle(prompt: string, model: string, baseUrl: string): Promise<Float32Array> {
	const res = await fetch(`${baseUrl}/api/embeddings`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ model, prompt }),
		cache: 'no-store',
	});
	if (!res.ok) throw new Error(`ollama embeddings HTTP ${res.status}`);
	const data = (await res.json()) as { embedding?: unknown };
	return normalizeEmbedVector(data?.embedding);
}

const QUERY_EMBED_CACHE_MAX = 256;
const gEmbed = globalThis as typeof globalThis & {
	__researchEmbedCache?: Map<string, Float32Array>;
};
function getEmbedCache(): Map<string, Float32Array> {
	if (!gEmbed.__researchEmbedCache) gEmbed.__researchEmbedCache = new Map();
	return gEmbed.__researchEmbedCache;
}

function getEmbedKeepAlive(): string | number {
	const raw = String(process.env.RESEARCH_EMBED_KEEP_ALIVE || '').trim();
	if (raw === '-1') return -1;
	if (raw) return raw;
	// Prefer pinned embed when core warm used -1; otherwise match chat keep_alive (default 2h).
	return String(process.env.RESEARCH_OLLAMA_KEEP_ALIVE || '2h').trim() || '2h';
}

/**
 * Batch embed inputs via Ollama's modern `POST /api/embed` endpoint (`input: string[]`),
 * falling back to legacy `POST /api/embeddings` if an older Ollama server returns 404.
 */
async function ollamaEmbedBatch(
	inputs: string[],
	model = process.env.RESEARCH_EMBED_MODEL || DEFAULT_EMBED_MODEL,
): Promise<Float32Array[]> {
	if (!inputs.length) return [];
	const baseUrl = getOllamaBaseUrl();
	const res = await fetch(`${baseUrl}/api/embed`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model,
			input: inputs.length === 1 ? inputs[0] : inputs,
			keep_alive: getEmbedKeepAlive(),
		}),
		cache: 'no-store',
	});
	if (res.status === 404) {
		const fallback: Float32Array[] = [];
		for (const item of inputs) fallback.push(await ollamaLegacyEmbedSingle(item, model, baseUrl));
		return fallback;
	}
	if (!res.ok) throw new Error(`ollama embed HTTP ${res.status}`);
	const data = (await res.json()) as { embeddings?: unknown };
	if (!Array.isArray(data?.embeddings) || data.embeddings.length !== inputs.length) {
		throw new Error(
			`ollama embed returned ${Array.isArray(data?.embeddings) ? data.embeddings.length : typeof data?.embeddings} vectors for ${inputs.length} inputs`,
		);
	}
	return data.embeddings.map((vec) => normalizeEmbedVector(vec));
}

export async function ollamaEmbed(
	prompt: string,
	model = process.env.RESEARCH_EMBED_MODEL || DEFAULT_EMBED_MODEL,
): Promise<Float32Array> {
	const cacheKey = `${model}::${prompt}`;
	const cache = getEmbedCache();
	const hit = cache.get(cacheKey);
	if (hit) {
		// Refresh LRU position
		cache.delete(cacheKey);
		cache.set(cacheKey, hit);
		return hit;
	}
	const [vec] = await ollamaEmbedBatch([prompt], model);
	if (!vec) throw new Error('ollama embed returned empty result');
	if (cache.size >= QUERY_EMBED_CACHE_MAX) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(cacheKey, vec);
	return vec;
}

export async function embedMany(
	texts: string[],
	options: { concurrency?: number; batchSize?: number; model?: string } = {},
): Promise<Float32Array[]> {
	if (!texts.length) return [];
	const envBatch = Number(process.env.RESEARCH_EMBED_BATCH_SIZE);
	const batchSize = Math.max(
		1,
		Math.min(64, options.batchSize ?? (Number.isFinite(envBatch) && envBatch > 0 ? Math.floor(envBatch) : 32)),
	);
	const fromEnv = Number(process.env.RESEARCH_EMBED_CONCURRENCY);
	const concurrency = Math.max(
		1,
		Math.min(4, options.concurrency ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? Math.floor(fromEnv) : 2)),
	);

	const batches: Array<{ start: number; items: string[] }> = [];
	for (let i = 0; i < texts.length; i += batchSize) {
		batches.push({ start: i, items: texts.slice(i, i + batchSize) });
	}

	const out: Float32Array[] = new Array(texts.length);
	let next = 0;

	async function worker() {
		while (next < batches.length) {
			const b = batches[next++]!;
			try {
				const vecs = await ollamaEmbedBatch(b.items, options.model);
				for (let j = 0; j < vecs.length; j++) out[b.start + j] = vecs[j]!;
			} catch {
				// Graceful per-item fallback if a single malformed/oversized chunk breaks the batch
				for (let j = 0; j < b.items.length; j++) {
					out[b.start + j] = await ollamaEmbed(b.items[j]!, options.model);
				}
			}
		}
	}

	const workers = Array.from({ length: Math.min(concurrency, batches.length) }, () => worker());
	await Promise.all(workers);
	return out;
}
