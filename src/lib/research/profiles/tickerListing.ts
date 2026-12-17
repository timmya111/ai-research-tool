/**
 * A ticker identifies a listing candidate only for one venue:
 * the same symbol, listing country, and market. It is not proof of issuer identity by itself.
 * NYSE:BA (Boeing, US) is not LSE:BA (BAE Systems, GB).
 * A symbol with no known country or market does not match anything.
 */

export type TickerListing = {
	symbol: string;
	/** Canonical venue, e.g. NYSE, NASDAQ, LSE, HKEX, XETRA. */
	market: string;
	/** ISO 3166-1 alpha-2 listing country. */
	country: string;
};

type Venue = { market: string; country: string | null };

/** Exchange aliases → venue. Null country means the label is a multi-country group. */
const VENUES: Record<string, Venue> = {
	NYSE: { market: 'NYSE', country: 'US' },
	NASDAQ: { market: 'NASDAQ', country: 'US' },
	NASD: { market: 'NASDAQ', country: 'US' },
	NDAQ: { market: 'NASDAQ', country: 'US' },
	AMEX: { market: 'NYSEAMERICAN', country: 'US' },
	NYSEAMERICAN: { market: 'NYSEAMERICAN', country: 'US' },
	NYSEMKT: { market: 'NYSEAMERICAN', country: 'US' },
	OTC: { market: 'OTC', country: 'US' },
	OTCBB: { market: 'OTC', country: 'US' },
	PINK: { market: 'OTC', country: 'US' },
	CBOE: { market: 'CBOE', country: 'US' },
	LSE: { market: 'LSE', country: 'GB' },
	LON: { market: 'LSE', country: 'GB' },
	SEHK: { market: 'HKEX', country: 'HK' },
	HKEX: { market: 'HKEX', country: 'HK' },
	HK: { market: 'HKEX', country: 'HK' },
	XETRA: { market: 'XETRA', country: 'DE' },
	FRA: { market: 'XETRA', country: 'DE' },
	BIT: { market: 'BIT', country: 'IT' },
	MIL: { market: 'BIT', country: 'IT' },
	OSL: { market: 'OSL', country: 'NO' },
	OSE: { market: 'OSL', country: 'NO' },
	TSX: { market: 'TSX', country: 'CA' },
	TYO: { market: 'TSE', country: 'JP' },
	TSE: { market: 'TSE', country: 'JP' },
	JPX: { market: 'TSE', country: 'JP' },
	ASX: { market: 'ASX', country: 'AU' },
	TASE: { market: 'TASE', country: 'IL' },
	TLV: { market: 'TASE', country: 'IL' },
	SIX: { market: 'SIX', country: 'CH' },
	SWX: { market: 'SIX', country: 'CH' },
	SSE: { market: 'SSE', country: 'CN' },
	SHA: { market: 'SSE', country: 'CN' },
	SHE: { market: 'SZSE', country: 'CN' },
	SZSE: { market: 'SZSE', country: 'CN' },
	KRX: { market: 'KRX', country: 'KR' },
	KOSPI: { market: 'KRX', country: 'KR' },
	SGX: { market: 'SGX', country: 'SG' },
	BMV: { market: 'BMV', country: 'MX' },
	B3: { market: 'B3', country: 'BR' },
	BME: { market: 'BME', country: 'ES' },
	EPA: { market: 'EURONEXT', country: 'FR' },
	PAR: { market: 'EURONEXT', country: 'FR' },
	AMS: { market: 'EURONEXT', country: 'NL' },
	EBR: { market: 'EURONEXT', country: 'BE' },
	ELI: { market: 'EURONEXT', country: 'PT' },
	LIS: { market: 'EURONEXT', country: 'PT' },
	STO: { market: 'OMX', country: 'SE' },
	HEL: { market: 'OMX', country: 'FI' },
	CPH: { market: 'OMX', country: 'DK' },
	NSE: { market: 'NSE', country: 'IN' },
	BSE: { market: 'BSE', country: 'IN' },
	TADAWUL: { market: 'TADAWUL', country: 'SA' },
	SAUDI: { market: 'TADAWUL', country: 'SA' },
	AIM: { market: 'AIM', country: 'GB' },
	TWSE: { market: 'TWSE', country: 'TW' },
	IDX: { market: 'IDX', country: 'ID' },
	BEI: { market: 'IDX', country: 'ID' },
	JSX: { market: 'IDX', country: 'ID' },
	BURSA: { market: 'BURSA', country: 'MY' },
	KLSE: { market: 'BURSA', country: 'MY' },
	MYX: { market: 'BURSA', country: 'MY' },
	// Multi-country labels. A country must come from somewhere else.
	EURONEXT: { market: 'EURONEXT', country: null },
	OMX: { market: 'OMX', country: null },
};

