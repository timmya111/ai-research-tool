/**
 * Live web search via local SearXNG JSON API (default http://127.0.0.1:8888).
 * Falls back to Ollama cloud web_search when SearX is empty/down and OLLAMA_API_KEY is set
 * (https://docs.ollama.com/capabilities/web-search).
 * Returns ranked titles/URLs/snippets for the agent to fetch_url.
 */
import {
	ollamaCloudWebEnabled,
	ollamaWebSearch,
} from '@/lib/research/ollamaWeb';
export type WebSearchArgs = {
	query?: string;
	limit?: number;
	/** Optional SearXNG categories, e.g. "general" | "news" | "science" */
	categories?: string;
	/** Prefer these host substrings when ranking (e.g. census.gov, okhistory.org). */
	preferHosts?: string[];
};

export type WebSearchHit = {
	title: string;
	url: string;
	snippet: string;
	engine?: string | null;
	score?: number | null;
};

function searxOrigin(): string {
	const raw = String(process.env.SEARXNG_ORIGIN || process.env.RESEARCH_SEARXNG_ORIGIN || '')
		.trim()
		.replace(/\/$/, '');
	return raw || 'http://127.0.0.1:8888';
}

function clampLimit(n: unknown, fallback = 8): number {
	const v = Number(n);
	if (!Number.isFinite(v)) return fallback;
	return Math.max(1, Math.min(20, Math.floor(v)));
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return '';
	}
}

/** Encyclopedia mirrors are orientation, not a sufficient sole source. */
export function isWikipediaFamilyHost(urlOrHost: string): boolean {
	const raw = String(urlOrHost || '').trim();
	if (!raw) return false;
	const host = raw.includes('://') ? hostOf(raw) : raw.toLowerCase();
	if (!host) return false;
	return (
		host === 'wikipedia.org' ||
		host.endsWith('.wikipedia.org') ||
		host.endsWith('.wikimedia.org') ||
		host.endsWith('.wikidata.org') ||
		host.endsWith('.wikiwand.com') ||
		host.endsWith('.mediawiki.org')
	);
}

export function edgeCaseWebQuery(query: string): string {
	const q = String(query || '').trim();
	if (!q) return '';
	return `${q} exceptions disputes official primary source -wikipedia`;
}

function rankBoost(url: string, preferHosts: string[]): number {
	const host = hostOf(url);
	if (!host) return 0;
	let boost = 0;
	for (const pref of preferHosts) {
		const p = String(pref || '')
			.trim()
			.toLowerCase();
		if (!p) continue;
		if (host === p || host.endsWith(`.${p}`) || host.includes(p)) boost += 5;
	}
	// Primary and institutional pages outrank an encyclopedia lead.
	if (host.endsWith('.gov') || host.endsWith('.mil')) boost += 4;
	if (host.endsWith('.edu')) boost += 3;
	if (host.includes('okhistory.org')) boost += 2;
	if (isWikipediaFamilyHost(host)) boost -= 2;
	return boost;
}


/** Listing aggregators / national UMC / libraryhost archives — never keep in search hits. */
function isBlockedListingHost(url: string): boolean {
	const host = hostOf(url);
	if (!host) return false;
	if (/(?:^|\.)(?:zillow|redfin|realtor|trulia)\.com$|(?:^|\.)umc\.org$|(?:^|\.)libraryhost\.com$/i.test(host)) {
		return true;
	}
	if (
		host === "unitedstateszipcodes.org" ||
		host.endsWith(".unitedstateszipcodes.org") ||
		host === "zip-codes.com" ||
		host.endsWith(".zip-codes.com") ||
		host.endsWith("rs-online.com")
	) {
		return true;
	}
	return false;
}

