// NOTE: Do not statically import ollamaActivityStore here — ResearchClient (client
// component) imports constants/helpers from this module, and the store uses node:fs.

export const DEFAULT_RESEARCH_MODEL = 'ornith:latest';
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

/**
 * Ordered picker / auto-route preferences for dual-GPU ~21.9 GB
 * (RTX 5060 Ti 16 GB eGPU CUDA0 + RTX 3060 Laptop 6 GB CUDA1).
 *
 * Routing table (see also `.data/ollama/STACK.md`):
 * - Default chat/tools: ornith:latest (~3.4 GB) on 5060 Ti
 * - Vision/OCR: qwen3-vl:8b (~6.2 GB) co-resident; glm-ocr for noisy scans
 * - Heavy reason: deepseek-r1:14b / phi4-reasoning (~9 GB) on 5060 Ti;
 *   qwen3.8:27b (vision+thinking, ~18 GB) when both GPUs free
 * - Image gen: ComfyUI :8188 (not Ollama); related images via find_related_images tool
 * - Decision / entity-match: nemotron-3.5-decision:8b (~8 GB, single-pass yes/no)
 * - Embeddings: nomic-embed-text (~0.3 GB)
 * - Avoid ≥17 GB tags on this host (Thunderbolt split / Warm Core eviction)
 *
 * DEFAULT_RESEARCH_MODEL should stay near the top of PREFERRED_TOOLS_MODELS.
 * Vision/OCR tags stay out of chat lists (see orchestrator NON_CHAT_MODEL_RE).
 */
export const PREFERRED_CHAT_MODELS: readonly string[] = [
	'ornith:latest',
	'qwen3.5:9b',
	'qwen2.5:7b',
	'granite4.2:8b',
	'deepseek-r1:14b',
	'phi4-reasoning:latest',
	'phi4-reasoning:14b',
	'qwen3.8:27b',
	'qwen3.8:latest',
	'lfm2.5:8b',
	'mimo-v2.6:9b',
	'qwen2.5:14b',
	'llama3.1:8b',
	'bonsai-2:latest',
	'qwen3.6:latest',
	'llama3.2:latest',
];

/** Fast/reliable tool-calling workers (GPU-resident when possible). */
export const PREFERRED_TOOLS_MODELS: readonly string[] = [
	'ornith:latest',
	'qwen3.5:9b',
	'qwen2.5:7b',
	'granite4.2:8b',
	'lfm2.5:8b',
	'mimo-v2.6:9b',
	'bonsai-2:latest',
	'llama3.1:8b',
	'qwen3.6:latest',
	'llama3.2:latest',
];

/**
 * Heavier reason / merge / critique workers.
 * Prefer 14B on the 5060 Ti alone (no Thunderbolt split); 27B/MoE need both GPUs
 * and typically unload ornith (OLLAMA_MAX_LOADED_MODELS=1 or auto-evict).
 */
export const PREFERRED_REASON_MODELS: readonly string[] = [
	'deepseek-r1:14b',
	'phi4-reasoning:latest',
	'phi4-reasoning:14b',
	'qwen3.8:27b',
	'qwen3.8:latest',
	'qwen2.5:14b',
	'qwen3.5:9b',
	'ornith:latest',
	'qwen3.6:latest',
	'qwen2.5:7b',
];

/**
 * Cheap planner / router — prefer tiny/fast models; avoid loading a 9B+ just to pick a route.
 * When RESEARCH_PLANNER=1 and a MoE flash planner is installed, orchestrator may still
 * use PREFERRED_REASON_MODELS for the reason worker.
 */
export const PREFERRED_ROUTER_MODELS: readonly string[] = [
	'lfm3:latest',
	'bonsai-2:latest',
	'llama3.2:latest',
	'ornith:latest',
	'qwen2.5:7b',
	'qwen3.5:9b',
	'qwen3.6:latest',
];

/** Vision / document OCR workers (used by ollamaVision; not chat auto-route). */
export const PREFERRED_VISION_OCR_MODELS: readonly string[] = [
	'qwen3-vl:8b',
	'glm-ocr:latest',
	'granite3.2-vision:latest',
	'qwen3-vl:latest',
	'bonsai-2:latest',
];

/** Optional post-answer fact-check specialist (not a general chat model). */
export const PREFERRED_FACTCHECK_MODELS: readonly string[] = ['bespoke-minicheck:7b'];

/**
 * Optional local decision models usable with Ollama `/v1/systemone` (TypeSafe Jev API).
 * Chart Studio Stage-1 gate (16 GB eGPU): nimble-v3 typed classification → tev1 batch
 * prefilter → nemotron-3.5-decision. Custom SYSTEM tag `nimble-chart-studio` wins when present.
 * Skip 100B+ (mistral-5-flash / nemotron-3.5-super / ornith-1.5:122b) on this VRAM budget.
 */
export const PREFERRED_DECISION_MODELS: readonly string[] = [
	'nimble-chart-studio:latest',
	'nimble-v3:latest',
	'nimble:latest',
	'tev1:latest',
	'nemotron-3.5-decision:8b',
	'nemotron-3.5-decision:latest',
	'autotrust-jev:9b',
	'autotrust-jev:latest',
	'clef-flash:latest',
	'd3:latest',
];