/** Yahoo-style suffix → venue. Single-letter share classes (.A, .B) are not venues. */
const SUFFIXES: Record<string, Venue> = {
	HK: VENUES.HKEX,
	L: VENUES.LSE,
	LON: VENUES.LSE,
	PA: VENUES.EPA,
	DE: VENUES.XETRA,
	F: VENUES.XETRA,
	MI: VENUES.BIT,
	OL: VENUES.OSL,
	ST: VENUES.STO,
	HE: VENUES.HEL,
	CO: VENUES.CPH,
	TO: VENUES.TSX,
	T: VENUES.TYO,
	AX: VENUES.ASX,
	SW: VENUES.SIX,
	SS: VENUES.SSE,
	SZ: VENUES.SZSE,
	KS: VENUES.KRX,
	TW: { market: 'TWSE', country: 'TW' },
	SI: VENUES.SGX,
	MX: VENUES.BMV,
	SA: VENUES.B3,
	MC: VENUES.BME,
	AS: VENUES.AMS,
	BR: VENUES.EBR,
	LS: VENUES.ELI,
};

function venueFromToken(token: string): Venue | null {
	const key = token.toUpperCase().replace(/[^A-Z0-9]/g, '');
	if (!key) return null;
	return VENUES[key] || null;
}

/**
 * Resolve an exchange hint that may be multi-word ("Euronext Paris", "Nasdaq Stockholm").
 */
export function venueFromExchangeHint(hint: string | null | undefined): Venue | null {
	const raw = String(hint || '').trim().toUpperCase();
	if (!raw) return null;
	const direct = venueFromToken(raw);
	if (direct?.country) return direct;
	if (/EURONEXT\s+PARIS|\bPARIS\b/.test(raw)) return VENUES.EPA;
	if (/EURONEXT\s+AMSTERDAM|\bAMSTERDAM\b/.test(raw)) return VENUES.AMS;
	if (/EURONEXT\s+BRUSSELS|\bBRUSSELS\b/.test(raw)) return VENUES.EBR;
	if (/EURONEXT\s+LISBON|\bLISBON\b/.test(raw)) return VENUES.ELI;
	if (/NASDAQ\s+STOCKHOLM|\bSTOCKHOLM\b/.test(raw)) return VENUES.STO;
	if (/HONG\s*KONG|\bSEHK\b|\bHKEX\b/.test(raw)) return VENUES.HKEX;
	if (/NEW\s*YORK|\bNYSE\b/.test(raw)) return VENUES.NYSE;
	if (/\bNASDAQ\b/.test(raw)) return VENUES.NASDAQ;
	if (/BURSA\s*MALAYSIA|\bKLSE\b|\bMYX\b/.test(raw)) return VENUES.BURSA;
	if (/INDONESIA\s*STOCK\s*EXCHANGE|\bBEI\b|\bIDX\b/.test(raw)) return VENUES.IDX;
	const first = raw.split(/[\s,/|-]+/).find(Boolean) || '';
	return venueFromToken(first);
}

function pickVenue(parsed: Venue | null, hint: Venue | null): Venue | null {
	if (parsed && hint) {
		if (parsed.market !== hint.market) return null;
		const country = parsed.country || hint.country;
		if (!country) return null;
		if (parsed.country && hint.country && parsed.country !== hint.country) return null;
		return { market: parsed.market, country };
	}
	const venue = parsed || hint;
	if (!venue?.country) return null;
	return venue;
}

/**
 * Venue-specific numeric padding so `HK:HKEX:2008` and `HK:HKEX:02008`
 * collapse to one listing key (HKEX is always 5-digit zero-padded; SSE/SZSE/BSE 6).
 */
