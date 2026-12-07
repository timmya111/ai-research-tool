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
 * - Fast agentic planner: glm-4.7-flash / nemotron-3.5-lightning (~18 GB split)
 * - Embeddings: nomic-embed-text (~0.3 GB)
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
	'glm-4.7-flash:latest',
	'nemotron-3.5-lightning:latest',
	'qwen3.8:27b',
	'qwen3.8:latest',
	'lfm2.5:8b',
	'mimo-v2.6:9b',
	'qwen2.5:14b',
	'llama3.1:8b',
	'bonsai-2:latest',
	'muse-glimmer:latest',
	'qwen3.6:latest',
	'llama3.2:latest',
	'gemma4:26b',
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
	'glm-4.7-flash:latest',
	'nemotron-3.5-lightning:latest',
	'qwen2.5:14b',
	'qwen3.5:9b',
	'ornith:latest',
	'flint:latest',
	'muse-glimmer:latest',
	'gemma4:26b',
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

/** Optional local decision models usable with Ollama `/v1/systemone` (TypeSafe Jev API). */
export const PREFERRED_DECISION_MODELS: readonly string[] = [
	'nimble:latest',
	'autotrust-jev:9b',
	'autotrust-jev:latest',
	'clef-flash:latest',
	'd3:latest',
	'tev1:latest',
	'pplx-decider:latest',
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
 * override via RESEARCH_OLLAMA_NUM_CTX=32768 when OLLAMA_KV_CACHE_TYPE=q8_0 is enabled.
 */
export const DEFAULT_OLLAMA_NUM_CTX = 16384;

export function getOllamaNumCtx(): number {
	const n = Number(process.env.RESEARCH_OLLAMA_NUM_CTX || DEFAULT_OLLAMA_NUM_CTX);
	if (!Number.isFinite(n)) return DEFAULT_OLLAMA_NUM_CTX;
	return Math.max(2048, Math.min(131_072, Math.floor(n)));
}

/** Prefer visible content; fall back to thinking text when content is blank. */
export function assistantMessageText(message: Pick<OllamaChatMessage, 'content' | 'thinking'>): string {
	const content = String(message?.content || '').trim();
	if (content) return content;
	return String(message?.thinking || '').trim();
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
	/** Optional Ollama runner options merged with `{ num_ctx }`. */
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
	const model = options.model || DEFAULT_RESEARCH_MODEL;
	const numCtx =
		options.numCtx != null && Number.isFinite(Number(options.numCtx))
			? Math.max(2048, Math.min(131_072, Math.floor(Number(options.numCtx))))
			: getOllamaNumCtx();
	const keepAlive =
		options.keepAlive !== undefined
			? options.keepAlive
			: String(process.env.RESEARCH_OLLAMA_KEEP_ALIVE || '30m').trim() || '30m';
	const payload: Record<string, unknown> = {
		model,
		messages: options.messages,
		stream: false,
		keep_alive: keepAlive,
		options: { ...(options.ollamaOptions || {}), num_ctx: numCtx },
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
	ollamaOptions?: Record<string, unknown>;
	baseUrl?: string;
	numCtx?: number;
	onContentDelta?: (delta: string) => void;
	onThinkingDelta?: (delta: string) => void;
	onToolCall?: (call: OllamaToolCall) => void;
	activityLabel?: string;
}): Promise<{
	message: OllamaChatMessage;
	stats: OllamaChatStats;
}> {
	const baseUrl = options.baseUrl || getOllamaBaseUrl();
	const model = options.model || DEFAULT_RESEARCH_MODEL;
	const numCtx =
		options.numCtx != null && Number.isFinite(Number(options.numCtx))
			? Math.max(2048, Math.min(131_072, Math.floor(Number(options.numCtx))))
			: getOllamaNumCtx();
	const keepAlive = String(process.env.RESEARCH_OLLAMA_KEEP_ALIVE || '30m').trim() || '30m';
	const payload: Record<string, unknown> = {
		model,
		messages: options.messages,
		stream: true,
		keep_alive: keepAlive,
		options: { ...(options.ollamaOptions || {}), num_ctx: numCtx },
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
		const { done, value } = await reader.read();
		if (done) break;
		buf += decoder.decode(value, { stream: true });
		let nl = buf.indexOf('\n');
		while (nl !== -1) {
			handleLine(buf.slice(0, nl));
			buf = buf.slice(nl + 1);
			nl = buf.indexOf('\n');
		}
	}
	buf += decoder.decode();
	if (buf.trim()) handleLine(buf);

	const message: OllamaChatMessage = {
		role,
		content,
		...(thinking.trim() ? { thinking } : {}),
		...(toolCalls.length ? { tool_calls: toolCalls } : {}),
	};
	return { message, stats: finalStats };
}

export type OllamaDecisionQuestion = {
	id?: string;
	question: string;
	type?: 'boolean' | 'choice' | 'rating';
	choices?: string[];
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
 * Resolve an installed local decision model (`nimble`, `autotrust-jev`, `clef-flash`, `d3`, etc.)
 * suitable for Ollama `/v1/systemone`. Returns `null` if none are installed locally.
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
 * Call Ollama's `/v1/systemone` endpoint (TypeSafe Jev API) with a local decision model.
 * Gracefully returns `null` if no local decision model is installed or the endpoint fails.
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

	try {
		const res = await fetch(`${baseUrl}/v1/systemone`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model,
				state: options.state,
				questions: options.questions.map((q, idx) => ({
					id: q.id || `q${idx + 1}`,
					question: q.question,
					...(q.type ? { type: q.type } : {}),
					...(q.choices?.length ? { choices: q.choices } : {}),
				})),
			}),
			signal: AbortSignal.timeout(8000),
			cache: 'no-store',
		});
		if (!res.ok) return null;
		const raw = (await res.json()) as Record<string, unknown>;
		const rawAnswers = Array.isArray(raw.answers)
			? raw.answers
			: Array.isArray(raw.results)
				? raw.results
				: Array.isArray(raw.decisions)
					? raw.decisions
					: [];
		const answers: OllamaDecisionAnswer[] = options.questions.map((q, idx) => {
			const item = (rawAnswers[idx] || {}) as Record<string, unknown>;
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
							? probs.yes
							: typeof probs?.true === 'number'
								? probs.true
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
			const score = typeof item.score === 'number' ? item.score : typeof item.rating === 'number' ? item.rating : undefined;
			return {
				id: q.id || `q${idx + 1}`,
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