/**
 * Stage-2 nuance escalate when create-gate returns NEEDS_REVIEW / low confidence.
 * Prefer fast MoE (3B active) then Qwen 27B tier; keep ornith/qwen3.5 as warm-core fallbacks.
 */
export const PREFERRED_NUANCE_MODELS: readonly string[] = [
	'laguna-xs-2.1:latest',
	'laguna-xs-2.1',
	'nemotron-3.5-lightning:latest',
	'nemotron-3.5-lightning',
	'qwen3.8:27b',
	'qwen3.8:latest',
	'qwen3.6:latest',
	'qwen3.5:9b',
	'ornith:latest',
];

/**
 * Resolve a planner-emitted model name against installed tags.
 * Accepts exact match, missing `:latest`, or same base name (e.g. `nemotron-3.5-lightning` → `…:latest`).
 */
export function resolveInstalledModel(
	requested: string | null | undefined,
	installed: readonly string[],
): string | null {
	const raw = String(requested || '').trim();
	if (!raw || !installed?.length) return null;
	if (installed.includes(raw)) return raw;
	const lower = raw.toLowerCase();
	const exactCi = installed.find((m) => m.toLowerCase() === lower);
	if (exactCi) return exactCi;
	if (!raw.includes(':')) {
		const withLatest = installed.find((m) => m.toLowerCase() === `${lower}:latest`);
		if (withLatest) return withLatest;
	}
	const base = lower.split(':')[0] || lower;
	const sameBase = installed.filter((m) => (m.toLowerCase().split(':')[0] || '') === base);
	if (sameBase.length === 1) return sameBase[0]!;
	const preferLatest = sameBase.find((m) => m.toLowerCase().endsWith(':latest'));
	if (preferLatest) return preferLatest;
	return sameBase[0] || null;
}

export type OllamaChatMessage = {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string;
	/** Present on thinking models when the final `content` channel is empty. */
	thinking?: string;
	tool_calls?: OllamaToolCall[];
	tool_name?: string;
};

/**
 * Default context window for chat+tools.
 * 16384 fits 7B–9B models + KV cache on 16GB VRAM (RTX 5060 Ti) without CPU layer spill;
 * override via RESEARCH_OLLAMA_NUM_CTX when a fixed window is required.
 *
 * Prefer {@link resolveOllamaNumCtx} so tool/profile rounds stay on 8192 and only
 * RAG/history-heavy turns allocate the full 16k KV buffer (stable runner options).
 */
export const DEFAULT_OLLAMA_NUM_CTX = 16384;
export const OLLAMA_NUM_CTX_FAST = 8192;
export const OLLAMA_NUM_CTX_HEAVY = 16384;

/** Core stack pinned at boot / Warm Core (fits RTX 5060 Ti 16GB with headroom). */
export const OLLAMA_CORE_CHAT_MODEL = 'ornith:latest';
export const OLLAMA_CORE_EMBED_MODEL = 'nomic-embed-text';

export function getOllamaNumCtx(): number {
	const n = Number(process.env.RESEARCH_OLLAMA_NUM_CTX || DEFAULT_OLLAMA_NUM_CTX);
	if (!Number.isFinite(n)) return DEFAULT_OLLAMA_NUM_CTX;
	return Math.max(2048, Math.min(131_072, Math.floor(n)));
}

/**
 * Two fixed context tiers so Ollama does not reload the runner when options flip.
 * Heavy (16384) only when history/RAG pressure exceeds ~6k tokens (~24k chars).
 */
export function resolveOllamaNumCtx(options?: {
	historyChars?: number;
	ragChars?: number;
	preferHeavy?: boolean;
}): number {
	const forced = Number(process.env.RESEARCH_OLLAMA_NUM_CTX);
	if (Number.isFinite(forced) && forced > 0) {
		return Math.max(2048, Math.min(131_072, Math.floor(forced)));
	}
	if (options?.preferHeavy) return OLLAMA_NUM_CTX_HEAVY;
	const pressure =
		Math.max(0, Number(options?.historyChars) || 0) + Math.max(0, Number(options?.ragChars) || 0);
	return pressure >= 24_000 ? OLLAMA_NUM_CTX_HEAVY : OLLAMA_NUM_CTX_FAST;
}

/** App-level keep_alive (request body). Default 2h — boot preload uses -1 for core models. */
export function getOllamaKeepAlive(): string {
	return String(process.env.RESEARCH_OLLAMA_KEEP_ALIVE || '2h').trim() || '2h';
}

/**
 * Chat option presets for local models that otherwise stop early (RLHF brevity).
 * - `tool`: tool-routing / short tool-call turns (bounded predict)
 * - `synthesis`: long structured prose (trees, audits, timelines) — uncapped predict
 * - `extract`: JSON / short extraction (low temperature)
 *
 * Env overrides (optional): RESEARCH_OLLAMA_NUM_PREDICT, RESEARCH_OLLAMA_TEMPERATURE,
 * RESEARCH_OLLAMA_REPEAT_PENALTY, RESEARCH_OLLAMA_MIN_P — apply to all modes when set.
 */
export type OllamaChatOptionMode = 'tool' | 'synthesis' | 'extract';