export function normalizeListingSymbol(market: string, symbol: string): string {
	const m = String(market || '')
		.trim()
		.toUpperCase();
	const s = String(symbol || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, '');
	if (!s) return s;
	if (m === 'HKEX' && /^\d{1,5}$/.test(s)) return s.padStart(5, '0');
	// Mainland A-shares (SSE / SZSE). Indian BSE stays unpadded (different venue).
	if ((m === 'SSE' || m === 'SZSE') && /^\d{1,6}$/.test(s)) return s.padStart(6, '0');
	return s;
}

function listing(symbol: string, market: string, country: string): TickerListing {
	return {
		symbol: normalizeListingSymbol(market, symbol),
		market,
		country,
	};
}

/**
 * Resolve a ticker value plus an optional exchange hint (metadata.exchange)
 * to one listing. Returns null when the country or market is missing,
 * or when the value and the hint name different venues.
 *
 * Accepts `ARE`, `NYSE:ARE`, and `US:NYSE:ARE` (country:market:symbol).
 * HKEX numeric codes are canonicalized to 5-digit zero-padded form (`02008`).
 */
export function resolveTickerListing(
	symbol: string,
	exchangeHint?: string | null,
): TickerListing | null {
	let raw = String(symbol || '').trim().toUpperCase().replace(/\s+/g, '');
	if (!raw) return null;

	let parsed: Venue | null = null;
	const parts = raw.split(':').filter(Boolean);
	if (parts.length >= 3) {
		const countryTok = parts[0]!;
		const marketTok = parts[1]!;
		const sym = parts.slice(2).join(':');
		const venue = venueFromToken(marketTok);
		if (venue && sym) {
			const country =
				venue.country ||
				(/^[A-Z]{2}$/.test(countryTok) ? countryTok : null);
			if (country) {
				return listing(sym, venue.market, country);
			}
		}
		// Fall through if the middle token is not a known market.
	}
	if (parts.length === 2) {
		parsed = venueFromToken(parts[0]!);
		raw = parts[1]!;
		if (!raw) return null;
	} else if (parts.length === 1) {
		const suffix = raw.match(/\.([A-Z]{1,4})$/);
		if (suffix && SUFFIXES[suffix[1]!]) {
			parsed = SUFFIXES[suffix[1]!];
			raw = raw.slice(0, -(suffix[1]!.length + 1));
			if (!raw) return null;
		}
	} else {
		return null;
	}

	const hint = venueFromExchangeHint(exchangeHint);
	const venue = pickVenue(parsed, hint);
	if (!venue?.country) return null;
	return listing(raw, venue.market, venue.country);
}

/** Stable identity key. Empty when the listing is not fully known. */
export function tickerListingKey(listing: TickerListing | null): string {
	if (!listing) return '';
	return `${listing.country}:${listing.market}:${listing.symbol}`.toLowerCase();
}

/**
 * Preferred stored ticker form: `US:NYSE:JLL` (country:market:symbol).
 * Falls back to the cleaned raw symbol when country/market cannot be resolved.
 */
export function canonicalizeTickerIdentifier(
	symbol: string,
	exchangeHint?: string | null,
): string {
	const listing = resolveTickerListing(symbol, exchangeHint);
	if (listing) return `${listing.country}:${listing.market}:${listing.symbol}`;
	return String(symbol || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, '');
}

/**
 * True when `value` is the canonical country:market:symbol form
 * (or resolves to a full listing via market:symbol / Yahoo suffix).
 */
export function tickerIdentifierIsQualified(value: string): boolean {
	const listing = resolveTickerListing(value);
	if (!listing) return false;
	const parts = String(value || '')
		.trim()
		.split(':')
		.filter(Boolean);
	// Fully stored form, or resolvable market:symbol / SYMBOL.SUFFIX
	return parts.length >= 3 || Boolean(listing.country && listing.market);
}

/** True when stored value is already country:market:symbol. */
export function tickerIdentifierIsFullyQualified(value: string): boolean {
	const parts = String(value || '')
		.trim()
		.split(':')
		.filter(Boolean);
	if (parts.length < 3) return false;
	return resolveTickerListing(value) != null;
}

