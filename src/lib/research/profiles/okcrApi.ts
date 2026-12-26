/**
 * OKCountyRecords.com API v1 client.
 *
 * Auth: HTTP Basic with empty username and API key as password
 *   (`Authorization: Basic base64(":" + OKCR_API_KEY)`).
 *
 * Quota: 150 free search results/day, then $0.01/result. Pages up to 15.
 * Headers: API-Total-Result-Count, API-Next-Page-Address.
 *
 * CRITICAL: when `text` is supplied, every parameter except `county` is ignored.
 * Do not combine `text` with `party_name` or date filters.
 */

export type OkcrSearchParams = {
	county: string;
	/** Exact instrument / free-text. When set, only `county` is also honored. */
	text?: string;
	party_name?: string;
	indexed_date_start?: string;
	indexed_date_end?: string;
	modified_date_start?: string;
	modified_date_end?: string;
	results_per_page?: number;
	page?: number;
};

export type OkcrParty = {
	party_type?: string;
	party_name?: string;
	name?: string;
	type?: string;
	[key: string]: unknown;
};

export type OkcrInstrumentHit = {
	instrument_number?: string;
	type?: string;
	county?: string;
	recorded_date?: string;
	indexed_date?: string;
	book?: string;
	page?: string;
	pages?: string;
	legal?: string;
	legal_description?: string;
	consideration?: string | number;
	mortgage_amount?: string | number;
	filing_fee?: string | number;
	cost_to_view?: number | boolean;
	detail_url?: string;
	url?: string;
	parties?: OkcrParty[];
	grantor?: string;
	grantee?: string;
	[key: string]: unknown;
};

export type OkcrSearchResult = {
	ok: boolean;
	status: number;
	items: OkcrInstrumentHit[];
	totalResultCount: number | null;
	nextPageAddress: string | null;
	error?: string;
	raw?: unknown;
};

function apiKey(): string {
	return String(process.env.OKCR_API_KEY || process.env.OKCOUNTYRECORDS_API_KEY || '').trim();
}

/** Basic auth header: username empty, password = API key. */
export function okcrBasicAuthHeader(key = apiKey()): string | null {
	if (!key) return null;
	const token = Buffer.from(`:${key}`, 'utf8').toString('base64');
	return `Basic ${token}`;
}

export function buildOkcrSearchUrl(params: OkcrSearchParams): string {
	const county = String(params.county || '').trim();
	if (!county) throw new Error('okcr_search_requires_county');
	const q = new URLSearchParams();
	q.set('county', county);

	const text = String(params.text || '').trim();
	if (text) {
		// text + county only — other filters are ignored by the API
		q.set('text', text);
	} else {
		if (params.party_name) q.set('party_name', String(params.party_name).trim());
		if (params.indexed_date_start) q.set('indexed_date_start', params.indexed_date_start);
		if (params.indexed_date_end) q.set('indexed_date_end', params.indexed_date_end);
		if (params.modified_date_start) q.set('modified_date_start', params.modified_date_start);
		if (params.modified_date_end) q.set('modified_date_end', params.modified_date_end);
	}
	const rpp = params.results_per_page ?? 15;
	if (rpp) q.set('results_per_page', String(Math.min(15, Math.max(1, rpp))));
	if (params.page && params.page > 1) q.set('page', String(params.page));

	return `https://okcountyrecords.com/api/v1/search?${q.toString()}`;
}

function normalizeItems(body: unknown): OkcrInstrumentHit[] {
	if (Array.isArray(body)) return body as OkcrInstrumentHit[];
	if (body && typeof body === 'object') {
		const o = body as Record<string, unknown>;
		for (const key of ['results', 'instruments', 'data', 'items', 'records']) {
			if (Array.isArray(o[key])) return o[key] as OkcrInstrumentHit[];
		}
	}
	return [];
}

/**
 * Search OKCR API v1. Requires OKCR_API_KEY (or OKCOUNTYRECORDS_API_KEY).
 * Prefer county+text for exact instrument pulls; keep results_per_page small when testing.
 */
export async function okcrSearch(params: OkcrSearchParams, opts: { fetchImpl?: typeof fetch } = {}): Promise<OkcrSearchResult> {
	const auth = okcrBasicAuthHeader();
	if (!auth) {
		return {
			ok: false,
			status: 0,
			items: [],
			totalResultCount: null,
			nextPageAddress: null,
			error: 'missing_OKCR_API_KEY',
		};
	}
	const url = buildOkcrSearchUrl(params);
	const fetchImpl = opts.fetchImpl || fetch;
	const res = await fetchImpl(url, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			Authorization: auth,
		},
	});
	const totalRaw = res.headers.get('API-Total-Result-Count') || res.headers.get('api-total-result-count');
	const next = res.headers.get('API-Next-Page-Address') || res.headers.get('api-next-page-address');
	let raw: unknown = null;
	const text = await res.text();
	try {
		raw = text ? JSON.parse(text) : null;
	} catch {
		raw = { parseError: true, body: text.slice(0, 400) };
	}
	if (!res.ok) {
		return {
			ok: false,
			status: res.status,
			items: [],
			totalResultCount: totalRaw ? Number(totalRaw) : null,
			nextPageAddress: next,
			error: typeof raw === 'object' && raw && 'error' in raw ? String((raw as { error: unknown }).error) : `http_${res.status}`,
			raw,
		};
	}
	return {
		ok: true,
		status: res.status,
		items: normalizeItems(raw),
		totalResultCount: totalRaw ? Number(totalRaw) : null,
		nextPageAddress: next,
		raw,
	};
}

/** Exact instrument lookup: county + text only (avoids ignored-filter trap). */
export async function okcrLookupInstrument(
	county: string,
	instrumentNumber: string,
	opts: { resultsPerPage?: number; fetchImpl?: typeof fetch } = {},
): Promise<OkcrSearchResult> {
	const text = String(instrumentNumber || '').trim();
	return okcrSearch(
		{
			county: String(county || '').trim(),
			text,
			results_per_page: opts.resultsPerPage ?? 5,
		},
		{ fetchImpl: opts.fetchImpl },
	);
}

/**
 * Map API / knowledge parties into strict Grantor vs Grantee buckets.
 * Never concat both roles onto one side.
 */
export function partitionOkcrParties(parties: OkcrParty[] | null | undefined): {
	grantors: string[];
	grantees: string[];
	other: Array<{ role: string; name: string }>;
} {
	const grantors: string[] = [];
	const grantees: string[] = [];
	const other: Array<{ role: string; name: string }> = [];
	const seenG = new Set<string>();
	const seenR = new Set<string>();
	for (const p of parties || []) {
		const name = String(p.party_name || p.name || '').trim();
		if (!name) continue;
		const role = String(p.party_type || p.type || '').trim().toLowerCase();
		const key = name.toLowerCase();
		if (/grantor|mortgagor|assignor|releasor|seller|trustor/i.test(role)) {
			if (!seenG.has(key)) {
				seenG.add(key);
				grantors.push(name);
			}
		} else if (/grantee|mortgagee|assignee|releasee|buyer|beneficiary|lienholder|issued against/i.test(role)) {
			if (!seenR.has(key)) {
				seenR.add(key);
				grantees.push(name);
			}
		} else {
			other.push({ role: role || 'OTHER', name });
		}
	}
	return { grantors, grantees, other };
}