/** Optional dedicated extract tag (e.g. raw-extractor:latest from Modelfile.raw-extractor). */
export function resolveOllamaModelForMode(
	optionMode: OllamaChatOptionMode | undefined,
	explicit?: string | null,
): string {
	if (explicit && String(explicit).trim()) return String(explicit).trim();
	if ((optionMode || 'tool') === 'extract') {
		const extractTag = String(process.env.RESEARCH_EXTRACT_MODEL || '').trim();
		if (extractTag) return extractTag;
	}
	return DEFAULT_RESEARCH_MODEL;
}

function envNum(name: string): number | null {
	const raw = String(process.env[name] || '').trim();
	if (!raw) return null;
	const n = Number(raw);
	return Number.isFinite(n) ? n : null;
}

export function getOllamaRunnerOptions(mode: OllamaChatOptionMode = 'tool'): Record<string, unknown> {
	const envPredict = envNum('RESEARCH_OLLAMA_NUM_PREDICT');
	const envTemp = envNum('RESEARCH_OLLAMA_TEMPERATURE');
	const envRepeat = envNum('RESEARCH_OLLAMA_REPEAT_PENALTY');
	const envMinP = envNum('RESEARCH_OLLAMA_MIN_P');

	const base: Record<string, unknown> =
		mode === 'synthesis'
			? {
					// -1 = no artificial output cap (up to num_ctx). Avoid wrapper defaults of 512/1024.
					num_predict: -1,
					temperature: 0.35,
					// Moderate: high repeat_penalty kills markdown tables / CRD # / OWNED_BY reuse.
					repeat_penalty: 1.08,
					min_p: 0.05,
				}
			: mode === 'extract'
				? {
						num_predict: 2048,
						// Hard grounding: 0.0 reduces invented URLs / unrelated entity drift.
						temperature: 0.0,
						repeat_penalty: 1.1,
						min_p: 0.05,
					}
				: {
						// Tool rounds also leave predict uncapped so a final prose answer in the
						// same turn is not cut at 512/1024; stream path aborts on repetition loops.
						num_predict: -1,
						temperature: 0.2,
						repeat_penalty: 1.08,
						min_p: 0.05,
					};

	if (envPredict != null) base.num_predict = envPredict === 0 ? -1 : Math.trunc(envPredict);
	if (envTemp != null) base.temperature = Math.max(0, Math.min(2, envTemp));
	if (envRepeat != null) base.repeat_penalty = Math.max(0.5, Math.min(2, envRepeat));
	if (envMinP != null) base.min_p = Math.max(0, Math.min(1, envMinP));
	return base;
}

/**
 * Detect degeneration loops when `num_predict: -1` (same ~80-char window repeating).
 * Returns true when `window` chars appear `repeats` times consecutively near the end.
 */
export function detectDegenerateRepetition(
	text: string,
	opts?: { window?: number; repeats?: number },
): boolean {
	const window = Math.max(24, Math.min(200, opts?.window ?? 80));
	const repeats = Math.max(3, Math.min(12, opts?.repeats ?? 4));
	const s = String(text || '');
	if (s.length < window * repeats) return false;
	const needle = s.slice(-window);
	if (!needle.trim()) return false;
	let count = 0;
	let idx = s.length;
	while (count < repeats) {
		const start = idx - window;
		if (start < 0) break;
		if (s.slice(start, idx) !== needle) break;
		count += 1;
		idx = start;
	}
	return count >= repeats;
}

export type OllamaPreloadResult = {
	ok: boolean;
	model: string;
	error?: string;
	loadDurationMs?: number;
};

/**
 * Fire-and-forget disk→VRAM touch via `/api/generate` (chat) or `/api/embeddings` (embed).
 * Use at request start so weight load overlaps SQLite/Redis/RAG I/O.
 */