/** Weather, consumer news, and opinion/editorial paths — never keep in search hits. */
function isBlockedWeatherNewsOpinion(url: string): boolean {
	const host = hostOf(url);
	if (!host) return false;
	if (
		/(?:^|\.)(?:accuweather|wunderground|weatherbug|weatherchannel|openweathermap|foreca|weatheratlas)\.(?:com|io)$/i.test(
			host,
		) ||
		host === 'weather.com' ||
		host === 'weather.gov' ||
		host === 'timeanddate.com'
	) {
		return true;
	}
	if (
		/(?:^|\.)(?:cnn|foxnews|msnbc|nbcnews|cbsnews|nytimes|washingtonpost|usatoday|latimes|chicagotribune|nypost|theguardian|dailymail|huffpost|politico|thehill|axios|vox|slate|salon|buzzfeed|newsweek|tmz|apnews|reuters|bloomberg|cnbc|forbes|businessinsider|dallasnews|star-telegram|chron|npr|pbs)\.(?:com|org|co\.uk)$/i.test(
			host,
		) ||
		/(?:^|\.)bbc\.(?:com|co\.uk)$/i.test(host) ||
		host === 'msn.com' ||
		host === 'news.yahoo.com' ||
		host === 'news.google.com' ||
		host === 'time.com' ||
		host === 'people.com' ||
		host === 'abcnews.go.com'
	) {
		return true;
	}
	try {
		const path = new URL(url).pathname.toLowerCase();
		if (
			/\/(?:opinion|opinions|editorial|editorials|op-ed|oped|column|columns|columnist|commentary|guest-essay|letters-to-the-editor)(?:\/|$)/i.test(
				path,
			)
		) {
			return true;
		}
		if (/\/(?:weather|forecast|hourly-weather|radar)(?:\/|$)/i.test(path)) {
			return true;
		}
	} catch {
		/* ignore */
	}
	return false;
}

/** Shopping / product storefronts / ad networks — never keep in search hits. */
function isBlockedShoppingAds(url: string): boolean {
	const host = hostOf(url);
	if (!host) return false;
	if (host === 'mead.com' || host.endsWith('.mead.com')) return true;
	if (
		/(?:^|\.)(?:amazon|ebay|walmart|target|etsy|aliexpress|alibaba|wish|shein|temu|bestbuy|homedepot|lowes|wayfair|overstock|newegg|costco|samsclub|craigslist|offerup|mercari|poshmark|shopify|myshopify)\.(?:com|net|org)$/i.test(
			host,
		)
	) {
		return true;
	}
	if (
		/(?:^|\.)(?:doubleclick|googlesyndication|googleadservices|adsense|taboola|outbrain|criteo|amazon-adsystem)\.(?:com|net)$/i.test(
			host,
		) ||
		host === 'advertising.com'
	) {
		return true;
	}
	try {
		const path = new URL(url).pathname.toLowerCase();
		if (
			/\/(?:shop|shopping|store|stores|product|products|catalog|cart|checkout|buy|order|orders|marketplace|ads?|advert|advertising|sponsored|promo)(?:\/|$)/i.test(
				path,
			)
		) {
			return true;
		}
	} catch {
		/* ignore */
	}
	return false;
}

function isBlockedSearchHitUrl(url: string): boolean {
	return (
		isBlockedListingHost(url) ||
		isBlockedWeatherNewsOpinion(url) ||
		isBlockedShoppingAds(url)
	);
}

