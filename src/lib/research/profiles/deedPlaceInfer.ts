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

/**
 * Canonical state labels for deed titles / overview bullets.
 * Extend as new states are ingested.
 */
export const DEED_STATE_NAMES: Record<string, string> = {
	AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
	CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
	HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
	KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
	MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri',
	MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
	NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio',
	OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
	SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
	VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
	DC: 'District of Columbia',
};

/** Normalize a county label to the bare name key used in TX_DEED_COUNTIES. */
export function countyNameKey(county: string | null | undefined): string {
	return String(county || '')
		.replace(/\s+County\b/i, '')
		.replace(/,\s*[A-Za-z]{2}$/i, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

/** Bare county slug for dedupe keys (`dallas`, `texas`, `bryan`). */
export function countySlugForDedupe(county: string | null | undefined): string {
	return countyNameKey(county).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown';
}

/**
 * 2-letter USPS/ISO state code for deed metadata + dedupe.
 * Accepts `TX` / `Oklahoma` / scraper corpus hints.
 */
export function normalizeDeedStateCode(
	raw: string | null | undefined,
	opts?: { corpus?: string | null },
): string {
	const s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (s) {
		const upper = s.toUpperCase().replace(/\./g, '');
		if (DEED_STATE_NAMES[upper]) return upper;
		for (const [code, name] of Object.entries(DEED_STATE_NAMES)) {
			if (name.toUpperCase() === upper) return code;
		}
		if (/^texas$/i.test(s)) return 'TX';
		if (/^oklahoma$/i.test(s)) return 'OK';
		if (/^[A-Z]{2}$/i.test(s)) return upper;
	}
	const corp = String(opts?.corpus || '').toLowerCase();
	if (!corp) return '';
	if (corp.includes('okcr') || corp.includes('ok-oil') || corp.includes('knowledge-sqlite')) return 'OK';
	if (
		corp.includes('publicsearch') ||
		corp.includes('tyler') ||
		corp.includes('gcclerk') ||
		/\b(dallas|collin|rockwall|denton|bell|bexar|tarrant|harris|travis)\b/.test(corp)
	) {
		return 'TX';
	}
	return '';
}

/** `{County} County` (or Unknown County) for display. */
export function formatDeedCountyLabel(county: string | null | undefined): string {
	const clean = String(county || '')
		.replace(/\s+county$/i, '')
		.replace(/,\s*[A-Za-z]{2}$/i, '')
		.trim();
	return clean ? `${clean} County` : 'Unknown County';
}

/**
 * Canonical deed title / overview heading:
 *   `{State Name} · {County} County: {DocType} {Instrument}`
 * Optional party role suffix: ` (Grantee)`.
 *
 * Keeps Texas · Dallas County vs Oklahoma · Bryan County unambiguous
 * (and Oklahoma · Texas County for the OK county collision).
 */

/** Placeholder clerk/index labels that are not real document types. */
export function isPlaceholderDeedDocType(docType: string | null | undefined): boolean {
	const t = String(docType || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!t) return true;
	return /^(instrument|filing|document|record|deed|unknown|n\/?a|none|other|type)$/i.test(t);
}

/**
 * Normalize clerk / CAD / Ollama instrument_type tokens for Overview land-deed cards.
 * Returns null for placeholders like "Instrument" / "Filing" so callers omit Type
 * rather than emitting a token that fails isStructuredRecordText / Option-1 headers.
 * Preserves OKCR compounds (PAR REL, REL MTG, AGREE, MTG, REL).
 */
export function normalizeDeedDocType(raw: string | null | undefined): string | null {
	let t = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!t || isPlaceholderDeedDocType(t)) return null;
	// Common OKCR / TX index aliases → canonical display tokens.
	const upper = t.toUpperCase();
	const alias: Record<string, string> = {
		RELEASE: 'RELEASE',
		REL: 'REL',
		'PAR REL': 'PAR REL',
		'PARTIAL RELEASE': 'PARTIAL RELEASE',
		'REL MTG': 'REL MTG',
		'RELEASE OF LIEN': 'RELEASE OF LIEN',
		'DEED OF RELEASE': 'DEED OF RELEASE',
		MTG: 'MTG',
		MORTGAGE: 'MTG',
		AGREE: 'AGREE',
		AGREEMENT: 'AGREE',
		'DEED OF TRUST': 'DEED OF TRUST',
		DOT: 'DEED OF TRUST',
		ASSN: 'ASSIGNMENT',
		'ASSN MTG': 'ASSN MTG',
		ASSIGNMENT: 'ASSIGNMENT',
		'ASSIGNMENT OF LIEN': 'ASSIGNMENT OF LIEN',
		WD: 'WARRANTY DEED',
		'WARRANTY DEED': 'WARRANTY DEED',
		QCD: 'QUITCLAIM',
		QUITCLAIM: 'QUITCLAIM',
	};
	if (alias[upper]) return alias[upper];
	if (alias[t]) return alias[t];
	return t;
}

/** Prefer bare instrument id when docType is already shown separately. */
export function normalizeInstrumentForHeading(
	docType: string | null | undefined,
	instrument: string | null | undefined,
): string {
	const dt = String(docType || '').trim();
	let inst = String(instrument || '').trim();
	if (!inst) return '';
	// When a doc type is present, prefer the bare OKCR / TX recorder id so headings
	// never become "REL MTG MTG I-1995-527298".
	if (dt) {
		const okcr = inst.match(/\b(I-\d{4}-\d+)\b/i)?.[1];
		if (okcr) return okcr.toUpperCase().replace(/^I-/i, 'I-');
		const tx = inst.match(/\b(D\d{6,14}|\d{10,14})\b/)?.[1];
		if (tx) return tx.toUpperCase();
		const esc = dt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
		inst = inst.replace(new RegExp(`^${esc}\\s+`, 'i'), '').trim();
		const dtLast = dt.split(/\s+/).pop();
		const instFirst = inst.split(/\s+/)[0];
		if (dtLast && instFirst && dtLast.toUpperCase() === instFirst.toUpperCase()) {
			inst = inst.slice(instFirst.length).trim();
		}
	}
	return inst;
}

export function formatDeedHeading(opts: {
	stateCode?: string | null;
	state?: string | null;
	county?: string | null;
	docType?: string | null;
	instrument?: string | null;
	partyRole?: string | null;
	corpus?: string | null;
}): string {
	const code =
		normalizeDeedStateCode(opts.stateCode || opts.state, { corpus: opts.corpus }) ||
		normalizeDeedStateCode(opts.state, { corpus: opts.corpus });
	const stateLabel =
		(code && DEED_STATE_NAMES[code]) ||
		String(opts.state || '').trim() ||
		(code || 'Unknown State');
	const countyLabel = formatDeedCountyLabel(opts.county);
	const docType = normalizeDeedDocType(opts.docType) || '';
	const instrument = normalizeInstrumentForHeading(docType, opts.instrument);
	const rest = [docType, instrument].filter(Boolean).join(' ');
	const role = String(opts.partyRole || '').trim();
	const base = `${stateLabel} · ${countyLabel}${rest ? `: ${rest}` : ''}`;
	return (role ? `${base} (${role})` : base).replace(/\s+/g, ' ').trim();
}

/**
 * Indexed dedupe / lookup key — never parse titles for joins:
 *   `${stateCode}|${countySlug}|${instrumentNormalized}|${partyRole}`
 * e.g. `OK|texas|I-2026-000306|grantee` vs `TX|dallas|202600259260|grantor`
 */
export function buildDeedInstrumentDedupeKey(opts: {
	stateCode?: string | null;
	state?: string | null;
	county?: string | null;
	instrument?: string | null;
	partyRole?: string | null;
	corpus?: string | null;
}): string {
	const code =
		normalizeDeedStateCode(opts.stateCode || opts.state, { corpus: opts.corpus }) || 'XX';
	const countySlug = countySlugForDedupe(opts.county);
	const inst = String(opts.instrument || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, '') || 'unknown';
	const role = String(opts.partyRole || '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '_') || 'party';
	return `${code}|${countySlug}|${inst}|${role}`;
}

/** True when a land_records title already leads with `Texas ·` / `Oklahoma ·`. */
export function hasDeedStatePlacePrefix(title: string | null | undefined): boolean {
	return /^(Texas|Oklahoma)\s*·\s*/i.test(String(title || '').trim());
}

/** Bare `County:` titles missing the leading `{State} · ` prefix. */
export function isBareCountyDeedTitle(title: string | null | undefined): boolean {
	const t = String(title || '').trim();
	if (!t || hasDeedStatePlacePrefix(t)) return false;
	return /^\[?[A-Z][A-Za-z]*(?:\s+[A-Z][A-Za-z]*)*\s+County\]?\s*:/i.test(t);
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

	// Party-stop lookahead: labeled fields only — do NOT stop on bare \. (breaks U.S. SILICA etc.)
	const labeledArrow =
		body.match(/\bGrantor\s*:\s*(.+?)\s*→\s*Grantee\s*:\s*(.+?)(?=\s*(?:Legal:|Book:|Pages?:|Type:|Recorded:|Detail:|County:|$))/i) ||
		body.match(/\bGrantor\s*:\s*(.+?)\s*→\s*(.+?)(?=\s*(?:Legal:|Book:|Pages?:|Type:|Recorded:|Detail:|County:|$))/i);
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

	// Stop before the next labeled field so "Grantor: X - Grantee: Y - Legal: …"
	// does not swallow Legal/Book into the party name (which made plot text look
	// like a highlight but not a Maps link on Timeline land cards).
	const partyStop =
		'(?=\\s*(?:[-–—·•]\\s*)?(?:Grantor|Grantee|Legal|Book|Pages?|Type|County|Recorded|Instrument|Filing fees|Mortgage|Consideration|Images?|Detail|GF|Inst|Doc\s*Ref)\\s*:|$)';
	const mg = body.match(new RegExp(`\\bGrantor\\s*:\\s*(.+?)${partyStop}`, 'i'));
	const mr = body.match(new RegExp(`\\bGrantee\\s*:\\s*(.+?)${partyStop}`, 'i'));
	if (mg) grantor = splitDeedCoParties(mg[1]!).join('; ');
	if (mr) grantee = splitDeedCoParties(mr[1]!).join('; ');
	return { grantor, grantee };
}


/** One recorder index Key: value (portal labels vary by county/state). */
export type DeedIndexRefPair = { key: string; value: string };

/**
 * Flexible index refs peeled from Legal / Record blobs.
 * `pairs` is the source of truth (ordered, non-blank only).
 * Convenience fields mirror common TX/OK labels when present.
 */
export type DeedIndexRefs = {
	pairs: DeedIndexRefPair[];
	gf: string;
	docRef: string;
	inst: string;
	book: string;
	page: string;
	/** Land description left after peeling index refs (may be empty). */
	remainder: string;
};

/** Canonical display labels for known recorder index keys (aliases → label). */
const DEED_INDEX_KEY_CANON: Record<string, string> = {
	gf: 'GF',
	'g/f': 'GF',
	'guarantee file': 'GF',
	'doc ref': 'Doc Ref',
	'document ref': 'Doc Ref',
	'document reference': 'Doc Ref',
	'doc reference': 'Doc Ref',
	inst: 'Inst',
	instrument: 'Inst',
	'instrument no': 'Inst',
	'instrument number': 'Inst',
	'instrument #': 'Inst',
	'instr': 'Inst',
	book: 'Book',
	bk: 'Book',
	page: 'Page',
	pages: 'Page',
	pg: 'Page',
	pgs: 'Page',
	volume: 'Volume',
	vol: 'Volume',
	'film code': 'Film Code',
	film: 'Film Code',
	'reception no': 'Reception No',
	'reception #': 'Reception No',
	'reception number': 'Reception No',
	reception: 'Reception No',
	cfn: 'CFN',
	'clerk file': 'CFN',
	'clerk file number': 'CFN',
	'clerk file #': 'CFN',
	'document number': 'Document Number',
	'document no': 'Document Number',
	'document #': 'Document Number',
	'doc no': 'Document Number',
	'doc #': 'Document Number',
	'doc num': 'Document Number',
	'entry no': 'Entry No',
	'entry number': 'Entry No',
	'entry #': 'Entry No',
	'file no': 'File No',
	'file number': 'File No',
	'file #': 'File No',
	'cabinet': 'Cabinet',
	'slide': 'Slide',
	'map book': 'Map Book',
	'plat book': 'Plat Book',
	'image': 'Image',
	'image #': 'Image',
};

/** Keys that are deed body / parties / place — never treated as index refs. */
const DEED_INDEX_KEY_BLOCKLIST =
	/^(?:legal|survey|grantor|grantee|type|recorded|recording|consideration|filing\s*fees?|mortgage|images?|detail|location|parties|county|state|city|town|subdivision|lot|block|section|township|range|acres|name|reference|refere)$/i;

function looksLikeRecorderIndexKey(k: string): boolean {
	if (DEED_INDEX_KEY_CANON[k.toLowerCase()]) return true;
	if (DEED_INDEX_KEY_BLOCKLIST.test(k)) return false;
	// Never treat parcel / party labels as index keys.
	if (
		/\b(?:subdivision|lot|block|survey|grantor|grantee|name|city|town|acres|section|township|range|condominium|addition|estate|phase)\b/i.test(
			k,
		)
	) {
		return false;
	}
	// Flexible portal keys: must look like a recorder index label (or short code).
	return (
		/\b(?:no|num|number|#|code|ref|reference|file|id|vol|volume|book|page|film|cabinet|slide|reception|entry|cfn|gf|inst|instrument|doc|document|image|map|plat)\b/i.test(
			k,
		) || /^(?:[A-Z]{2,6})$/.test(k)
	);
}

function canonDeedIndexKey(raw: string): string | null {
	const k = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[-–—]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!k || k.length > 40) return null;
	if (DEED_INDEX_KEY_BLOCKLIST.test(k)) return null;
	if (!looksLikeRecorderIndexKey(k)) return null;
	const hit = DEED_INDEX_KEY_CANON[k.toLowerCase()];
	if (hit) return hit;
	if (!/^[A-Za-z][A-Za-z0-9/#'(). -]{0,36}$/.test(k)) return null;
	if (!/[A-Za-z]{2}/.test(k)) return null;
	return k
		.split(/\s+/)
		.map((w) => {
			if (/^(?:GF|CFN|ID|#)$/i.test(w)) return w.toUpperCase();
			if (w.length <= 3 && /^(?:no|num|#)$/i.test(w)) return w[0]!.toUpperCase() + w.slice(1).toLowerCase();
			return w[0]!.toUpperCase() + w.slice(1).toLowerCase();
		})
		.join(' ');
}

function isBlankIndexValue(v: string): boolean {
	return !v || /^(?:n\/?a|none|null|unknown|—|-|\.|see\s+instrument)?$/i.test(v);
}

function pushIndexPair(pairs: DeedIndexRefPair[], keyRaw: string, valueRaw: string): void {
	const key = canonDeedIndexKey(keyRaw);
	const value = String(valueRaw || '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^[,;:·•|/]+|[,;:·•|/]+$/g, '')
		.trim();
	if (!key || isBlankIndexValue(value)) return;
	// Prefer first non-blank for a given key (Doc Ref before later Inst alias collision handled separately).
	if (pairs.some((p) => p.key.toLowerCase() === key.toLowerCase())) return;
	pairs.push({ key, value });
}

function pairValue(pairs: DeedIndexRefPair[], ...labels: string[]): string {
	const want = new Set(labels.map((l) => l.toLowerCase()));
	return pairs.find((p) => want.has(p.key.toLowerCase()))?.value || '';
}

/**
 * Peel recorder index Key: value pairs out of a Legal / Record / summary blob.
 * Portal labels vary (GF, Doc Ref, Inst, Book, Page, Volume, CFN, Reception No, …).
 * Example: `GF: 9602996; Doc Ref: Inst: 914988 Book: 02460 Page: 2066`
 */
export function extractDeedIndexRefs(raw: string): DeedIndexRefs {
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	const pairs: DeedIndexRefPair[] = [];

	// Nested `Doc Ref: Inst: 914988` → both Doc Ref and Inst with the same id.
	const docRefInst = s.match(
		/\bDoc(?:ument)?\s*Ref(?:erence)?\s*:\s*Inst(?:rument)?\s*:?\s*([0-9A-Za-z][0-9A-Za-z\-]*)/i,
	);
	if (docRefInst) {
		pushIndexPair(pairs, 'Doc Ref', docRefInst[1]!);
		pushIndexPair(pairs, 'Inst', docRefInst[1]!);
		s = s.replace(docRefInst[0], ' ');
	}

	// Generic `Key: value` — known aliases + other short recorder labels.
	const kvRe =
		/\b([A-Za-z][A-Za-z0-9/#'(). -]{0,36}?)\s*:\s*([0-9A-Za-z][0-9A-Za-z./#\-]{0,48})/g;
	kvRe.lastIndex = 0;
	let m: RegExpExecArray | null;
	const consumed: string[] = [];
	while ((m = kvRe.exec(s))) {
		const keyRaw = m[1]!.trim();
		const valRaw = m[2]!.trim();
		if (!canonDeedIndexKey(keyRaw)) continue;
		pushIndexPair(pairs, keyRaw, valRaw);
		consumed.push(m[0]);
	}
	for (const c of consumed) s = s.replace(c, ' ');

	// Compact forms without colon: GF 9602996 / Inst 914988 / Book 02460 / Page 2066
	const compact: Array<[string, RegExp]> = [
		['GF', /\bGF\b\s+([0-9A-Za-z][0-9A-Za-z\-]*)/i],
		['Inst', /\bInst\b\s+([0-9A-Za-z][0-9A-Za-z\-]*)/i],
		['Book', /\bBook\b\s+(\d[\d\-]*)/i],
		['Page', /\bPages?\b\s+(\d[\d\-]*)/i],
		['Volume', /\bVol(?:ume)?\b\s+(\d[\d\-]*)/i],
		['CFN', /\bCFN\b\s+([0-9A-Za-z][0-9A-Za-z\-]*)/i],
	];
	for (const [key, re] of compact) {
		const hit = s.match(re);
		if (!hit) continue;
		pushIndexPair(pairs, key, hit[1]!);
		s = s.replace(hit[0], ' ');
	}

	const peeledAny = pairs.length > 0;
	let remainder = s
		.replace(/^(?:Legal|Survey|Record)\s*:\s*/i, '')
		.replace(/\bDoc(?:ument)?\s*Ref(?:erence)?\s*:?\s*/gi, ' ')
		.trim();
	if (peeledAny) {
		remainder = remainder
			.replace(/\b(?:GF|Doc(?:ument)?\s*Ref(?:erence)?|Inst(?:rument)?|Book|Pages?|Vol(?:ume)?|CFN|Reception|Film(?:\s*Code)?|Entry|File|Cabinet|Slide)\b\s*:?/gi, ' ')
			.replace(/[;,:|/·•]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
	} else {
		remainder = remainder.replace(/\s+/g, ' ').trim();
	}
	if (/^(?:see instrument|unknown|long description|n\/?a|none)?$/i.test(remainder)) {
		remainder = '';
	}

	return {
		pairs,
		gf: pairValue(pairs, 'GF'),
		docRef: pairValue(pairs, 'Doc Ref'),
		inst: pairValue(pairs, 'Inst'),
		book: pairValue(pairs, 'Book'),
		page: pairValue(pairs, 'Page'),
		remainder,
	};
}

/** Display only non-blank pairs: `GF: 9602996 · Doc Ref: 914988 · Inst: 914988 · Book: 02460 · Page: 2066`. */
export function formatDeedIndexRefsBit(
	refs: Pick<DeedIndexRefs, 'pairs' | 'gf' | 'docRef' | 'inst' | 'book' | 'page'> | DeedIndexRefPair[],
): string {
	const pairs: DeedIndexRefPair[] = Array.isArray(refs)
		? refs
		: Array.isArray(refs.pairs) && refs.pairs.length
			? refs.pairs
			: [
					{ key: 'GF', value: refs.gf || '' },
					{ key: 'Doc Ref', value: refs.docRef || '' },
					{ key: 'Inst', value: refs.inst || '' },
					{ key: 'Book', value: refs.book || '' },
					{ key: 'Page', value: refs.page || '' },
				];
	const preferred = [
		'GF',
		'Doc Ref',
		'Inst',
		'Document Number',
		'Reception No',
		'CFN',
		'File No',
		'Entry No',
		'Film Code',
		'Volume',
		'Book',
		'Page',
		'Cabinet',
		'Slide',
		'Map Book',
		'Plat Book',
		'Image',
	];
	const rank = (key: string) => {
		const i = preferred.findIndex((k) => k.toLowerCase() === key.toLowerCase());
		return i >= 0 ? i : preferred.length + 1;
	};
	return pairs
		.filter((p) => p.key && !isBlankIndexValue(p.value))
		.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key))
		.map((p) => `${p.key}: ${p.value}`)
		.join(' · ');
}

/** Recorder placeholders that are not a mappable parcel description. */
export function isPlaceholderDeedLegal(legal: string | null | undefined): boolean {
	const t = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!t) return true;
	return /^(?:see\s+instrument|see\s+deed|see\s+document|see\s+file|long\s+description|unknown|n\/?a|none|—|-)$/i.test(
		t,
	);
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
	// Peel GF / Doc Ref / Inst / Book / Page into index-ref fields; keep land text only.
	const peeled = extractDeedIndexRefs(s);
	if (peeled.pairs.length) {
		s = peeled.remainder;
		if (!s) return '';
	}
	// Midland/PublicSearch often indexes Legal as "SEE INSTRUMENT" — not a parcel.
	if (isPlaceholderDeedLegal(s)) return '';
	s = s
		.replace(/\bSub(?:division)?\s*\/\s*Con\b/gi, 'Subdivision')
		.replace(/\bSubdivision\s*[-–—]\s*Name\s*:/gi, 'Subdivision:')
		.replace(/\bSub\/Con\s*:/gi, 'Subdivision:')
		// TX PublicSearch / Grayson-style: drop clerk "Survey- Name:" wrapper; keep the text.
		.replace(/\bSurvey-\s*Name\s*:\s*/gi, '')
		.replace(/\bSurvey-\s*(?=Acres\s*:)/gi, '')
		// PublicSearch dumps CITY: IRVING / CITY: FRISCO into Legal — not parcel text.
		.replace(/\bCITY\s*:\s*[^;,.]*/gi, '')
		// Orphan "Subdivision- CITY: FRISCO SURVEY" / Town stubs with no Name/Lot.
		.replace(
			/;?\s*Subdivision\s*[-–—]?\s*(?:CITY|TOWN|COUNTY)\s*:?\s*[^;]*/gi,
			'',
		)
		.replace(/,\s*,+/g, ',')
		.replace(/\.\s*,/g, ',')
		.replace(/\s{2,}/g, ' ')
		.replace(/\s+([,;])/g, '$1')
		.replace(/;\s*;+/g, ';')
		.replace(/^[;,.\s]+|[;,.\s]+$/g, '')
		.trim();
	// Drop trailing Reference - … and incomplete tokens like "Subdivi." / "Refere"
	s = s.replace(/\s*,?\s*Reference\s*[-–—:]\s*.*$/i, '').trim();
	s = s.replace(/\bRefere\w*$/i, '').trim();
	s = s.replace(/\b(?:Reference|Subdivision|Lot|Block|Section)\s*[-–—:]?\s*$/i, '').trim();
	s = s.replace(/\bSubdivi\.?$/i, '').trim();
	s = s.replace(/;?\s*Survey-\s*\.?\s*$/i, '').trim();
	s = s.replace(/\bSurvey-\s*\.?\s*$/i, '').trim();
	return s.slice(0, 480);
}

/** Parsed Oklahoma/Texas-style PLSS section-township-range (+ optional quarters). */
export type PlssParts = {
	section: number;
	township: number;
	townshipDir: 'N' | 'S';
	range: number;
	rangeDir: 'E' | 'W';
	/** Canonical quarter tokens: NE4, NW4, SE4, SW4, N2, S2, E2, W2 (order preserved). */
	quarters: string[];
};

const PLSS_QTR_TOKEN_RE = /\b((?:NE|NW|SE|SW)\s*1?\s*\/?\s*4|(?:NE|NW|SE|SW)4?|[NSEW]2|¼)\b/gi;

/** Canonicalize a quarter token: NE / NE/4 / NE1/4 / ¼ → NE4; N2 stays N2. */
export function canonicalizePlssQuarter(raw: string): string | null {
	let t = String(raw || '')
		.toUpperCase()
		.replace(/\s+/g, '')
		.replace(/¼/g, '1/4')
		.replace(/1\/4|\/4/g, '4');
	if (/^(NE|NW|SE|SW)$/.test(t)) return `${t}4`;
	if (/^(NE|NW|SE|SW)4$/.test(t)) return t;
	if (/^[NSEW]2$/.test(t)) return t;
	return null;
}

/**
 * Parse common PLSS spellings into parts:
 * - OKCR: `S30 T06S R09E NE`
 * - Deed: `NE/4 S30-T6S-R9E, IM` / `NE1/4 Sec 30, T6S, R9E, IM`
 * - Compact: `30-06S-09E NE`
 */
export function parsePlssParts(raw: string): PlssParts | null {
	const text = normalizeDeedLegalDescription(raw)
		.toUpperCase()
		.replace(/¼/g, '1/4')
		.replace(/,/g, ' ')
		.replace(/\bINDIAN\s+MERIDIAN\b|\bIM\b/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!text) return null;

	const quarters: string[] = [];
	const collectQuarters = (chunk: string) => {
		PLSS_QTR_TOKEN_RE.lastIndex = 0;
		let qm: RegExpExecArray | null;
		while ((qm = PLSS_QTR_TOKEN_RE.exec(chunk))) {
			const c = canonicalizePlssQuarter(qm[1] || '');
			if (c && !quarters.includes(c)) quarters.push(c);
		}
	};

	// STR core: S/Sec 30 … T/Twp 06 S … R/Rng 09 E  (dirs optional on letter)
	const strRe =
		/(?:(?:SEC(?:TION)?\.?|S)\s*)?(\d{1,2})\s*[-–—]?\s*(?:T(?:WP|OWNSHIP)?\.?\s*)?0?(\d{1,2})\s*([NS])\s*[-–—]?\s*(?:R(?:NG|ANGE)?\.?\s*)?0?(\d{1,2})\s*([EW])\b/;
	let m = text.match(strRe);
	if (!m) {
		// Compact 30-06S-09E
		m = text.match(/\b(\d{1,2})\s*[-–—]\s*0?(\d{1,2})([NS])\s*[-–—]\s*0?(\d{1,2})([EW])\b/);
	}
	if (!m) return null;

	const section = Number(m[1]);
	const township = Number(m[2]);
	const townshipDir = m[3] as 'N' | 'S';
	const range = Number(m[4]);
	const rangeDir = m[5] as 'E' | 'W';
	if (!section || !township || !range) return null;

	// Quarters may lead (`NE/4 S30…`) or trail (`… R09E NE`)
	const before = text.slice(0, m.index ?? 0);
	const after = text.slice((m.index ?? 0) + m[0].length);
	collectQuarters(before);
	collectQuarters(after);

	return { section, township, townshipDir, range, rangeDir, quarters };
}

/**
 * Exact-match key across recorder spellings.
 * `S30 T06S R09E NE` / `NE/4 S30-T6S-R9E IM` → `30-T6S-R9E-NE4`
 */
export function normalizePlssCanonical(raw: string): string | null {
	const p = parsePlssParts(raw);
	if (!p) return null;
	const q = p.quarters.length ? `-${p.quarters.join('')}` : '';
	return `${p.section}-T${p.township}${p.townshipDir}-R${p.range}${p.rangeDir}${q}`;
}

/** True when two legal strings resolve to the same PLSS canonical key. */
export function plssLegalsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
	const ca = normalizePlssCanonical(String(a || ''));
	const cb = normalizePlssCanonical(String(b || ''));
	if (ca && cb) return ca === cb;
	const na = normalizeDeedLegalDescription(a).toUpperCase();
	const nb = normalizeDeedLegalDescription(b).toUpperCase();
	return Boolean(na && nb && na === nb);
}

/**
 * Human / Maps search form.
 * Example: `NE 1/4 of Section 30, Township 6 South, Range 9 East, Indian Meridian`
 * (Indian Meridian appended for Oklahoma).
 */
export function formatPlssHumanReadable(
	raw: string,
	opts?: { county?: string | null; state?: string | null },
): string | null {
	const p = parsePlssParts(raw);
	if (!p) return null;
	const twpDir = p.townshipDir === 'N' ? 'North' : 'South';
	const rngDir = p.rangeDir === 'E' ? 'East' : 'West';
	const qLabels = p.quarters.map((q) => {
		if (/^[NSEW]2$/.test(q)) {
			const d = q[0] === 'N' ? 'North' : q[0] === 'S' ? 'South' : q[0] === 'E' ? 'East' : 'West';
			return `${d} 1/2`;
		}
		const d = q.slice(0, 2);
		const name =
			d === 'NE' ? 'Northeast'
			: d === 'NW' ? 'Northwest'
			: d === 'SE' ? 'Southeast'
			: 'Southwest';
		return `${name} 1/4`;
	});
	const head = qLabels.length ? `${qLabels.join(' of ')} of ` : '';
	const core = `${head}Section ${p.section}, Township ${p.township} ${twpDir}, Range ${p.range} ${rngDir}`;
	const state = String(opts?.state || '')
		.replace(/\s+/g, ' ')
		.trim();
	const isOk = !state || /^OK(?:LAHOMA)?$/i.test(state);
	const withMeridian = isOk ? `${core}, Indian Meridian` : core;
	const county = String(opts?.county || '')
		.replace(/,\s*[A-Za-z]{2}$/i, '')
		.trim();
	const stNice =
		/^OK$/i.test(state) ? 'Oklahoma'
		: /^TX$/i.test(state) ? 'Texas'
		: state;
	return [withMeridian, county || null, stNice || null].filter(Boolean).join(', ');
}

/**
 * Maps query for a Legal parcel: prefer expanded PLSS (+ IM for OK); else raw + place.
 */
export function landLegalMapsQueryFromParts(
	legal: string,
	county: string | null | undefined,
	state: string | null | undefined = 'Oklahoma',
): string | null {
	const raw = normalizeDeedLegalDescription(legal);
	if (!raw) return null;
	const human = formatPlssHumanReadable(raw, { county, state });
	if (human && human.length >= 8) return human;
	const st = String(state || '').trim();
	const stNice = /^OK$/i.test(st) ? 'Oklahoma' : /^TX$/i.test(st) ? 'Texas' : st;
	const place = [raw, county || null, stNice || null].filter(Boolean).join(', ');
	return place.length >= 8 ? place : null;
}
