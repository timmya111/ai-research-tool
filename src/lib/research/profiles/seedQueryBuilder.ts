/**
 * Dual-mode seed query builder (person kinship/heritage vs corporate ownership).
 * Strict ≤36 deduped queries; no Ollama.
 *
 * Queries stay short: `"Name" keyword` (one keyword) — long forms (Schedule 13D,
 * beneficial ownership, prime broker, master agreement, …) are scored in result
 * text / crawl scans via seedScoreGate, not stuffed into SearX strings.
 *
 * Distinctive names (e.g. Goodland Academy) may search alone; generic names
 * couple state/abbrev. Common persons with a full street address couple that
 * address. Firms alternate strict IDs (CRD / CIK / EIN / LEI / …) one per query.
 *
 * Proximity: Google undocumented `Term1 AROUND(X) Term2` (all caps, no space
 * before '(') trims noise when two common terms co-occur far apart on long pages.
 * Reliability varies (semantic overrides / stop-word counting / quiet degradation)
 * — use it to adjust results just enough, not for legal-grade precision.
 * Local profiles FTS mirrors this via SQLite FTS5 `NEAR/X` (see normalize.ts).
 */

/** Keep in sync with PEOPLE_FINDER_DOMAINS in parcelDeedHydrate.ts (no import cycle). */
const PERSON_SEARCH_SITE_EXCLUDES = [
	'spokeo.com',
	'whitepages.com',
	'beenverified.com',
	'truepeoplesearch.com',
	'fastpeoplesearch.com',
	'radaris.com',
	'mylife.com',
	'intelius.com',
	'peoplefinders.com',
	'peoplefinder.com',
	'ussearch.com',
	'instantcheckmate.com',
	'cyberbackgroundchecks.com',
	'officialusa.com',
] as const;

export type SeedEntityMode = 'person' | 'corporate';

export type SeedStrictId = {
	scheme: string;
	value: string;
};

export type SeedInput = {
	name: string;
	entityType?: 'person' | 'corporate' | 'auto';
	/** Wall ID, CIK, LEI, CRD, registry number, etc. (legacy single). */
	sourceId?: string;
	/** Firm/person strict IDs — alternate one per query for clean merges. */
	strictIds?: SeedStrictId[];
	/** Free-form geo string (may include city + expanded state + country). */
	geo?: string;
	/** Expanded state/province for query slots (e.g. "Saskatchewan", never bare "SK"). */
	addressState?: string;
	/** Raw address / place line from profile_locations (wall / institute / street). */
	addressHint?: string;
	/** Full street line when available (person common-name disambiguation). */
	fullStreetAddress?: string;
	/** Contextual place/org anchors (Memorial Wall, GDI, city, …). */
	contextHints?: string[];
	/** Optional 2nd entity for bridge/cross-relation discovery */
	secondaryTarget?: string;
	/**
	 * Optional Google/SearX minus toolkit (no leading '-'): jr/jr., sr/sr., II, III, IV,
	 * or flood terms. Kept on seedVars for decisions — applied only to a few *pointed*
	 * queries when disambiguation is needed, not as a strict rule on every name search.
	 */
	excludeTerms?: string[];
};

export type SeedDecisionVars = {
	name: string;
	sourceId?: string;
	strictIds?: SeedStrictId[];
	geo?: string;
	addressState?: string;
	addressHint?: string;
	fullStreetAddress?: string;
	contextHints?: string[];
	secondaryTarget?: string;
	excludeTerms?: string[];
};

/** Keep search-decision vars available after query build (score gate / preferHosts / follow-ups). */
export function seedDecisionVars(input: SeedInput): SeedDecisionVars {
	return {
		name: input.name,
		sourceId: input.sourceId,
		strictIds: input.strictIds,
		geo: input.geo,
		addressState: input.addressState,
		addressHint: input.addressHint,
		fullStreetAddress: input.fullStreetAddress,
		contextHints: input.contextHints,
		secondaryTarget: input.secondaryTarget,
		excludeTerms: input.excludeTerms,
	};
}

const CORP_REGEX =
	/\b(inc|llc|ltd|corp|corporation|holdings|capital|partners|trust|bank|group|financial|lp|plc|gmbh|sa|ag|fund|ventures)\b/i;