export async function searchWeb(args: WebSearchArgs = {}): Promise<{
	ok: boolean;
	query: string;
	origin: string;
	returned: number;
	hits: WebSearchHit[];
	wikipediaHits?: number;
	nonWikipediaHits?: number;
	edgeCaseQuery?: string;
	error?: string;
	hint?: string;
	/** searxng | ollama_cloud — which backend produced the hits. */
	provider?: string;
}> {
	const query = String(args.query || '').trim();
	const origin = searxOrigin();
	const limit = clampLimit(args.limit, 8);
	const categories = String(args.categories || 'general').trim() || 'general';
	const preferHosts = Array.isArray(args.preferHosts)
		? args.preferHosts.map(String).filter(Boolean)
		: [];

	if (!query) {
		return {
			ok: false,
			query: '',
			origin,
			returned: 0,
			hits: [],
			error: 'query is required',
		};
	}

	/** Prefer engines that answer; include google (distinct from suspended google cse). */
	const PREFERRED_ENGINES = 'google,brave,bing,yahoo,duckduckgo,wikipedia';

	const fetchSearx = async (engines: string | null): Promise<{
		ok: boolean;
		status: number;
		text: string;
		error?: string;
	}> => {
		const url = new URL('/search', origin);
		url.searchParams.set('q', query);
		url.searchParams.set('format', 'json');
		url.searchParams.set('language', 'en');
		url.searchParams.set('categories', categories);
		if (engines) url.searchParams.set('engines', engines);
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 25_000);
		try {
			const res = await fetch(url.toString(), {
				method: 'GET',
				headers: {
					Accept: 'application/json',
					'User-Agent': 'ai-research-tool/web_search',
				},
				signal: ctrl.signal,
			});
			const text = await res.text();
			return { ok: res.ok, status: res.status, text };
		} catch (e: unknown) {
			return {
				ok: false,
				status: 0,
				text: '',
				error: e instanceof Error ? e.message : String(e),
			};
		} finally {
			clearTimeout(timer);
		}
	};

	try {
		// Lead with diversified engines (Brave/Bing/Yahoo) — default pool often only tries dead DDG/CSE.
		let fetched = await fetchSearx(PREFERRED_ENGINES);
		if (!fetched.ok || !fetched.text) {
			fetched = await fetchSearx(null);
		}
		if (!fetched.ok) {
			const cloud = await tryOllamaCloudSearch(query, limit, preferHosts);
			if (cloud) return cloud;
			return {
				ok: false,
				query,
				origin,
				returned: 0,
				hits: [],
				error: fetched.error || `SearXNG HTTP ${fetched.status}`,
				hint:
					fetched.status === 403 || fetched.status === 429
						? 'SearXNG blocked or rate-limited the request. Set OLLAMA_API_KEY for cloud web_search fallback.'
						: `Ensure SearXNG is running at ${origin} with JSON format enabled (docker: searxng on :8888). Or set OLLAMA_API_KEY for ollama.com web_search.`,
			};
		}
		const text = fetched.text;
		let data: { results?: Array<Record<string, unknown>> };
		try {
			data = JSON.parse(text) as { results?: Array<Record<string, unknown>> };
		} catch {
			return {
				ok: false,
				query,
				origin,
				returned: 0,
				hits: [],
				error: 'SearXNG returned non-JSON (is format=json enabled in settings.yml?)',
				hint: `Check ${origin}/search?q=test&format=json`,
			};
		}

		let raw = Array.isArray(data.results) ? data.results : [];
		// Zero-hit retry without engine pin (some instances ignore engines=).
		if (raw.length === 0) {
			const retry = await fetchSearx(null);
			if (retry.ok && retry.text) {
				try {
					const d2 = JSON.parse(retry.text) as { results?: Array<Record<string, unknown>> };
					raw = Array.isArray(d2.results) ? d2.results : [];
				} catch {
					/* keep empty */
				}
			}
		}
		const mapped: Array<WebSearchHit & { _rank: number }> = [];
		for (const r of raw) {
			const href = String(r.url || r.href || '').trim();
			const title = String(r.title || '').trim();
			if (!href || !/^https?:\/\//i.test(href)) continue;
			if (isBlockedSearchHitUrl(href)) continue;
			const snippet = String(r.content || r.snippet || r.description || '')
				.replace(/\s+/g, ' ')
				.trim()
				.slice(0, 400);
			const scoreRaw = r.score != null ? Number(r.score) : null;
			const score = Number.isFinite(scoreRaw as number) ? (scoreRaw as number) : null;
			const engine = r.engine != null ? String(r.engine) : null;
			mapped.push({
				title: title || href,
				url: href,
				snippet,
				engine,
				score,
				_rank: (score ?? 0) + rankBoost(href, preferHosts),
			});
		}
		mapped.sort((a, b) => b._rank - a._rank);
		const wiki = mapped.filter((h) => isWikipediaFamilyHost(h.url));
		const other = mapped.filter((h) => !isWikipediaFamilyHost(h.url));
		// Lead with non-Wikipedia pages. Keep at most two encyclopedia hits so a
		// small model still sees them, but cannot treat them as the whole result.
		const mixed: Array<WebSearchHit & { _rank: number }> = [];
		for (const hit of other) {
			if (mixed.length >= limit) break;
			mixed.push(hit);
		}
		let wikiKept = 0;
		for (const hit of wiki) {
			if (mixed.length >= limit || wikiKept >= 2) break;
			mixed.push(hit);
			wikiKept += 1;
		}
		const hits: WebSearchHit[] = mixed.map(({ _rank: _r, ...h }) => h);
		const nonWikipediaHits = hits.filter((h) => !isWikipediaFamilyHost(h.url)).length;
		const wikipediaHits = hits.length - nonWikipediaHits;
		const edgeCaseQuery = edgeCaseWebQuery(query);

		if (hits.length === 0) {
			const cloud = await tryOllamaCloudSearch(query, limit, preferHosts);
			if (cloud) return cloud;
		}

		let hint: string;
		if (hits.length === 0) {
			hint =
				'No web hits. Try a narrower query, fetch_url on a known public URL, or set OLLAMA_API_KEY for ollama.com web_search fallback.';
		} else if (nonWikipediaHits === 0) {
			hint = `Every hit is Wikipedia or a mirror. Do not answer from that alone. Call web_search again with edgeCaseQuery (${edgeCaseQuery}) and fetch_url a non-Wikipedia page (.gov, .edu, official organization, news, or a primary document). Look for exceptions, disputed dates, name changes, and boundary conditions.`;
		} else {
			hint = `Do not use Wikipedia as the only source. fetch_url exactly one non-Wikipedia URL from these hits (not every hit), then call web_search once with edgeCaseQuery (${edgeCaseQuery}) for exceptions, disputes, or a primary source the encyclopedia lead skips. Cite both and say where they disagree.`;
		}

		return {
			ok: true,
			query,
			origin,
			returned: hits.length,
			hits,
			wikipediaHits,
			nonWikipediaHits,
			edgeCaseQuery,
			hint,
			provider: 'searxng',
		};
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		const aborted = /abort/i.test(message);
		const cloud = await tryOllamaCloudSearch(query, limit, preferHosts);
		if (cloud) return cloud;
		return {
			ok: false,
			query,
			origin,
			returned: 0,
			hits: [],
			error: aborted ? 'SearXNG request timed out' : message,
			hint: `Start SearXNG: docker start searxng (port 8888). Settings live under .data/searxng/settings.yml. Or set OLLAMA_API_KEY for ollama.com web_search.`,
		};
	}
}

