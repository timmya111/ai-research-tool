/**
 * Pure helpers for deed place (State · County) inference and party/legal cleanup.
 * Safe to import from client components — no DB / Node-only deps.
 */

/** Texas counties commonly present in PublicSearch / Tyler deed feeds. */
export const TX_DEED_COUNTIES = new Set(
	[
		'anderson',
		'angelina',
		'aransas',
		'austin',
		'bastrop',
		'bell',
		'bexar',
		'brazoria',
		'brazos',
		'burnet',
		'cameron',
		'chambers',
		'collin',
		'comal',
		'coryell',
		'dallas',
		'denton',
		'el paso',
		'ellis',
		'fort bend',
		'galveston',
		'grayson',
		'gregg',
		'guadalupe',
		'harris',
		'hays',
		'henderson',
		'hidalgo',
		'hood',
		'hunt',
		'jefferson',
		'johnson',
		'kaufman',
		'kendall',
		'lubbock',
		'mclennan',
		'midland',
		'montgomery',
		'nueces',
		'parker',
		'potter',
		'randall',
		'rockwall',
		'smith',
		'tarrant',
		'travis',
		'victoria',
		'walker',
		'wichita',
		'williamson',
		'wise',
	].map((s) => s.toLowerCase()),
);

const CAPACITY_SUFFIX_RE =
	/\s*,?\s*(?:general partner|limited partner|managing member|authorized signatory|authorized agent|as trustee(?: for .+)?|successor trustee(?: to .+)?|trustee(?: for .+)?|attorney[- ]in[- ]fact|individually|a single (?:man|woman)|husband and wife|aka\b.*|fka\b.*|nka\b.*|dba\b.*)\s*$/i;

const ROLE_PREFIX_RE = /^(?:grantor|grantee|borrower|lender|buyer|seller|mortgagor|mortgagee)\s*:\s*/i;

/** Normalize a county label to the bare name key used in TX_DEED_COUNTIES. */
export function countyNameKey(county: string | null | undefined): string {
	return String(county || '')
		.replace(/\s+County\b/i, '')
		.replace(/,\s*[A-Za-z]{2}$/i, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

export function isKnownTexasDeedCounty(county: string | null | undefined): boolean {
	const key = countyNameKey(county);
	if (!key) return false;
	if (TX_DEED_COUNTIES.has(key)) return true;
	// Also accept full "Dallas County" style
	return TX_DEED_COUNTIES.has(key.replace(/\s+county$/i, ''));
}

/** OKCR instruments are I-YYYY-NNNNNN. */
export function isOkcrInstrumentId(instrument: string | null | undefined): boolean {
	return /^I-\d{4}-\d+$/i.test(String(instrument || '').trim());
}

/**
 * Texas PublicSearch / Tyler style ids: long numeric YYYY… or county letter+digits (e.g. D225237104).
 * Never treat these as Oklahoma.
 */
export function isTexasStyleInstrumentId(instrument: string | null | undefined): boolean {
	const id = String(instrument || '').trim();
	if (!id || isOkcrInstrumentId(id)) return false;
	if (/^D\d{6,}$/i.test(id)) return true;
	if (/^\d{8,14}$/.test(id)) return true;
	return false;
}

/**
 * Deterministic state from county + instrument format.
 * Never let a bare instrument id default to Oklahoma when the county is a known TX county
 * or the instrument uses TX PublicSearch / Tyler numbering.
 */
export function inferDeedStateFromCountyInstrument(opts: {
	county?: string | null;
	instrument?: string | null;
	blob?: string | null;
	namedState?: string | null;
}): string {
	const named = String(opts.namedState || '').trim();
	if (named) return named;

	const blob = String(opts.blob || '');
	const county =
		opts.county ||
		blob.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+County)\b/)?.[1] ||
		'';
	const instrument = String(opts.instrument || '').trim();

	if (isOkcrInstrumentId(instrument)) return 'Oklahoma';
	if (isTexasStyleInstrumentId(instrument)) return 'Texas';
	if (isKnownTexasDeedCounty(county)) return 'Texas';

	// County name alone against known TX set (even without "County" suffix in opts.county)
	if (isKnownTexasDeedCounty(county)) return 'Texas';

	if (/\bI-\d{4}-\d+\b/i.test(blob)) return 'Oklahoma';
	if (
		/\b(?:Dallas|Denton|Collin|Tarrant|Harris|Travis|Bexar|Hays|Kendall|Montgomery|Rockwall)\s+County\b/i.test(
			blob,
		) &&
		/\b(?:\d{8,14}|D\d{6,})\b/i.test(blob)
	) {
		return 'Texas';
	}
	return '';
}