const GENERIC_ORG_PREFIX =
	/^(first|1st|second|2nd|national|state|community|united|american|new|old|east|west|north|south|central|city|town|county|regional)\b/i;

const GENERIC_ORG_SUFFIX =
	/^(bank|trust|church|school|llc|inc|corp|company|co|group|holdings|partners|fund|credit|union|federal|savings)\b/i;

/** Very common US given names — couple street address when present. */
const COMMON_FIRST = new Set(
	[
		'james', 'john', 'robert', 'michael', 'william', 'david', 'richard', 'joseph', 'thomas', 'charles',
		'mary', 'patricia', 'jennifer', 'linda', 'elizabeth', 'barbara', 'susan', 'jessica', 'sarah', 'karen',
		'christopher', 'daniel', 'matthew', 'anthony', 'mark', 'donald', 'steven', 'paul', 'andrew', 'joshua',
		'kenneth', 'kevin', 'brian', 'george', 'timothy', 'ronald', 'edward', 'jason', 'jeffrey', 'ryan',
		'jacob', 'gary', 'nicholas', 'eric', 'jonathan', 'stephen', 'larry', 'justin', 'scott', 'brandon',
		'benjamin', 'samuel', 'raymond', 'gregory', 'frank', 'alexander', 'patrick', 'jack', 'dennis', 'jerry',
		'nancy', 'betty', 'margaret', 'sandra', 'ashley', 'kimberly', 'emily', 'donna', 'michelle', 'dorothy',
		'carol', 'amanda', 'melissa', 'deborah', 'stephanie', 'rebecca', 'sharon', 'laura', 'cynthia', 'kathleen',
		'amy', 'angela', 'shirley', 'anna', 'brenda', 'pamela', 'emma', 'nicole', 'helen', 'samantha',
		'chris', 'mike', 'jim', 'bob', 'bill', 'joe', 'tom', 'dan', 'steve', 'jeff',
	].map((s) => s.toLowerCase()),
);

/** Expand CA/US postal abbreviations used in profile_locations.state. */
export const STATE_EXPAND: Record<string, string> = {
	SK: 'Saskatchewan',
	MB: 'Manitoba',
	AB: 'Alberta',
	BC: 'British Columbia',
	ON: 'Ontario',
	QC: 'Quebec',
	NB: 'New Brunswick',
	NS: 'Nova Scotia',
	PE: 'Prince Edward Island',
	NL: 'Newfoundland and Labrador',
	NT: 'Northwest Territories',
	YT: 'Yukon',
	NU: 'Nunavut',
	CA: 'Canada',
	// US
	AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CO: 'Colorado',
	CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii',
	ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
	KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts',
	MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
	NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
	NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
	OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
	SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
	VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
	DC: 'District of Columbia',
};

export function expandStateCode(codeOrName: string | null | undefined): string | undefined {
	const raw = String(codeOrName || '').trim();
	if (!raw) return undefined;
	const upper = raw.toUpperCase();
	if (STATE_EXPAND[upper]) return STATE_EXPAND[upper];
	return raw;
}

export function detectEntityMode(input: SeedInput): SeedEntityMode {
	if (input.entityType && input.entityType !== 'auto') return input.entityType;
	return CORP_REGEX.test(input.name) ? 'corporate' : 'person';
}

/**
 * True when the name needs geo/state context in queries.
 * Distinctive multi-token names (Goodland Academy) stay false → bare-name OK.
 */
export function entityNameIsGeneric(name: string): boolean {
	const n = String(name || '').trim();
	if (!n) return true;
	if (/^[A-Z0-9.&-]{1,5}$/.test(n) && !/\s/.test(n)) return true;
	const tokens = n.replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean);
	if (tokens.length <= 1) return true;
	if (GENERIC_ORG_PREFIX.test(n) && tokens.length <= 3) return true;
	if (
		tokens.length === 2 &&
		GENERIC_ORG_SUFFIX.test(tokens[1]) &&
		(tokens[0].length <= 4 || GENERIC_ORG_PREFIX.test(tokens[0]))
	) {
		return true;
	}
	return false;
}