export function sameTickerListing(
	leftSymbol: string,
	leftExchange: string | null | undefined,
	rightSymbol: string,
	rightExchange: string | null | undefined,
): boolean {
	const left = tickerListingKey(resolveTickerListing(leftSymbol, leftExchange));
	const right = tickerListingKey(resolveTickerListing(rightSymbol, rightExchange));
	return left !== '' && left === right;
}

/** UI label, e.g. "BA (LSE, GB)". Falls back to the raw symbol when the venue is unknown. */
export function formatTickerListing(symbol: string, exchangeHint?: string | null): string {
	const shown = String(symbol || '').trim();
	const listing = resolveTickerListing(shown, exchangeHint);
	if (!listing) {
		const ex = String(exchangeHint || '').trim();
		return ex ? `${shown} (${ex})` : shown;
	}
	return `${listing.symbol} (${listing.market}, ${listing.country})`;
}

/**
 * Markets that appear in Wikipedia "Traded as" rows / `{{EXCHANGE|SYMBOL}}` templates.
 * Keep in sync with VENUES above (display names only — not Yahoo suffixes).
 */
const INFOBOX_TRADED_AS_MARKETS = [
	'NYSE',
	'NASDAQ',
	'NASD',
	'AMEX',
	'NYSEAMERICAN',
	'LSE',
	'LON',
	'TSX',
	'BME',
	'ASX',
	'HKEX',
	'SEHK',
	'HK',
	'XETRA',
	'FRA',
	'TSE',
	'TYO',
	'JPX',
	'SGX',
	'SIX',
	'SWX',
	'SSE',
	'SZSE',
	'KRX',
	'EURONEXT',
	'EPA',
	'PAR',
	'AMS',
	'BIT',
	'MIL',
	'OMX',
	'STO',
	'NSE',
	'BSE',
	'TWSE',
	'TASE',
	'TLV',
	'AIM',
	'OTC',
].join('|');

/**
 * Parse Wikipedia infobox "Traded as" text (and rawHtml / wikitext leftovers).
 *
 * Handles:
 * - `ASX: LLC` / `ASX : LLC` (HTML expand of `{{ASX|LLC}}`)
 * - `{{ASX|LLC}}` leftover templates (exchange = ASX, symbol = LLC — not a legal-form suffix)
 * - Multiple listings separated by commas / newlines
 *
 * Returns fully-qualified ticker ids when the venue is known (`AU:ASX:LLC`).
 */
export function parseInfoboxTradedAsTickers(raw: string): string[] {
	const text = String(raw || '')
		.replace(/\u00a0/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!text) return [];

	const out: string[] = [];
	const seen = new Set<string>();
	const push = (market: string, symbol: string) => {
		const m = String(market || '')
			.trim()
			.toUpperCase()
			.replace(/[^A-Z0-9]/g, '');
		const s = String(symbol || '')
			.trim()
			.toUpperCase()
			.replace(/[^A-Z0-9.\-]/g, '');
		if (!m || !s) return;
		// Guard: bare legal-form tokens are never exchange symbols by themselves here —
		// the exchange token must be a known market (ASX), and the symbol is LLC/ASX/etc.
		const canonical = canonicalizeTickerIdentifier(`${m}:${s}`, m);
		const key = canonical.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		out.push(canonical);
	};

	// `{{ASX|LLC}}` / `{{NYSE|BA}}` — exchange first, symbol second (MediaWiki listing templates).
	const templateRe = /\{\{\s*([A-Za-z][A-Za-z0-9]+)\s*\|\s*([A-Za-z0-9.\-]+)\s*\}\}/g;
	for (const m of text.matchAll(templateRe)) {
		const marketTok = m[1]!;
		if (!venueFromToken(marketTok)) continue;
		push(marketTok, m[2]!);
	}

	// `ASX: LLC` / `NYSE: BA` / `LSE : BP` (HTML strip of linked exchange + symbol).
	const colonRe = new RegExp(
		`\\b((?:${INFOBOX_TRADED_AS_MARKETS}))\\s*:\\s*([A-Z0-9][A-Z0-9.\\-]{0,7})\\b`,
		'gi',
	);
	for (const m of text.matchAll(colonRe)) {
		push(m[1]!, m[2]!);
	}

	return out;
}