/** Strip Grantor:/Grantee: labels and capacity / FKA / DBA suffixes for matching + display. */
export function cleanDeedPartyName(raw: string): string {
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s || s === '—') return s;
	s = s.replace(ROLE_PREFIX_RE, '');
	// Peel repeated capacity / aka tails
	for (let i = 0; i < 4; i++) {
		const next = s.replace(CAPACITY_SUFFIX_RE, '').replace(/\s+,+\s*$/, '').trim();
		if (next === s) break;
		s = next;
	}
	return s
		.replace(/^\s*→\s*|\s*→\s*$/g, '')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

/**
 * Split a Grantor or Grantee side into co-parties.
 * Call after splitting on → so role labels and capacities do not leak across sides.
 */
export function splitDeedCoParties(side: string): string[] {
	const raw = String(side || '').trim();
	if (!raw || raw === '—') return [];
	return raw
		.split(/\s*;\s*/)
		.map((p) => cleanDeedPartyName(p))
		.filter((p) => p && p !== '—' && p.length >= 2);
}

/**
 * Parse Grantor → Grantee, splitting on the arrow first, then cleaning each side.
 * Returns cleaned joined strings (still `; `-separated for multi-party).
 */
export function parseCleanDeedParties(summary: string): { grantor: string; grantee: string } {
	const body = String(summary || '')
		.replace(/\bExact name match on[^.]*\.\s*/gi, '')
		.replace(/\s+/g, ' ')
		.trim();
	let grantor = '';
	let grantee = '';

	const labeledArrow =
		body.match(/\bGrantor\s*:\s*(.+?)\s*→\s*Grantee\s*:\s*(.+?)(?=\s*(?:Legal:|Book:|Pages?:|Type:|Recorded:|Detail:|$|\.))/i) ||
		body.match(/\bGrantor\s*:\s*(.+?)\s*→\s*(.+?)(?=\s*(?:Legal:|Book:|Pages?:|Type:|Recorded:|Detail:|$|\.))/i);
	if (labeledArrow) {
		grantor = splitDeedCoParties(labeledArrow[1]!).join('; ');
		grantee = splitDeedCoParties(labeledArrow[2]!).join('; ');
		return { grantor, grantee };
	}

	const bareArrow = body.match(/^(.+?)\s*→\s*(.+)$/);
	if (bareArrow && !/Legal:/i.test(bareArrow[1]!)) {
		grantor = splitDeedCoParties(bareArrow[1]!.replace(ROLE_PREFIX_RE, '')).join('; ');
		grantee = splitDeedCoParties(bareArrow[2]!.replace(ROLE_PREFIX_RE, '')).join('; ');
		return { grantor, grantee };
	}

	const mg = body.match(/\bGrantor\s*:\s*([^.\n]+)/i);
	const mr = body.match(/\bGrantee\s*:\s*([^.\n]+)/i);
	if (mg) grantor = splitDeedCoParties(mg[1]!).join('; ');
	if (mr) grantee = splitDeedCoParties(mr[1]!).join('; ');
	return { grantor, grantee };
}

/**
 * Normalize TX PublicSearch legal / parcel strings:
 * - collapse doubled punctuation
 * - unify Subdivision- Name / Sub/Con keys
 * - avoid mid-phrase duplication when Legal already appears in the title
 */
export function normalizeDeedLegalDescription(legal: string | null | undefined): string {
	let s = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	s = s
		.replace(/\bSub(?:division)?\s*\/\s*Con\b/gi, 'Subdivision')
		.replace(/\bSubdivision\s*[-–—]\s*Name\s*:/gi, 'Subdivision:')
		.replace(/\bSub\/Con\s*:/gi, 'Subdivision:')
		.replace(/,\s*,+/g, ',')
		.replace(/\.\s*,/g, ',')
		.replace(/\s{2,}/g, ' ')
		.replace(/\s+([,;])/g, '$1')
		.trim();
	// Drop trailing incomplete tokens like "Reference -" / "Subdivi."
	s = s.replace(/\b(?:Reference|Subdivision|Lot|Block|Section)\s*[-–—:]?\s*$/i, '').trim();
	s = s.replace(/\bSubdivi\.?$/i, '').trim();
	return s.slice(0, 480);
}