export async function preloadOllamaModel(
	model: string,
	options?: {
		baseUrl?: string;
		keepAlive?: string | number;
		/** When true, use embeddings endpoint (nomic-embed-text). */
		embed?: boolean;
		timeoutMs?: number;
	},
): Promise<OllamaPreloadResult> {
	const name = String(model || '').trim();
	if (!name) return { ok: false, model: '', error: 'model required' };
	const baseUrl = options?.baseUrl || getOllamaBaseUrl();
	const keepAlive = options?.keepAlive !== undefined ? options.keepAlive : getOllamaKeepAlive();
	const timeoutMs = Math.max(5_000, Math.min(600_000, options?.timeoutMs ?? 180_000));
	const embed =
		options?.embed === true ||
		/^nomic-embed/i.test(name) ||
		/embed/i.test(name.split(':')[0] || '');
	try {
		const started = Date.now();
		const res = await fetch(embed ? `${baseUrl}/api/embeddings` : `${baseUrl}/api/generate`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(
				embed
					? { model: name, prompt: 'warmup', keep_alive: keepAlive }
					: {
							model: name,
							prompt: '',
							stream: false,
							keep_alive: keepAlive,
							options: { num_predict: 0, num_ctx: OLLAMA_NUM_CTX_FAST },
						},
			),
			cache: 'no-store',
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			return { ok: false, model: name, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
		}
		const raw = (await res.json().catch(() => null)) as { load_duration?: number } | null;
		const loadDurationMs =
			raw && typeof raw.load_duration === 'number' ? Math.round(raw.load_duration / 1e6) : Date.now() - started;
		return { ok: true, model: name, loadDurationMs };
	} catch (err: unknown) {
		return { ok: false, model: name, error: err instanceof Error ? err.message : String(err) };
	}
}

/** Pin ornith + nomic-embed-text with keep_alive -1 (until explicit flush / daemon restart). */
export async function warmCoreOllamaStack(options?: {
	baseUrl?: string;
	chatModel?: string;
	embedModel?: string;
}): Promise<{ ok: boolean; results: OllamaPreloadResult[] }> {
	const chatModel =
		String(options?.chatModel || process.env.RESEARCH_WARM_CHAT_MODEL || OLLAMA_CORE_CHAT_MODEL).trim() ||
		OLLAMA_CORE_CHAT_MODEL;
	const embedModel =
		String(options?.embedModel || process.env.RESEARCH_EMBED_MODEL || OLLAMA_CORE_EMBED_MODEL).trim() ||
		OLLAMA_CORE_EMBED_MODEL;
	const baseUrl = options?.baseUrl;
	const results = await Promise.all([
		preloadOllamaModel(chatModel, { baseUrl, keepAlive: -1, embed: false }),
		preloadOllamaModel(embedModel, { baseUrl, keepAlive: -1, embed: true }),
	]);
	return { ok: results.every((r) => r.ok), results };
}

/** Unload every resident model (`keep_alive: 0`). */
export async function flushOllamaVram(options?: {
	baseUrl?: string;
}): Promise<{ ok: boolean; flushed: string[]; errors: string[] }> {
	const baseUrl = options?.baseUrl || getOllamaBaseUrl();
	const flushed: string[] = [];
	const errors: string[] = [];
	try {
		const ps = await fetch(`${baseUrl}/api/ps`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
		if (!ps.ok) return { ok: false, flushed, errors: [`/api/ps HTTP ${ps.status}`] };
		const data = (await ps.json()) as { models?: Array<{ name?: string; model?: string }> };
		const names = (Array.isArray(data?.models) ? data.models : [])
			.map((m) => String(m.name || m.model || '').trim())
			.filter(Boolean);
		for (const name of names) {
			const embed = /^nomic-embed/i.test(name) || /embed/i.test(name.split(':')[0] || '');
			const r = await preloadOllamaModel(name, { baseUrl, keepAlive: 0, embed, timeoutMs: 60_000 });
			if (r.ok) flushed.push(name);
			else errors.push(`${name}: ${r.error || 'failed'}`);
		}
		return { ok: errors.length === 0, flushed, errors };
	} catch (err: unknown) {
		return { ok: false, flushed, errors: [err instanceof Error ? err.message : String(err)] };
	}
}

/** Prefer visible content; fall back to thinking text when content is blank. */
export function assistantMessageText(message: Pick<OllamaChatMessage, 'content' | 'thinking'>): string {
	const content = String(message?.content || '').trim();
	if (content) return content;
	const thinking = String(message?.thinking || '').trim();
	// Never publish raw CoT / planner narration as the user-visible answer.
	if (
		/^(The user is asking|The user wants|I need to|I'll |I will |Let's |Let me |Okay[,.]|Alright[,.]|First[,]|Step \d)/i.test(
			thinking,
		) ||
		/\b(I should call|I will call|tool call|function call)\b/i.test(thinking)
	) {
		return '';
	}
	return thinking;
}

/** True when text looks like leaked chain-of-thought, not a finished answer. */
export function looksLikeLeakedCot(text: string): boolean {
	const t = String(text || '').trim();
	if (!t) return false;
	if (t.length < 200 && /^(The user is asking|The user wants|I need to|I'll |I will )/i.test(t)) {
		return true;
	}
	if (/^(The user is asking two things:)/i.test(t)) return true;
	return false;
}

export type OllamaToolCall = {
	id?: string;
	function: {
		name: string;
		arguments: Record<string, unknown> | string;
		index?: number;
	};
};

export function getOllamaBaseUrl(): string {
	return String(process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL).replace(/\/$/, '');
}

/** Ollama Cloud tags (`*:cloud`) are paid; hide them from the model picker. */
export function isFreeLocalOllamaModel(name: string): boolean {
	const n = String(name || '').trim().toLowerCase();
	if (!n) return false;
	if (n.endsWith(':cloud') || n.includes(':cloud-') || n.includes('/cloud:')) return false;
	return true;
}

export function filterFreeLocalOllamaModels(models: string[]): string[] {
	return (Array.isArray(models) ? models : []).filter(isFreeLocalOllamaModel);
}

const OLLAMA_TAGS_CACHE = new Map<
	string,
	{ fetchedAt: number; result: { ok: boolean; models: string[]; error?: string } }
>();
const OLLAMA_TAGS_TTL_MS = 15_000;

export async function ollamaTags(
	baseUrl = getOllamaBaseUrl(),
	options?: { fresh?: boolean },
): Promise<{
	ok: boolean;
	models: string[];
	error?: string;
}> {
	const cached = OLLAMA_TAGS_CACHE.get(baseUrl);
	if (!options?.fresh && cached && Date.now() - cached.fetchedAt < OLLAMA_TAGS_TTL_MS) {
		return cached.result;
	}
	try {
		// Keep this above a busy runner's stalls: /api/tags is cheap, but under
		// heavy generate/load Ollama can take >4s to answer and Live health then
		// falsely reports "0 tags".
		const res = await fetch(`${baseUrl}/api/tags`, {
			cache: 'no-store',
			signal: AbortSignal.timeout(4_000),
		});
		if (!res.ok) {
			if (cached?.result?.ok && cached.result.models.length) {
				return {
					ok: true,
					models: cached.result.models,
					error: `stale tags (HTTP ${res.status})`,
				};
			}
			return { ok: false, models: [], error: `ollama tags HTTP ${res.status}` };
		}
		const data = await res.json();
		const models = Array.isArray(data?.models)
			? filterFreeLocalOllamaModels(data.models.map((m: { name?: string }) => String(m?.name || '')).filter(Boolean))
			: [];
		const result = { ok: true, models };
		OLLAMA_TAGS_CACHE.set(baseUrl, { fetchedAt: Date.now(), result });
		return result;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		// Prefer last good tag list over a transient timeout while a model is loading.
		if (cached?.result?.ok && cached.result.models.length) {
			return {
				ok: true,
				models: cached.result.models,
				error: `stale tags (${message})`,
			};
		}
		return { ok: false, models: [], error: message };
	}
}

export type OllamaThinkLevel = boolean | 'low' | 'medium' | 'high';

export type OllamaChatStats = {
	promptEvalCount?: number;
	evalCount?: number;
	cachedPromptTokens?: number;
	totalDurationMs?: number;
};

export type OllamaModelCapabilities = {
	model: string;
	capabilities: string[];
	hasTools: boolean;
	hasThinking: boolean;
	hasVision: boolean;
	hasCompletion: boolean;
	contextLength: number | null;
	family: string | null;
	parameterSize: string | null;
};

const MODEL_CAPABILITIES_CACHE = new Map<
	string,
	{ fetchedAt: number; data: OllamaModelCapabilities }
>();
const MODEL_CAPABILITIES_TTL_MS = 5 * 60 * 1000;

/**
 * Inspect model capabilities (`tools`, `thinking`, `vision`, `context_length`)
 * via Ollama `POST /api/show`, cached in memory per baseUrl + model tag.
 */
export async function ollamaShowCapabilities(
	model: string,
	baseUrl = getOllamaBaseUrl(),
): Promise<OllamaModelCapabilities | null> {
	const name = String(model || '').trim();
	if (!name) return null;
	const key = `${baseUrl}::${name}`;
	const cached = MODEL_CAPABILITIES_CACHE.get(key);
	if (cached && Date.now() - cached.fetchedAt < MODEL_CAPABILITIES_TTL_MS) {
		return cached.data;
	}
	try {
		const res = await fetch(`${baseUrl}/api/show`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: name }),
			signal: AbortSignal.timeout(4000),
			cache: 'no-store',
		});
		if (!res.ok) return null;
		const data = (await res.json()) as {
			capabilities?: unknown;
			details?: { family?: string; parameter_size?: string };
			model_info?: Record<string, unknown>;
		};
		const caps = Array.isArray(data?.capabilities)
			? data.capabilities.map((c) => String(c || '').toLowerCase()).filter(Boolean)
			: [];
		let contextLength: number | null = null;
		if (data?.model_info && typeof data.model_info === 'object') {
			for (const [k, v] of Object.entries(data.model_info)) {
				if (/context_length$/i.test(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
					contextLength = Math.floor(v);
					break;
				}
			}
		}
		const out: OllamaModelCapabilities = {
			model: name,
			capabilities: caps,
			hasTools: caps.includes('tools'),
			hasThinking: caps.includes('thinking'),
			hasVision: caps.includes('vision'),
			hasCompletion: caps.includes('completion') || caps.length === 0,
			contextLength,
			family: data?.details?.family ? String(data.details.family) : null,
			parameterSize: data?.details?.parameter_size ? String(data.details.parameter_size) : null,
		};
		MODEL_CAPABILITIES_CACHE.set(key, { fetchedAt: Date.now(), data: out });
		return out;
	} catch {
		return null;
	}
}

function extractChatStats(raw: Record<string, unknown> | null | undefined): OllamaChatStats {
	if (!raw || typeof raw !== 'object') return {};
	const stats: OllamaChatStats = {};
	if (typeof raw.prompt_eval_count === 'number') stats.promptEvalCount = raw.prompt_eval_count;
	if (typeof raw.eval_count === 'number') stats.evalCount = raw.eval_count;
	if (typeof raw.prompt_eval_cached === 'number') stats.cachedPromptTokens = raw.prompt_eval_cached;
	else if (typeof raw.cached_prompt_tokens === 'number') stats.cachedPromptTokens = raw.cached_prompt_tokens;
	if (typeof raw.total_duration === 'number') stats.totalDurationMs = Math.round(raw.total_duration / 1e6);
	return stats;
}

export async function ollamaChat(options: {
	model?: string;
	messages: OllamaChatMessage[];
	tools?: unknown[];
	/** Structured output constraint: `'json'` or a JSON Schema object. */
	format?: 'json' | Record<string, unknown>;
	/** Per-request thinking control (`false` skips CoT on thinking models for fast extraction/routing). */
	think?: OllamaThinkLevel;
	/**
	 * Runner preset before `ollamaOptions` merge.
	 * Default `tool`. Use `synthesis` for long trees/audits/timelines (`num_predict: -1`).
	 */
	optionMode?: OllamaChatOptionMode;
	/** Optional Ollama runner options merged over the mode preset + `{ num_ctx }`. */
	ollamaOptions?: Record<string, unknown>;
	baseUrl?: string;
	/** Override RESEARCH_OLLAMA_NUM_CTX / default 16384 for this call. */
	numCtx?: number;
	/** Override Ollama keep_alive (e.g. '30s' or '0' for one-off secondary models). */
	keepAlive?: string | number;
	/** Optional live UI label describing the current step for OllamaStatusBar. */
	activityLabel?: string;
}): Promise<{
	message: OllamaChatMessage;
	raw: unknown;
	stats: OllamaChatStats;
}> {
	const baseUrl = options.baseUrl || getOllamaBaseUrl();
	const model = resolveOllamaModelForMode(options.optionMode, options.model);
	const numCtx =
		options.numCtx != null && Number.isFinite(Number(options.numCtx))
			? Math.max(2048, Math.min(131_072, Math.floor(Number(options.numCtx))))
			: getOllamaNumCtx();
	const keepAlive = options.keepAlive !== undefined ? options.keepAlive : getOllamaKeepAlive();
	const runnerOpts = {
		...getOllamaRunnerOptions(options.optionMode || 'tool'),
		...(options.ollamaOptions || {}),
		num_ctx: numCtx,
	};
	const payload: Record<string, unknown> = {
		model,
		messages: options.messages,
		stream: false,
		keep_alive: keepAlive,
		options: runnerOpts,
	};
	if (options.tools !== undefined) payload.tools = options.tools;
	if (options.format !== undefined) payload.format = options.format;
	if (options.think !== undefined) payload.think = options.think;

	// Activity tracking lives in server-only callers (agent / autoResearchPipeline).
	// This module is also imported by client components for model constants/helpers,
	// so it must not pull in node:fs via ollamaActivityStore.
	const res = await fetch(`${baseUrl}/api/chat`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload),
		cache: 'no-store',
	});
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`ollama chat HTTP ${res.status}: ${text.slice(0, 400)}`);
	}
	const raw = (await res.json()) as Record<string, unknown>;
	const rawMessage = (raw?.message || {}) as Record<string, unknown>;
	const message: OllamaChatMessage = {
		role: (rawMessage.role as OllamaChatMessage['role']) || 'assistant',
		content: String(rawMessage.content || ''),
		...(rawMessage.thinking != null && String(rawMessage.thinking).trim()
			? { thinking: String(rawMessage.thinking) }
			: {}),
		...(Array.isArray(rawMessage.tool_calls) ? { tool_calls: rawMessage.tool_calls as OllamaToolCall[] } : {}),
		...(rawMessage.tool_name != null ? { tool_name: String(rawMessage.tool_name) } : {}),
	};
	return { message, raw, stats: extractChatStats(raw) };
}

