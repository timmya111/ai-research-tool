/**
 * Ollama cloud web search + web fetch (https://docs.ollama.com/capabilities/web-search).
 * Cloud REST at ollama.com — requires OLLAMA_API_KEY (or RESEARCH_OLLAMA_API_KEY).
 * Local SearXNG / fetch_url stay primary; these fill empty SearX and Cloudflare-blocked pages.
 */

const OLLAMA_WEB_SEARCH_URL = 'https://ollama.com/api/web_search';
const OLLAMA_WEB_FETCH_URL = 'https://ollama.com/api/web_fetch';

export function ollamaApiKey(): string {
	return String(
		process.env.OLLAMA_API_KEY || process.env.RESEARCH_OLLAMA_API_KEY || '',
	).trim();
}

/** Default ON when a key is present; set RESEARCH_OLLAMA_WEB=0 to disable. */
export function ollamaCloudWebEnabled(): boolean {
	const raw = String(process.env.RESEARCH_OLLAMA_WEB || '').trim();
	if (/^(0|false|off|no)$/i.test(raw)) return false;
	if (/^(1|true|on|yes)$/i.test(raw)) return Boolean(ollamaApiKey());
	return Boolean(ollamaApiKey());
}

export type OllamaWebSearchHit = {
	title: string;
	url: string;
	content: string;
};

export type OllamaWebFetchResult = {
	ok: boolean;
	title: string;
	content: string;
	links: string[];
	error?: string;
	status?: number;
};

async function postOllamaCloud<T>(
	url: string,
	body: Record<string, unknown>,
	timeoutMs = 30_000,
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
	const key = ollamaApiKey();
	if (!key) {
		return { ok: false, status: 0, data: null, error: 'OLLAMA_API_KEY not set' };
	}
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
		const res = await fetch(url, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${key}`,
				'Content-Type': 'application/json',
				Accept: 'application/json',
				'User-Agent': 'ai-research-tool/ollama-web/1.0',
			},
			body: JSON.stringify(body),
			signal: ctrl.signal,
			cache: 'no-store',
		});
		const text = await res.text();
		let data: T | null = null;
		try {
			data = text ? (JSON.parse(text) as T) : null;
		} catch {
			return {
				ok: false,
				status: res.status,
				data: null,
				error: `non-JSON from ollama.com (${res.status}): ${text.slice(0, 160)}`,
			};
		}
		if (!res.ok) {
			const errMsg =
				data && typeof data === 'object' && data !== null && 'error' in data
					? String((data as { error?: unknown }).error || '')
					: text.slice(0, 200);
			return {
				ok: false,
				status: res.status,
				data,
				error: errMsg || `ollama.com HTTP ${res.status}`,
			};
		}
		return { ok: true, status: res.status, data };
	} catch (e: unknown) {
		const message = e instanceof Error ? e.message : String(e);
		return {
			ok: false,
			status: 0,
			data: null,
			error: /abort/i.test(message) ? `timeout after ${timeoutMs}ms` : message,
		};
	} finally {
		clearTimeout(timer);
	}
}

/**
 * POST https://ollama.com/api/web_search
 * max_results default 5 (API max 10).
 */
export async function ollamaWebSearch(
	query: string,
	maxResults = 5,
): Promise<{
	ok: boolean;
	query: string;
	hits: OllamaWebSearchHit[];
	error?: string;
	provider: 'ollama_cloud';
}> {
	const q = String(query || '').trim();
	if (!q) {
		return { ok: false, query: '', hits: [], error: 'query required', provider: 'ollama_cloud' };
	}
	if (!ollamaCloudWebEnabled()) {
		return {
			ok: false,
			query: q,
			hits: [],
			error: 'ollama cloud web disabled (set OLLAMA_API_KEY; RESEARCH_OLLAMA_WEB=0 forces off)',
			provider: 'ollama_cloud',
		};
	}
	const max = Math.max(1, Math.min(10, Math.floor(Number(maxResults) || 5)));
	const got = await postOllamaCloud<{ results?: Array<Record<string, unknown>> }>(
		OLLAMA_WEB_SEARCH_URL,
		{ query: q, max_results: max },
	);
	if (!got.ok || !got.data) {
		return {
			ok: false,
			query: q,
			hits: [],
			error: got.error || 'ollama web_search failed',
			provider: 'ollama_cloud',
		};
	}
	const hits: OllamaWebSearchHit[] = [];
	for (const r of Array.isArray(got.data.results) ? got.data.results : []) {
		const url = String(r.url || '').trim();
		if (!url || !/^https?:\/\//i.test(url)) continue;
		hits.push({
			title: String(r.title || url).trim() || url,
			url,
			content: String(r.content || '')
				.replace(/\s+/g, ' ')
				.trim(),
		});
	}
	return { ok: true, query: q, hits, provider: 'ollama_cloud' };
}

/**
 * POST https://ollama.com/api/web_fetch — denser main content + outbound links.
 */
export async function ollamaWebFetch(url: string): Promise<OllamaWebFetchResult> {
	const raw = String(url || '').trim();
	if (!raw) return { ok: false, title: '', content: '', links: [], error: 'url required' };
	if (!ollamaCloudWebEnabled()) {
		return {
			ok: false,
			title: '',
			content: '',
			links: [],
			error: 'ollama cloud web disabled',
		};
	}
	let normalized = raw;
	try {
		if (!/^https?:\/\//i.test(normalized)) normalized = `https://${normalized}`;
		normalized = new URL(normalized).href;
	} catch {
		return { ok: false, title: '', content: '', links: [], error: 'invalid URL' };
	}
	const got = await postOllamaCloud<{
		title?: string;
		content?: string;
		links?: unknown;
	}>(OLLAMA_WEB_FETCH_URL, { url: normalized }, 45_000);
	if (!got.ok || !got.data) {
		return {
			ok: false,
			title: '',
			content: '',
			links: [],
			error: got.error || 'ollama web_fetch failed',
			status: got.status,
		};
	}
	const links = Array.isArray(got.data.links)
		? got.data.links.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 40)
		: [];
	const content = String(got.data.content || '')
		.replace(/\s+/g, ' ')
		.trim();
	return {
		ok: content.length >= 40 || Boolean(got.data.title),
		title: String(got.data.title || '').trim(),
		content,
		links,
		status: got.status,
	};
}

/** True when local HTML looks like a bot wall / empty shell (Cloudflare, JS challenge). */
export function looksLikeBlockedOrEmptyPage(opts: {
	status?: number;
	title?: string;
	text?: string;
}): boolean {
	const status = Number(opts.status || 0);
	if (status === 403 || status === 429 || status === 503) return true;
	const title = String(opts.title || '').toLowerCase();
	const text = String(opts.text || '').toLowerCase();
	if (/attention required|just a moment|cloudflare|access denied|javascript is disabled|enable javascript|captcha|bot detection/.test(
		`${title} ${text.slice(0, 400)}`,
	)) {
		return true;
	}
	if (text.replace(/\s+/g, '').length < 80) return true;
	return false;
}