/** Jr / Sr / II / III generational suffix (aligned with alignmentMergeGates). */
export function extractGenerationalSuffix(name: string): string | null {
	const m = String(name || '').match(
		/,?\s*\b(jr\.?|sr\.?|ii|iii|iv|2nd|3rd|4th)\s*$/i,
	);
	if (!m) return null;
	const t = m[1].toLowerCase().replace(/\./g, '');
	if (t === '2nd') return 'ii';
	if (t === '3rd') return 'iii';
	if (t === '4th') return 'iv';
	return t;
}

/** Strip trailing Jr/Sr/II… so surname parsing does not treat "Jr." as last name. */
export function stripGenerationalSuffix(name: string): string {
	return String(name || '')
		.replace(/,?\s*\b(jr\.?|sr\.?|ii|iii|iv|2nd|3rd|4th)\s*$/i, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/** Minus-operator spellings Google/Bing accept for a canonical suffix key. */
/** Compact Google minus spellings — jr/sr dotted pair; roman numerals as II/III/IV. */
function minusSpellingsForSuffix(canon: string): string[] {
	switch (canon) {
		case 'jr':
			return ['jr', 'jr.'];
		case 'sr':
			return ['sr', 'sr.'];
		case 'ii':
			return ['II'];
		case 'iii':
			return ['III'];
		case 'iv':
			return ['IV'];
		default:
			return [canon];
	}
}

/**
 * Candidate generation excludes for *pointed* searches only (not a blanket name rule).
 * Populated from known other-generation relatives/aliases: jr / sr / II / III / IV.
 * Kept on seedVars; applied only to a small pointed-query subset when disambiguation is needed.
 */
export function buildGenerationalExcludeTerms(
	ownName: string,
	relatedNames: string[] = [],
): string[] {
	const own = extractGenerationalSuffix(ownName);
	const related = new Set<string>();
	for (const n of relatedNames) {
		const s = extractGenerationalSuffix(n);
		if (s && s !== own) related.add(s);
	}
	// Only suffixes actually present on related people — never invent a jr/sr stack.
	const out: string[] = [];
	for (const canon of ['jr', 'sr', 'ii', 'iii', 'iv'] as const) {
		if (!related.has(canon) || own === canon) continue;
		for (const sp of minusSpellingsForSuffix(canon)) out.push(sp);
	}
	return Array.from(new Set(out.map((t) => String(t).trim()).filter(Boolean)));
}

/** Format terms as Google-style minus operators: `-jr -jr.`. */
export function formatSearchExcludes(terms: string[] | undefined | null): string {
	const seen = new Set<string>();
	const parts: string[] = [];
	for (const raw of terms || []) {
		let t = String(raw || '')
			.trim()
			.replace(/^-/, '');
		if (!t || t.length > 40) continue;
		// Romans stay II/III/IV; jr/sr stay lowercase with optional dot
		if (/^(ii|iii|iv)$/i.test(t)) t = t.toUpperCase();
		else t = t.toLowerCase();
		const key = t.toLowerCase();
		if (seen.has(key)) continue;
		if (/^(or|and|not)$/i.test(t)) continue;
		seen.add(key);
		parts.push(/\s/.test(t) ? `-"${t}"` : `-${t}`);
	}
	return parts.join(' ');
}

export function personNameLooksCommon(fullName: string): boolean {
	const { first, last, parts } = parsePersonName(fullName);
	if (!first || !last) return true;
	if (parts.length <= 2 && COMMON_FIRST.has(first.toLowerCase())) return true;
	if (last.length <= 4 && COMMON_FIRST.has(first.toLowerCase())) return true;
	return false;
}

function parsePersonName(fullName: string) {
	const stripped = stripGenerationalSuffix(fullName);
	const parts = stripped.split(/\s+/).filter(Boolean);
	const first = parts[0] || '';
	const last = parts.length > 1 ? parts[parts.length - 1] : '';
	const middle = parts.length > 2 ? parts.slice(1, -1).join(' ') : '';
	const middleInitial = middle ? middle[0] : '';
	// Keep original full (with Jr/Sr) for exact-match queries; variants use stripped stem.
	return { full: fullName.trim(), first, middle, middleInitial, last, parts, stem: stripped };
}

/** Name spellings / orderings to try in search (exact full name is only one variant). */
export function personNameVariants(fullName: string): string[] {
	const { full, first, middle, middleInitial, last } = parsePersonName(fullName);
	const out: string[] = [];
	const push = (s: string) => {
		const t = s.replace(/\s+/g, ' ').trim();
		if (t.length >= 2) out.push(t);
	};
	push(full);
	push(`${first} ${last}`);
	if (middleInitial) push(`${first} ${middleInitial}. ${last}`);
	if (middle) push(`${first} ${middle} ${last}`);
	push(`${last}, ${first}`);
	if (middleInitial) push(`${last}, ${first} ${middleInitial}.`);
	push(last);
	if (first && last) push(`${first[0]}. ${last}`);
	if (first && middleInitial && last) push(`${first[0]}. ${middleInitial}. ${last}`);
	return Array.from(new Set(out));
}

function primaryState(input: SeedInput): string {
	if (input.addressState?.trim()) return expandStateCode(input.addressState) || input.addressState.trim();
	const geo = `${input.geo || ''} ${input.addressHint || ''}`.trim();
	const hit = geo.match(
		/\b(Saskatchewan|Manitoba|Alberta|British Columbia|Ontario|Quebec|Switzerland|Germany|France|United Kingdom|England|Scotland|Ireland|Australia|Japan|China|Mexico|Brazil|India|Oklahoma|Texas|California|New York|Florida|Colorado|Arizona|Washington|Oregon|Missouri|Arkansas|Louisiana|Kansas|Nebraska)\b/i,
	);
	if (hit) return hit[1];
	const code = geo.match(
		/\b(SK|MB|AB|BC|ON|QC|CH|DE|FR|UK|GB|AU|JP|MX|OK|TX|CA|NY|FL|CO|AZ|WA|OR|MO|AR|LA|KS|NE|IL|OH|PA|GA|NC|VA|TN|MI|WI|MN|IN|NJ|MA|MD|SC|AL|KY|IA|UT|NV|NM|MS|CT|WV|ID|HI|NH|ME|RI|MT|DE|SD|ND|AK|VT|WY|DC)\b/i,
	);
	if (code) {
		const c = code[1].toUpperCase();
		if (c === 'CH') return 'Switzerland';
		if (c === 'DE') return 'Germany';
		if (c === 'FR') return 'France';
		if (c === 'UK' || c === 'GB') return 'United Kingdom';
		if (c === 'AU') return 'Australia';
		if (c === 'JP') return 'Japan';
		if (c === 'MX') return 'Mexico';
		return expandStateCode(code[1]) || code[1];
	}
	const countryTail = geo.match(/,\s*([A-Za-z][A-Za-z .\-]{2,40})\s*$/);
	if (countryTail) return countryTail[1].trim();
	const first = geo.split(/[,\s]+/).filter(Boolean)[0];
	if (first && first.length >= 3 && !/^(the|and|of)$/i.test(first)) {
		return expandStateCode(first) || first;
	}
	return '';
}

/** Prefer 2-letter abbrev when we know it (keeps queries short). */
function stateAbbrev(input: SeedInput, expanded: string): string {
	const raw = String(input.addressState || '').trim().toUpperCase();
	if (/^[A-Z]{2}$/.test(raw) && STATE_EXPAND[raw]) return raw;
	for (const [code, name] of Object.entries(STATE_EXPAND)) {
		if (name.toLowerCase() === expanded.toLowerCase()) return code;
	}
	return expanded;
}

function contextAnchors(input: SeedInput): string[] {
	const hints = [...(input.contextHints || [])];
	const addr = String(input.addressHint || '');
	if (/m[eé]tis veterans|memorial wall/i.test(addr)) {
		hints.push('Métis Veterans Memorial Wall');
	}
	if (/gabriel dumont|gdins\.org|\bGDI\b/i.test(addr) || /gdi-metis-wall/i.test(String(input.sourceId || ''))) {
		hints.push('Gabriel Dumont Institute');
		hints.push('GDI');
	}
	if (/saskatchewan/i.test(addr) || /saskatchewan/i.test(String(input.geo || ''))) {
		hints.push('Saskatchewan');
	}
	if (/saskatoon/i.test(addr)) hints.push('Saskatoon');
	return Array.from(new Set(hints.map((h) => h.trim()).filter(Boolean)));
}

function quote(s: string): string {
	return `"${String(s || '').replace(/"/g, '').trim()}"`;
}

/** Default Google AROUND distance — short window; bump only when phrases need room. */
export const DEFAULT_AROUND_DISTANCE = 4;

/**
 * Google proximity operator. Undocumented; reliability varies — semantic overrides,
 * stop-word/HTML counting quirks, quiet degradation. Syntax must be `AROUND(X)`
 * in all caps with no space before the parenthesis.
 *
 * Examples:
 *   aroundTerms('Apple', 'lawsuit', 4)
 *   aroundTerms('climate change', 'economic impact', 5)  // phrases get quotes
 */
export function aroundTerms(a: string, b: string, distance = DEFAULT_AROUND_DISTANCE): string {
	const left = String(a || '').replace(/"/g, '').trim();
	const right = String(b || '').replace(/"/g, '').trim();
	if (!left || !right) return [left, right].filter(Boolean).join(' ');
	const x = Math.max(1, Math.min(20, Math.floor(Number(distance) || DEFAULT_AROUND_DISTANCE)));
	const qLeft = /\s/.test(left) || /[^A-Za-z0-9.-]/.test(left) ? `"${left}"` : left;
	const qRight = /\s/.test(right) || /[^A-Za-z0-9.-]/.test(right) ? `"${right}"` : right;
	// Prefer quotes on entity names always when multi-token; single tokens stay bare.
	const L = /\s/.test(left) ? `"${left}"` : qLeft;
	const R = /\s/.test(right) ? `"${right}"` : qRight;
	return `${L} AROUND(${x}) ${R}`;
}

/** High-signal corp keywords that benefit from proximity (noise cut) over bare adjacency. */
const CORP_AROUND: ReadonlyArray<{ kw: string; x: number }> = [
	{ kw: 'owner', x: 5 },
	{ kw: 'trustee', x: 5 },
	{ kw: 'subsidiary', x: 6 },
	{ kw: 'director', x: 5 },
	{ kw: 'founder', x: 5 },
	{ kw: 'acquired', x: 5 },
	{ kw: 'merger', x: 5 },
	{ kw: 'deed', x: 4 },
	{ kw: 'mortgage', x: 4 },
	{ kw: 'ADV', x: 4 },
	{ kw: 'complaint', x: 5 },
	{ kw: 'plaintiff', x: 5 },
];

const CORP_AROUND_DIST: Record<string, number> = Object.fromEntries(
	CORP_AROUND.map((r) => [r.kw.toLowerCase(), r.x]),
);

/** Couple entity with a single keyword (no OR trees). Optional AROUND(X) for noise trim. */
function couple(
	entity: string,
	keyword: string,
	geo?: string,
	opts?: { around?: number | boolean },
): string {
	const kw = keyword.trim();
	const aroundOpt = opts?.around;
	const aroundX =
		aroundOpt === true
			? CORP_AROUND_DIST[kw.toLowerCase()] ?? DEFAULT_AROUND_DISTANCE
			: typeof aroundOpt === 'number'
				? aroundOpt
				: null;
	const base =
		aroundX != null ? aroundTerms(entity, kw, aroundX) : [quote(entity), kw].filter(Boolean).join(' ');
	if (geo) return `${base} ${quote(geo)}`;
	return base;
}

function collectStrictIds(input: SeedInput): SeedStrictId[] {
	const out: SeedStrictId[] = [];
	const seen = new Set<string>();
	const push = (scheme: string, value: string) => {
		const v = String(value || '').trim();
		if (!v || seen.has(v.toLowerCase())) return;
		seen.add(v.toLowerCase());
		out.push({ scheme, value: v });
	};
	for (const s of input.strictIds || []) {
		if (s?.value) push(s.scheme || 'id', s.value);
	}
	if (input.sourceId) push('source_id', input.sourceId);
	return out;
}

/** Corporate keyword singles — long forms are matched in result/crawl scans. */
const CORP_KEYWORDS = [
	// ownership / control (was beneficial ownership / Schedule 13D|G)
	'owner',
	'trustee',
	'13D',
	'13G',
	'13F',
	// structure
	'subsidiary',
	'affiliate',
	'parent',
	'Exhibit',
	'SPV',
	'DBA',
	'FKA',
	'acquired',
	'merger',
	// people / governance
	'director',
	'agent',
	'founder',
	'partner',
	'officer',
	// capital / contracts (was prime broker / master agreement)
	'broker',
	'agree',
	'lender',
	'guarantor',
	'venture',
	// filings / enforcement
	'10-K',
	'ADV',
	'complaint',
	'plaintiff',
	'defendant',
	// deeds (short)
	'deed',
	'mortgage',
	'grantor',
	'parcel',
	'UCC',
] as const;

/** Build ≤36 deduplicated SearX queries for seed stage. */
export function buildSeedQueries(input: SeedInput): {
	mode: SeedEntityMode;
	queries: string[];
} {
	const mode = detectEntityMode(input);
	const queries: string[] = [];
	const id = input.sourceId?.trim();
	const strictIds = collectStrictIds(input);

	if (mode === 'person') {
		const { full, first, middleInitial, last } = parsePersonName(input.name);
		const shortName = `${first} ${last}`.trim();
		const initialName = middleInitial ? `${first} ${middleInitial}. ${last}` : shortName;
		const state = primaryState(input);
		const variants = personNameVariants(input.name).slice(0, 6);
		const anchors = contextAnchors(input);
		const wallish =
			anchors.some((a) => /m[eé]tis|gabriel|gdi|memorial wall|saskatchewan/i.test(a)) ||
			/gdi-metis-wall/i.test(String(id || '')) ||
			/m[eé]tis|gabriel dumont/i.test(String(input.addressHint || ''));
		const geoToken = state || (input.geo || '').trim();
		const careerHints = anchors.filter(
			(a) => !/m[eé]tis|gabriel|gdi|memorial wall|saskatchewan|saskatoon|canada/i.test(a),
		);

		// Bucket 1: Name variants × geo (only when we have a real place)
		if (geoToken) {
			queries.push(
				`"${shortName}" "${geoToken}"`,
				`"${full}" "${geoToken}"`,
				`"${initialName}" "${geoToken}"`,
				`"${last}" "${geoToken}"`,
				`"${last}, ${first}" "${geoToken}"`,
			);
			for (const v of variants.slice(0, 3)) {
				queries.push(`"${v}" "${geoToken}"`);
			}
		} else {
			queries.push(`"${shortName}"`, `"${full}"`, `"${initialName}"`, `"${last}, ${first}"`);
			for (const v of variants.slice(0, 3)) queries.push(`"${v}"`);
		}
		if (input.addressHint) {
			const addrShort = input.addressHint.replace(/\s+/g, ' ').trim().slice(0, 80);
			queries.push(`"${last}" "${addrShort}"`, `"${shortName}" "${addrShort}"`);
		}
		// Full street address coupling — esp. common names (clean merges / fewer alignments)
		const street =
			String(input.fullStreetAddress || '').trim() ||
			(/^\d/.test(String(input.addressHint || '').trim()) ? String(input.addressHint).trim() : '');
		const streetShort = street ? street.replace(/\s+/g, ' ').slice(0, 90) : '';
		const commonPerson = personNameLooksCommon(input.name);
		if (streetShort) {
			queries.push(
				`"${shortName}" "${streetShort}"`,
				`"${full}" "${streetShort}"`,
				`"${last}" "${streetShort}"`,
			);
			if (commonPerson) {
				// Prefer address-disambiguated hits; still keep light geo name queries above
				for (const v of variants.slice(0, 2)) {
					queries.push(`"${v}" "${streetShort}"`);
				}
			}
		}

		// Bucket 2: Heritage wall / Métis ONLY when wallish
		if (wallish) {
			queries.push(
				`"${last}" "Métis Veterans Memorial Wall"`,
				`"${last}" "Gabriel Dumont"`,
				`"${last}" "Métis" "${geoToken || 'Canada'}"`,
				`"${shortName}" "Métis Veterans"`,
				`"${shortName}" ("Gabriel Dumont" OR "GDI") "${geoToken || 'Canada'}"`,
				`"Métis Veterans Memorial Wall" "${last}"`,
				`"Gabriel Dumont Institute" "${last}"`,
			);
		}

		// Bucket 2b: Career / employer / biography for non-wall (and as bonus when secondaryTarget set)
		if (!wallish || input.secondaryTarget || careerHints.length) {
			if (input.secondaryTarget) {
				queries.push(
					`"${shortName}" "${input.secondaryTarget}"`,
					`"${full}" "${input.secondaryTarget}"`,
					`"${last}" "${input.secondaryTarget}" executive`,
					`"${shortName}" "${input.secondaryTarget}" (CEO OR president OR "vice chairman" OR chairman)`,
				);
			}
			for (const h of careerHints.slice(0, 4)) {
				queries.push(`"${shortName}" "${h}"`, `"${last}" "${h}"`);
			}
			queries.push(
				`"${shortName}" (biography OR autobiography OR "businessman" OR executive)`,
				`"${full}" (biography OR "born" OR career)`,
				`"${shortName}" ("General Motors" OR Chrysler OR Ford OR automotive) `,
				`"${shortName}" (timeline OR career OR "vice chairman" OR "board of directors")`,
			);
		}

		// Bucket 3: Kinship / obituary
		queries.push(
			`"${full}" "obituary"`,
			`"${shortName}" "obituary"${geoToken ? ` "${geoToken}"` : ''}`,
			`"${last}, ${first}" ("obituary" OR "memorial" OR "family")${geoToken ? ` "${geoToken}"` : ''}`,
			`"${shortName}" ("survived by" OR "predeceased by")`,
			`"${shortName}" ("son of" OR "daughter of" OR "married")${geoToken ? ` "${geoToken}"` : ''}`,
		);

		// Bucket 4: Veterans / cemetery / PDF — wallish keeps VAC/Métis; general keeps light PDF
		if (wallish) {
			queries.push(
				`"${shortName}" ("Veterans Affairs" OR "VAC" OR "regiment")`,
				`"${last}" ("cemetery" OR "grave" OR "find a grave") "${geoToken || 'Canada'}"`,
				`"${shortName}" ("Métis" OR "Gabriel Dumont" OR "scrip") filetype:pdf`,
				`"${last}" "${geoToken || 'Canada'}" "Métis" filetype:pdf`,
				`"${shortName}" "${geoToken || 'Canada'}" filetype:pdf`,
			);
		} else {
			queries.push(
				`"${shortName}" (interview OR profile OR "New York Times" OR Reuters OR Bloomberg)`,
				`"${shortName}" filetype:pdf (biography OR automotive OR "board of directors")`,
				`"${full}" ("born" OR "Zurich" OR Switzerland OR Detroit) `,
			);
		}

		// Pointed generation minuses — ONLY when needed (common name / no street), never blanket.
		// Toolkit: -jr -jr. / -sr -sr. / -II / -III / -IV from known relatives (excludeTerms).
		{
			const minus = formatSearchExcludes(input.excludeTerms);
			const needPointed =
				Boolean(minus) &&
				(personNameLooksCommon(input.name) || !String(input.fullStreetAddress || '').trim());
			if (needPointed) {
				const geoBit = geoToken ? ` "${geoToken}"` : '';
				queries.push(
					`"${shortName}"${geoBit} ${minus}`,
					`"${full}"${geoBit} ${minus}`,
					`"${last}, ${first}"${geoBit} ${minus}`,
				);
				if (input.secondaryTarget) {
					queries.push(`"${shortName}" "${input.secondaryTarget}" ${minus}`);
				}
			}
		}

		// Bucket 5: IDs / bridges / bare variant fallbacks (alternate strict IDs one-per-query)
		if (id) {
			queries.push(`"${last}" "${id}"`, `"${id}"`, `"${shortName}" "${id}"`);
		}
		for (const sid of (input.strictIds || []).slice(0, 6)) {
			const v = String(sid.value || '').trim();
			if (!v || (id && v === id)) continue;
			queries.push(`"${shortName}" "${v}"`, `"${last}" "${v}"`, v);
		}
		if (input.secondaryTarget) {
			queries.push(`"${shortName}" "${input.secondaryTarget}"`, `"${last}" "${input.secondaryTarget}"`);
		}
		queries.push(`"${full}"`, `"${initialName}"`, `intitle:"${shortName}"`, `intitle:"Bob ${last}"`);
	} else {
		const entity = input.name.trim();
		const coreName = entity.replace(CORP_REGEX, '').replace(/[.,]/g, '').trim() || entity;
		const generic = entityNameIsGeneric(entity);
		const nameTokens = entity.replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean);
		/** Distinctive 3+ word names (e.g. DURANT PARTNERS LLC): bare quoted name only. */
		const bareNameOnly = !generic && nameTokens.length >= 3;
		const state = primaryState(input);
		const stateShort = state ? stateAbbrev(input, state) : '';
		const geoCouple = generic ? stateShort || state || (input.geo || '').trim() || undefined : undefined;

		// Distinctive names: bare entity first; 3+ words stay on that single term
		if (bareNameOnly) {
			queries.push(quote(entity));
		} else if (!generic) {
			queries.push(quote(entity), quote(coreName), `intitle:${quote(coreName)}`);
		} else if (geoCouple) {
			queries.push(`${quote(entity)} ${quote(geoCouple)}`, `${quote(coreName)} ${geoCouple}`);
		} else {
			queries.push(quote(entity));
		}

		// Alternate strict IDs — never OR them together
		for (const sid of strictIds.slice(0, 8)) {
			const label =
				sid.scheme === 'finra_crd'
					? `CRD ${sid.value}`
					: sid.scheme === 'sec_cik' || sid.scheme === 'cik'
						? `CIK ${sid.value}`
						: sid.scheme === 'lei'
							? sid.value
							: sid.scheme === 'irs_ein' || sid.scheme === 'ein'
								? `EIN ${sid.value}`
								: sid.value;
			queries.push(`${quote(entity)} ${label}`, label);
		}

		// Keyword couples only when the bare name is not distinctive enough alone.
		// High-signal kws use AROUND(X) to cut long-page noise (reliability varies).
		if (!bareNameOnly) {
			for (const kw of CORP_KEYWORDS) {
				const aroundX = CORP_AROUND_DIST[kw.toLowerCase()];
				queries.push(
					aroundX != null
						? couple(entity, kw, geoCouple, { around: aroundX })
						: couple(entity, kw, geoCouple),
				);
			}

			if (input.secondaryTarget) {
				queries.push(aroundTerms(entity, input.secondaryTarget, 5));
				queries.push(`${quote(entity)} ${quote(input.secondaryTarget)}`);
				queries.push(couple(entity, 'owner', input.secondaryTarget, { around: 5 }));
			}

			if (geoCouple) {
				queries.push(couple(entity, 'registry', geoCouple, { around: 5 }));
				queries.push(couple(entity, 'deed', geoCouple, { around: 4 }));
			}
		} else if (input.secondaryTarget) {
			// Distinctive 3+ word firms: bare name first; one proximity bridge when useful
			queries.push(aroundTerms(entity, input.secondaryTarget, 5));
		}
	}

	const siteExcludes =
		mode === 'person' ? PERSON_SEARCH_SITE_EXCLUDES.map((d) => `-site:${d}`).join(' ') : '';
	// Generation minuses are NOT applied to every name query — only the pointed
	// subset pushed above when disambiguation is needed (see excludeTerms / seedVars).
	const uniqueQueries = Array.from(
		new Set(
			queries
				.map((q) => q.replace(/\s+/g, ' ').trim())
				.filter((q) => q.length >= 3)
				.map((q) => (siteExcludes && !q.includes('-site:') ? `${q} ${siteExcludes}` : q)),
		),
	).slice(0, 36);
	return { mode, queries: uniqueQueries };
}