/**
 * Streaming `/api/chat` client supporting incremental content, thinking traces,
 * and Ollama streaming tool calls.
 */
export async function ollamaChatStream(options: {
	model?: string;
	messages: OllamaChatMessage[];
	tools?: unknown[];
	format?: 'json' | Record<string, unknown>;
	think?: OllamaThinkLevel;
	optionMode?: OllamaChatOptionMode;
	ollamaOptions?: Record<string, unknown>;
	baseUrl?: string;
	numCtx?: number;
	/** Override keep_alive (defaults to RESEARCH_OLLAMA_KEEP_ALIVE). */
	keepAlive?: string | number;
	onContentDelta?: (delta: string) => void;
	onThinkingDelta?: (delta: string) => void;
	onToolCall?: (call: OllamaToolCall) => void;
	activityLabel?: string;
}): Promise<{
	message: OllamaChatMessage;
	stats: OllamaChatStats;
	/** True when the stream aborted early due to a repetition loop under uncapped `num_predict`. */
	abortedForRepetition?: boolean;
}> {
	const baseUrl = options.baseUrl || getOllamaBaseUrl();
	const model = resolveOllamaModelForMode(options.optionMode, options.model);
	const numCtx =
		options.numCtx != null && Number.isFinite(Number(options.numCtx))
			? Math.max(2048, Math.min(131_072, Math.floor(Number(options.numCtx))))
			: getOllamaNumCtx();
	const keepAlive = options.keepAlive !== undefined ? options.keepAlive : getOllamaKeepAlive();
	const runnerOpts: Record<string, unknown> = {
		...getOllamaRunnerOptions(options.optionMode || 'tool'),
		...(options.ollamaOptions || {}),
		num_ctx: numCtx,
	};
	const payload: Record<string, unknown> = {
		model,
		messages: options.messages,
		stream: true,
		keep_alive: keepAlive,
		options: runnerOpts,
	};
	if (options.tools !== undefined) payload.tools = options.tools;
	if (options.format !== undefined) payload.format = options.format;
	if (options.think !== undefined) payload.think = options.think;

	// See ollamaChat: no ollamaActivityStore import here (client-safe module boundary).
	const res = await fetch(`${baseUrl}/api/chat`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload),
		cache: 'no-store',
	});
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`ollama chat stream HTTP ${res.status}: ${text.slice(0, 400)}`);
	}
	if (!res.body) {
		const fallback = await ollamaChat(options);
		if (fallback.message.thinking && options.onThinkingDelta) options.onThinkingDelta(fallback.message.thinking);
		if (fallback.message.content && options.onContentDelta) options.onContentDelta(fallback.message.content);
		for (const tc of fallback.message.tool_calls || []) options.onToolCall?.(tc);
		return { message: fallback.message, stats: fallback.stats };
	}

	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buf = '';
	let role: OllamaChatMessage['role'] = 'assistant';
	let content = '';
	let thinking = '';
	const toolCalls: OllamaToolCall[] = [];
	let finalStats: OllamaChatStats = {};
	let abortedForRepetition = false;
	const guardUncappedPredict = Number(runnerOpts.num_predict) === -1;

	const handleLine = (line: string) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		let chunk: Record<string, unknown>;
		try {
			chunk = JSON.parse(trimmed) as Record<string, unknown>;
		} catch {
			return;
		}
		if (typeof chunk.error === 'string' && chunk.error) {
			throw new Error(`ollama stream error: ${chunk.error}`);
		}
		const msg = (chunk.message || {}) as Record<string, unknown>;
		if (msg.role) role = msg.role as OllamaChatMessage['role'];
		if (typeof msg.thinking === 'string' && msg.thinking) {
			thinking += msg.thinking;
			options.onThinkingDelta?.(msg.thinking);
		}
		if (typeof msg.content === 'string' && msg.content) {
			content += msg.content;
			options.onContentDelta?.(msg.content);
			if (guardUncappedPredict && detectDegenerateRepetition(content)) {
				abortedForRepetition = true;
			}
		}
		if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
			for (const tc of msg.tool_calls as OllamaToolCall[]) {
				toolCalls.push(tc);
				options.onToolCall?.(tc);
			}
		}
		if (chunk.done === true) {
			finalStats = extractChatStats(chunk);
		}
	};

	while (true) {
		if (abortedForRepetition) {
			try {
				await reader.cancel('degenerate_repetition');
			} catch {
				/* ignore */
			}
			break;
		}
		const { done, value } = await reader.read();
		if (done) break;
		buf += decoder.decode(value, { stream: true });
		let nl = buf.indexOf('\n');
		while (nl !== -1) {
			handleLine(buf.slice(0, nl));
			buf = buf.slice(nl + 1);
			nl = buf.indexOf('\n');
			if (abortedForRepetition) break;
		}
	}
	if (!abortedForRepetition) {
		buf += decoder.decode();
		if (buf.trim()) handleLine(buf);
	}

	const message: OllamaChatMessage = {
		role,
		content,
		...(thinking.trim() ? { thinking } : {}),
		...(toolCalls.length ? { tool_calls: toolCalls } : {}),
	};
	return { message, stats: finalStats, ...(abortedForRepetition ? { abortedForRepetition: true } : {}) };
}

