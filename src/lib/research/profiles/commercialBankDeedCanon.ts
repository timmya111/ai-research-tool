/**
 * Bare "Commercial Bank" deed disambiguation.
 *
 * Clerk indexes often omit charter/city qualifiers. Never let a bare
 * "COMMERCIAL BANK" / OKCR "COMMERCIAL, BANK" attach to the Swiss
 * ICB Financial Group Holdings AG (Wikidata Q5969372) or to Muskogee
 * Commercial Bank and Trust (FDIC #4154, ended 1993) on modern TX/OK filings.
 *
 * Routing:
 *   - Texas counties / "Commercial Bank of Texas…" → firm:commercial-bank-of-texas-na (FDIC #1209)
 *   - Bryan / Adair (and nearby SE OK) bare "Commercial Bank" → firm:commercial-bank-oklahoma
 *   - Muskogee County pre-1994 / "Commercial Bank and Trust…" → Muskogee #4154 (unchanged)
 */
import { normalizeText } from '@/lib/research/profiles/normalize';

export const COMMERCIAL_BANK_OF_TEXAS_NA_SLUG = 'firm:commercial-bank-of-texas-na';
export const COMMERCIAL_BANK_OKLAHOMA_SLUG = 'firm:commercial-bank-oklahoma';
export const COMMERCIAL_BANK_MUSKOGEE_SLUG = 'firm:commercial-bank-and-trust-company-muskogee';
/** Deleted Swiss false-align hub — never prefer. */
export const COMMERCIAL_BANK_SWISS_FALSE_SLUG = 'firm:commercial-bank';

const TX_CB_PARTY_NORMS = new Set(
	[
		'commercial bank',
		'commercial bank of texas',
		'commercial bank of texas na',
		'commercial bank of texas n a',
		'commercial bank of texas national association',
		'cbtx',
	].map((s) => normalizeText(s)),
);

const OK_BARE_NORMS = new Set(['commercial bank'].map((s) => normalizeText(s)));

const MUSKOGEE_NORMS = new Set(
	[
		'commercial bank and trust company',
		'commercial bank and trust',
		'commercial bank & trust',
		'commercial bank & trust co of muskogee',
		'commercial bank and trust co of muskogee',
	].map((s) => normalizeText(s)),
);

const TX_COUNTIES = new Set(
	[
		'dallas',
		'tarrant',
		'collin',
		'denton',
		'rockwall',
		'kaufman',
		'ellis',
		'nacogdoches',
		'angelina',
		'cherokee',
		'houston',
		'montgomery',
		'harris',
		'travis',
		'bexar',
		'medina',
		'mckinney',
	].map((s) => normalizeText(s)),
);

const OK_SE_COUNTIES = new Set(
	['bryan', 'adair', 'cherokee', 'sequoyah', 'delaware', 'mayes', 'wagoner', 'muskogee', 'mcintosh'].map((s) =>
		normalizeText(s),
	),
);

function countyKey(raw: string | null | undefined): string {
	return normalizeText(String(raw || ''))
		.replace(/\bcounty\b/g, '')
		.replace(/\bok\b|\boklahoma\b|\btx\b|\btexas\b/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function stateKey(raw: string | null | undefined): string {
	const s = String(raw || '')
		.trim()
		.toUpperCase();
	if (!s) return '';
	if (s === 'OKLAHOMA' || s === 'OK') return 'OK';
	if (s === 'TEXAS' || s === 'TX') return 'TX';
	if (/^[A-Z]{2}$/.test(s)) return s;
	return '';
}

export function isCommercialBankDeedPartyName(raw: string): boolean {
	const name = String(raw || '').trim();
	if (!name) return false;
	const norm = normalizeText(name);
	if (TX_CB_PARTY_NORMS.has(norm) || OK_BARE_NORMS.has(norm) || MUSKOGEE_NORMS.has(norm)) return true;
	if (/^commercial\s+bank(?:\s+of\s+texas(?:\s*,?\s*n\.?\s*a\.?)?)?$/i.test(name)) return true;
	if (/^commercial\s+bank\s+and\s+trust/i.test(name)) return true;
	return false;
}

export type CommercialBankGeoHint = {
	county?: string | null;
	state?: string | null;
	text?: string | null;
};

function inferState(hint: CommercialBankGeoHint): string {
	const fromState = stateKey(hint.state);
	if (fromState) return fromState;
	const blob = `${hint.county || ''} ${hint.text || ''}`;
	if (/\btexas\b|\btx\b/i.test(blob) || /dallas\s+county|tarrant\s+county|publicsearch/i.test(blob)) return 'TX';
	if (/\boklahoma\b|\bok\b/i.test(blob) || /okcr|bryan\s+county|adair\s+county/i.test(blob)) return 'OK';
	return '';
}

/**
 * Prefer the correct Commercial Bank charter among exact-name hits.
 * Returns filtered hits (0, 1, or original multi when still ambiguous).
 */
export function preferCommercialBankAmongHits(
	partyName: string,
	hits: string[],
	slugById: Map<string, string>,
	hint: CommercialBankGeoHint = {},
): string[] {
	if (!hits.length) return hits;
	if (!isCommercialBankDeedPartyName(partyName)) return hits;

	const norm = normalizeText(partyName);
	const county = countyKey(hint.county);
	const state = inferState(hint);
	const blob = `${hint.county || ''} ${hint.text || ''} ${partyName}`;

	const bySlug = new Map<string, string>();
	for (const id of hits) {
		const slug = slugById.get(id) || '';
		if (slug) bySlug.set(slug, id);
	}

	// Never keep the deleted Swiss false-align slug if it somehow reappears.
	hits = hits.filter((id) => slugById.get(id) !== COMMERCIAL_BANK_SWISS_FALSE_SLUG);
	if (!hits.length) return hits;

	if (MUSKOGEE_NORMS.has(norm) || /and\s+trust/i.test(partyName)) {
		const musk = bySlug.get(COMMERCIAL_BANK_MUSKOGEE_SLUG);
		if (musk) return [musk];
	}

	if (
		/of\s+texas/i.test(partyName) ||
		state === 'TX' ||
		TX_COUNTIES.has(county) ||
		/\bdallas\b|\btarrant\b|\bnacogdoches\b/i.test(blob)
	) {
		const tx = bySlug.get(COMMERCIAL_BANK_OF_TEXAS_NA_SLUG);
		if (tx) return [tx];
	}

	if (state === 'OK' || OK_SE_COUNTIES.has(county) || /\bbryan\b|\badair\b|okcr/i.test(blob)) {
		// Pre-1994 Muskogee instrument year can still prefer #4154 when named with Trust.
		if (/and\s+trust/i.test(partyName)) {
			const musk = bySlug.get(COMMERCIAL_BANK_MUSKOGEE_SLUG);
			if (musk) return [musk];
		}
		const ok = bySlug.get(COMMERCIAL_BANK_OKLAHOMA_SLUG);
		if (ok) return [ok];
	}

	// Bare commercial bank with multiple hits — drop Swiss/ICB if present; keep US only.
	const filtered = hits.filter((id) => {
		const slug = slugById.get(id) || '';
		return (
			slug === COMMERCIAL_BANK_OF_TEXAS_NA_SLUG ||
			slug === COMMERCIAL_BANK_OKLAHOMA_SLUG ||
			slug === COMMERCIAL_BANK_MUSKOGEE_SLUG
		);
	});
	return filtered.length ? filtered : hits;
}