async function tryOllamaCloudSearch(
	query: string,
	limit: number,
	preferHosts: string[],
): Promise<{
	ok: boolean;
	query: string;
	origin: string;
	returned: number;
	hits: WebSearchHit[];
	wikipediaHits?: number;
	nonWikipediaHits?: number;
	edgeCaseQuery?: string;
	hint?: string;
	provider: string;
} | null> {
	if (!ollamaCloudWebEnabled()) return null;
	const cloud = await ollamaWebSearch(query, Math.min(10, limit));
	if (!cloud.ok || !cloud.hits.length) return null;
	const mapped: Array<WebSearchHit & { _rank: number }> = cloud.hits
		.filter((h) => !isBlockedSearchHitUrl(h.url))
		.map((h) => ({
			title: h.title,
			url: h.url,
			snippet: h.content.slice(0, 600),
			engine: 'ollama_cloud',
			score: null,
			_rank: rankBoost(h.url, preferHosts) + Math.min(4, Math.floor(h.content.length / 400)),
		}));
	mapped.sort((a, b) => b._rank - a._rank);
	const hits: WebSearchHit[] = mapped.slice(0, limit).map(({ _rank: _r, ...h }) => h);
	const nonWikipediaHits = hits.filter((h) => !isWikipediaFamilyHost(h.url)).length;
	const wikipediaHits = hits.length - nonWikipediaHits;
	const edgeCaseQuery = edgeCaseWebQuery(query);
	return {
		ok: true,
		query,
		origin: 'https://ollama.com/api/web_search',
		returned: hits.length,
		hits,
		wikipediaHits,
		nonWikipediaHits,
		edgeCaseQuery,
		hint: `Hits from Ollama cloud web_search (SearXNG empty/unavailable). fetch_url denser pages; Ollama web_fetch fills Cloudflare walls when OLLAMA_API_KEY is set.`,
		provider: 'ollama_cloud',
	};
}