export type OllamaDecisionQuestion = {
	id?: string;
	question: string;
	/** Caller-facing types; mapped to Ollama 0.40 systemone `choice` | `score` | `noul`. */
	type?: 'boolean' | 'choice' | 'rating' | 'score' | 'noul';
	choices?: string[];
	/** Optional criteria map (required by Ollama 0.40 systemone for choice/score). */
	criteria?: Record<string, string>;
};

export type OllamaDecisionAnswer = {
	id?: string;
	question: string;
	yesProbability?: number;
	choice?: string;
	score?: number;
	raw: unknown;
};

/**
 * Resolve an installed local decision model (`nemotron-3.5-decision:8b`, `nimble`, `clef-flash`, `d3`, etc.)
 * suitable for Ollama `/v1/systemone`. Honors `RESEARCH_DECISION_MODEL` when set. Returns `null` if none installed.
 */
export async function findInstalledDecisionModel(
	installed?: readonly string[],
	baseUrl = getOllamaBaseUrl(),
): Promise<string | null> {
	const envOverride = String(process.env.RESEARCH_DECISION_MODEL || '').trim();
	const list = installed?.length ? installed : (await ollamaTags(baseUrl)).models;
	const free = filterFreeLocalOllamaModels([...list]);
	if (envOverride) {
		return resolveInstalledModel(envOverride, free);
	}
	for (const p of PREFERRED_DECISION_MODELS) {
		const hit = resolveInstalledModel(p, free);
		if (hit) return hit;
	}
	return null;
}

/**
 * Call Ollama's `/v1/systemone` endpoint (TypeSafe Jev / decision API).
 * Ollama 0.40 expects `questions` as a named object map with `instructions` + `criteria`
 * (not an array of `{question,type}`). Gracefully returns `null` on failure.
 */
export async function ollamaDecide(options: {
	model?: string | null;
	state: string;
	questions: OllamaDecisionQuestion[];
	baseUrl?: string;
}): Promise<{ model: string; answers: OllamaDecisionAnswer[]; raw: unknown } | null> {
	const baseUrl = options.baseUrl || getOllamaBaseUrl();
	const model = options.model || (await findInstalledDecisionModel(undefined, baseUrl));
	if (!model || !options.questions.length) return null;

	const questionsObj: Record<string, Record<string, unknown>> = {};
	for (let idx = 0; idx < options.questions.length; idx++) {
		const q = options.questions[idx]!;
		const id = q.id || `q${idx + 1}`;
		const callerType = q.type || (q.choices?.length ? 'choice' : 'boolean');
		if (callerType === 'boolean') {
			questionsObj[id] = {
				type: 'choice',
				instructions: q.question,
				criteria: q.criteria || {
					yes: 'Affirmative / true / same entity / relevant',
					no: 'Negative / false / distinct namesake / irrelevant',
				},
			};
		} else if (callerType === 'rating' || callerType === 'score') {
			// Ollama 0.40 systemone: score criteria MUST be an array of 2–10 levels
			// (object maps → 400 "score criteria must be an array of 2–10 levels").
			const scoreLevels = Array.isArray((q as { criteriaLevels?: string[] }).criteriaLevels)
				? (q as { criteriaLevels?: string[] }).criteriaLevels!
				: ['uncertain', 'weak', 'mixed', 'strong', 'certain'];
			questionsObj[id] = {
				type: 'score',
				instructions: q.question,
				criteria: scoreLevels.slice(0, 10),
			};
		} else {
			const choices = q.choices?.length
				? q.choices
				: ['CREATE_NEW_PROFILE', 'LINK_EXISTING_PROFILE', 'LEXICAL_COLLISION_SKIP', 'NEEDS_REVIEW'];
			const criteria =
				q.criteria ||
				Object.fromEntries(choices.map((c) => [c, c.replace(/_/g, ' ').toLowerCase()]));
			questionsObj[id] = {
				type: 'choice',
				instructions: q.question,
				criteria,
			};
		}
	}

	try {
		const res = await fetch(`${baseUrl}/v1/systemone`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model,
				state: options.state,
				questions: questionsObj,
			}),
			// Decision models cold-load ~9GB on the 5060 Ti; 30s was truncating Chart Studio gates.
			signal: AbortSignal.timeout(120000),
			cache: 'no-store',
		});
		if (!res.ok) {
			if (String(process.env.RESEARCH_CREATE_GATE_DEBUG || '').trim() === '1') {
				const errBody = await res.text().catch(() => '');
				console.error(`[ollamaDecide] ${res.status} ${model}: ${errBody.slice(0, 400)}`);
			}
			return null;
		}
		const raw = (await res.json()) as Record<string, unknown>;
		const answersMap =
			raw.answers && typeof raw.answers === 'object' && !Array.isArray(raw.answers)
				? (raw.answers as Record<string, Record<string, unknown>>)
				: null;
		const rawAnswers = Array.isArray(raw.answers)
			? raw.answers
			: Array.isArray(raw.results)
				? raw.results
				: Array.isArray(raw.decisions)
					? raw.decisions
					: [];
		const answers: OllamaDecisionAnswer[] = options.questions.map((q, idx) => {
			const id = q.id || `q${idx + 1}`;
			const item = (
				answersMap?.[id] ||
				rawAnswers[idx] ||
				{}
			) as Record<string, unknown>;
			const probs =
				item.probabilities && typeof item.probabilities === 'object'
					? (item.probabilities as Record<string, unknown>)
					: null;
			const yesProb =
				typeof item.yes_probability === 'number'
					? item.yes_probability
					: typeof item.probability === 'number'
						? item.probability
						: typeof probs?.yes === 'number'
							? Number(probs.yes)
							: typeof probs?.true === 'number'
								? Number(probs.true)
								: typeof item.choice === 'string' && /^(yes|true)$/i.test(item.choice)
									? typeof item.confidence === 'number'
										? Number(item.confidence)
										: 1
									: typeof item.choice === 'string' && /^(no|false)$/i.test(item.choice)
										? 0
										: typeof item.answer === 'boolean'
											? item.answer
												? 1
												: 0
											: undefined;
			const choice =
				typeof item.choice === 'string'
					? item.choice
					: typeof item.label === 'string'
						? item.label
						: typeof item.answer === 'string'
							? item.answer
							: undefined;
			// Choice answers expose `confidence` (0–1); score answers expose index-ish `score`
			// plus optional `confidence`. Normalize score to ~0–10 for callers.
			let score: number | undefined;
			if (typeof item.score === 'number') {
				const legend =
					item.legend && typeof item.legend === 'object'
						? Object.keys(item.legend as object).length
						: 0;
				score =
					legend > 1 && Number(item.score) <= legend
						? (Number(item.score) / (legend - 1)) * 10
						: Number(item.score);
			} else if (typeof item.rating === 'number') {
				score = Number(item.rating);
			} else if (typeof item.confidence === 'number') {
				const c = Number(item.confidence);
				score = c <= 1 ? c * 10 : c;
			}
			return {
				id,
				question: q.question,
				yesProbability: yesProb,
				choice,
				score,
				raw: item,
			};
		});
		return { model, answers, raw };
	} catch {
		return null;
	}
}

export function normalizeToolCallArguments(
	args: Record<string, unknown> | string | undefined,
): Record<string, unknown> {
	if (!args) return {};
	if (typeof args === 'string') {
		try {
			const parsed = JSON.parse(args);
			return parsed && typeof parsed === 'object' ? parsed : {};
		} catch {
			return {};
		}
	}
	return args;
}
