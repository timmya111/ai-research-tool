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
 * Local profiles FTS mirrors this via SQLite FTS5 `NEAR("a" "b", X)` (see normalize.ts).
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
	'brokercheck.finra.org',
	'adviserinfo.sec.gov',
	'finra.org',
	'zillow.com',
	'redfin.com',
	'realtor.com',
	'trulia.com',
	'umc.org',
	'libraryhost.com',
] as const;

/** Listing aggregators — exclude from corporate SearX too (403 / noise). */
const CORP_SEARCH_SITE_EXCLUDES = [
	'zillow.com',
	'redfin.com',
	'realtor.com',
	'trulia.com',
	'umc.org',
	'libraryhost.com',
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
	/** When set (region city/county/state/country), always couple geo into queries + score gate. */
	placeKind?: 'city' | 'county' | 'state' | 'country' | 'unknown';
	/**
	 * When true, omit LinkedIn / current-directory person queries
	 * (persons older than 60 or deceased — see personSkipsCurrentIdentitySources).
	 */
	skipCurrentIdentitySources?: boolean;
	/**
	 * Deed-create / place-anchored profiles: never lead with bare quoted name —
	 * couple county/state (or refuse broad) so famous namesakes do not win.
	 */
	requireGeoSearch?: boolean;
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
	placeKind?: 'city' | 'county' | 'state' | 'country' | 'unknown';
	requireGeoSearch?: boolean;
	/** Vars discovered from the broad quoted-name-only SearX pass (before ID/geo couples). */
	harvestedFromBroadSearch?: {
		strictIds?: SeedStrictId[];
		geo?: string;
		addressState?: string;
		addressHint?: string;
		fullStreetAddress?: string;
		secondaryTarget?: string;
		contextHints?: string[];
		signals?: string[];
	};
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
		placeKind: input.placeKind,
		requireGeoSearch: input.requireGeoSearch,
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


export type RegionPlaceKind = 'city' | 'county' | 'state' | 'country' | 'unknown';

export type RegionPlaceHints = {
	kind: RegionPlaceKind;
	city?: string;
	county?: string;
	stateAbbrev?: string;
	stateFull?: string;
	country?: string;
	/** Bare place label without state (e.g. "Belle Isle", "Bryan County"). */
	placeCore?: string;
	/** Display couple for queries (e.g. "Belle Isle, Florida"). */
	displayPlace?: string;
};

const US_STATE_SLUG_TO_ABBREV: Record<string, string> = {
	alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
	colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA',
	hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
	kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
	massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO',
	montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new-hampshire': 'NH', 'new-jersey': 'NJ',
	'new-mexico': 'NM', 'new-york': 'NY', 'north-carolina': 'NC', 'north-dakota': 'ND',
	ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode-island': 'RI',
	'south-carolina': 'SC', 'south-dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
	vermont: 'VT', virginia: 'VA', washington: 'WA', 'west-virginia': 'WV', wisconsin: 'WI',
	wyoming: 'WY', 'district-of-columbia': 'DC',
};

function titleCaseWords(s: string): string {
	return String(s || '')
		.split(/[\s-]+/)
		.filter(Boolean)
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
		.join(' ');
}

/**
 * Parse city / county / state / country from a region profile name + slug
 * (e.g. region:belle-isle-fl → Belle Isle + FL; region:bryan-county-oklahoma → Bryan County + OK).
 * Locations/metadata win when present.
 */
export function parseRegionPlaceHints(args: {
	name?: string | null;
	slug?: string | null;
	city?: string | null;
	county?: string | null;
	state?: string | null;
	country?: string | null;
}): RegionPlaceHints {
	const name = String(args.name || '').replace(/\s+/g, ' ').trim();
	const slugRaw = String(args.slug || '').trim().toLowerCase();
	const slug = slugRaw.replace(/^region:/, '');

	let city = String(args.city || '').trim() || undefined;
	let county = String(args.county || '').trim() || undefined;
	let stateRaw = String(args.state || '').trim() || undefined;
	let country = String(args.country || '').trim() || undefined;
	let kind: RegionPlaceKind = 'unknown';

	if (name) {
		const countyName = name.match(/^(.+?)\s+County\s*,\s*([A-Za-z .'-]{2,40})$/i);
		const cityState = name.match(/^(.+?)\s*,\s*([A-Za-z .'-]{2,40})$/);
		if (countyName) {
			county = county || `${countyName[1]!.trim()} County`;
			stateRaw = stateRaw || countyName[2]!.trim();
			kind = 'county';
		} else if (cityState) {
			const left = cityState[1]!.trim();
			const right = cityState[2]!.trim();
			const rightIsState =
				/^[A-Za-z]{2}$/.test(right) ||
				Boolean(expandStateCode(right)) ||
				Object.values(STATE_EXPAND).some((v) => v.toLowerCase() === right.toLowerCase());
			if (rightIsState) {
				if (/\bCounty\b/i.test(left)) {
					county = county || left;
					kind = 'county';
				} else {
					city = city || left;
					kind = 'city';
				}
				stateRaw = stateRaw || right;
			}
		} else if (!city && !county && !stateRaw) {
			const asCode = expandStateCode(name);
			const fromFull = Object.entries(STATE_EXPAND).find(([, v]) => v.toLowerCase() === name.toLowerCase());
			if (asCode && asCode !== name) {
				stateRaw = name;
				kind = 'state';
			} else if (fromFull) {
				stateRaw = fromFull[0];
				kind = 'state';
			}
		}
	}

	if (slug) {
		const countySlug = slug.match(/^(.+)-county-([a-z]{2})$/) || slug.match(/^(.+)-county-([a-z-]+)$/);
		const cityState2 = slug.match(/^(.+)-([a-z]{2})$/);
		if (!county && countySlug) {
			county = `${titleCaseWords(countySlug[1]!.replace(/-/g, ' '))} County`;
			stateRaw = stateRaw || countySlug[2]!.replace(/-/g, ' ');
			kind = kind === 'unknown' ? 'county' : kind;
		} else if (!city && !county && cityState2) {
			const st = cityState2[2]!.toUpperCase();
			if (STATE_EXPAND[st]) {
				city = city || titleCaseWords(cityState2[1]!.replace(/-/g, ' '));
				stateRaw = stateRaw || st;
				kind = kind === 'unknown' ? 'city' : kind;
			}
		} else if (!stateRaw && US_STATE_SLUG_TO_ABBREV[slug]) {
			stateRaw = US_STATE_SLUG_TO_ABBREV[slug];
			kind = kind === 'unknown' ? 'state' : kind;
		}
		if (!country && /^(united-states|usa|us)$/i.test(slug)) {
			country = 'United States';
			kind = 'country';
		}
	}

	let stateAbbrev = '';
	let stateFull = '';
	if (stateRaw) {
		const upper = stateRaw.toUpperCase();
		if (STATE_EXPAND[upper]) {
			stateAbbrev = upper;
			stateFull = STATE_EXPAND[upper]!;
		} else {
			const exp = expandStateCode(stateRaw);
			if (exp && exp !== stateRaw) {
				stateFull = exp;
				for (const [code, nameFull] of Object.entries(STATE_EXPAND)) {
					if (nameFull.toLowerCase() === exp.toLowerCase()) {
						stateAbbrev = code;
						break;
					}
				}
			} else {
				const slugKey = stateRaw.toLowerCase().replace(/\s+/g, '-');
				if (US_STATE_SLUG_TO_ABBREV[slugKey]) {
					stateAbbrev = US_STATE_SLUG_TO_ABBREV[slugKey]!;
					stateFull = STATE_EXPAND[stateAbbrev] || stateRaw;
				} else {
					stateFull = stateRaw;
				}
			}
		}
	}

	if (kind === 'unknown') {
		if (city) kind = 'city';
		else if (county) kind = 'county';
		else if (stateAbbrev || stateFull) kind = 'state';
		else if (country) kind = 'country';
	}

	const placeCore = (city || county || stateFull || country || name.split(',')[0] || '').trim() || undefined;
	const displayPlace =
		kind === 'state' || kind === 'country'
			? stateFull || country || placeCore
			: placeCore
				? stateFull
					? `${placeCore}, ${stateFull}`
					: stateAbbrev
						? `${placeCore}, ${stateAbbrev}`
						: placeCore
				: undefined;

	return {
		kind,
		city,
		county,
		stateAbbrev: stateAbbrev || undefined,
		stateFull: stateFull || undefined,
		country,
		placeCore,
		displayPlace,
	};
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

/**
 * Congregation / denomination labels collide across cities (UMC, First Baptist, …).
 * Always couple city+state into SearX when geo is available — never bare-name-only.
 */
export function entityNeedsPlaceCouple(name: string): boolean {
	const n = String(name || '').trim();
	if (!n) return false;
	if (entityNameIsGeneric(n)) return true;
	if (
		/\b(church|chapel|parish|congregation|synagogue|mosque|temple|cathedral|basilica|meetinghouse|kingdom hall|ministry|ministries)\b/i.test(
			n,
		)
	) {
		return true;
	}
	if (
		/\b(united methodist|methodist|baptist|presbyterian|lutheran|episcopal|catholic|pentecostal|assemblies of god|latter[- ]?day|lds|mormon|adventist|nazarene|church of christ|unitarian|disciples of christ)\b/i.test(
			n,
		)
	) {
		return true;
	}
	return false;
}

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
/**
 * Address city + closest largest city + largest suburb (all people LinkedIn / directory geo).
 * Example: Carrollton → (Carrollton OR Dallas OR Plano). Dallas → (Dallas OR Plano).
 */
function seedPersonAddressCityAndNearestLarge(
	city: string,
	stateAbbrev: string,
	stateFull: string = '',
): string {
	const cityRaw = String(city || '').replace(/"/g, '').trim();
	const cityKey = cityRaw.toLowerCase().replace(/\./g, '');
	const st = String(stateAbbrev || '').trim().toUpperCase() || '';
	/** Suburb / secondary city → single nearest primary city people self-ID. */
	const nearestLarge: Record<string, string> = {
		// DFW → Dallas (north / east / central)
		carrollton: 'Dallas',
		plano: 'Dallas',
		frisco: 'Dallas',
		mckinney: 'Dallas',
		'mc kinney': 'Dallas',
		richardson: 'Dallas',
		garland: 'Dallas',
		irving: 'Dallas',
		denton: 'Dallas',
		allen: 'Dallas',
		lewisville: 'Dallas',
		'flower mound': 'Dallas',
		coppell: 'Dallas',
		addison: 'Dallas',
		'farmers branch': 'Dallas',
		'the colony': 'Dallas',
		'little elm': 'Dallas',
		rowlett: 'Dallas',
		mesquite: 'Dallas',
		sachse: 'Dallas',
		wylie: 'Dallas',
		murphy: 'Dallas',
		'university park': 'Dallas',
		'highland park': 'Dallas',
		'cedar hill': 'Dallas',
		desoto: 'Dallas',
		duncanville: 'Dallas',
		lancaster: 'Dallas',
		rockwall: 'Dallas',
		forney: 'Dallas',
		prosper: 'Dallas',
		celina: 'Dallas',
		anna: 'Dallas',
		melissa: 'Dallas',
		grapevine: 'Dallas',
		southlake: 'Dallas',
		colleyville: 'Dallas',
		euless: 'Dallas',
		bedford: 'Dallas',
		hurst: 'Dallas',
		// Mid-cities lean Dallas for LinkedIn self-ID
		arlington: 'Dallas',
		'grand prairie': 'Dallas',
		// West / SW DFW → Fort Worth
		'fort worth': 'Fort Worth',
		'ft worth': 'Fort Worth',
		'ft. worth': 'Fort Worth',
		keller: 'Fort Worth',
		mansfield: 'Fort Worth',
		burleson: 'Fort Worth',
		'north richland hills': 'Fort Worth',
		'haltom city': 'Fort Worth',
		weatherford: 'Fort Worth',
		'trophy club': 'Fort Worth',
		benbrook: 'Fort Worth',
		azle: 'Fort Worth',
		'white settlement': 'Fort Worth',
		// Houston area
		'the woodlands': 'Houston',
		'sugar land': 'Houston',
		katy: 'Houston',
		pearland: 'Houston',
		cypress: 'Houston',
		spring: 'Houston',
		'missouri city': 'Houston',
		conroe: 'Houston',
		baytown: 'Houston',
		'league city': 'Houston',
		'pasadena|tx': 'Houston',
		// Austin area
		'round rock': 'Austin',
		'cedar park': 'Austin',
		georgetown: 'Austin',
		pflugerville: 'Austin',
		leander: 'Austin',
		kyle: 'Austin',
		buda: 'Austin',
		// San Antonio area
		'new braunfels': 'San Antonio',
		schertz: 'San Antonio',
		boerne: 'San Antonio',
		// OKC area
		edmond: 'Oklahoma City',
		norman: 'Oklahoma City',
		moore: 'Oklahoma City',
		yukon: 'Oklahoma City',
		'midwest city': 'Oklahoma City',
		okc: 'Oklahoma City',
		// Tulsa area
		'broken arrow': 'Tulsa',
		owasso: 'Tulsa',
		jenks: 'Tulsa',
		bixby: 'Tulsa',
		'sand springs': 'Tulsa',
		// NYC boroughs / satellites
		brooklyn: 'New York',
		manhattan: 'New York',
		queens: 'New York',
		bronx: 'New York',
		'staten island': 'New York',
		'jersey city': 'New York',
		hoboken: 'New York',
		newark: 'New York',
		// LA area
		'pasadena|ca': 'Los Angeles',
		'long beach': 'Los Angeles',
		'santa monica': 'Los Angeles',
		'glendale|ca': 'Los Angeles',
		burbank: 'Los Angeles',
		anaheim: 'Los Angeles',
		irvine: 'Los Angeles',
		// Bay Area — San Francisco is the largest self-ID for most; South Bay → San Jose when closer
		oakland: 'San Francisco',
		berkeley: 'San Francisco',
		'palo alto': 'San Francisco',
		'mountain view': 'San Jose',
		sunnyvale: 'San Jose',
		cupertino: 'San Jose',
		fremont: 'San Jose',
		// Chicago
		evanston: 'Chicago',
		naperville: 'Chicago',
		schaumburg: 'Chicago',
		'oak park': 'Chicago',
		// Denver
		aurora: 'Denver',
		boulder: 'Denver',
		lakewood: 'Denver',
		centennial: 'Denver',
		// Seattle
		bellevue: 'Seattle',
		redmond: 'Seattle',
		tacoma: 'Seattle',
		kirkland: 'Seattle',
		// Atlanta
		marietta: 'Atlanta',
		alpharetta: 'Atlanta',
		decatur: 'Atlanta',
		'sandy springs': 'Atlanta',
		// Phoenix
		scottsdale: 'Phoenix',
		tempe: 'Phoenix',
		mesa: 'Phoenix',
		chandler: 'Phoenix',
		'glendale|az': 'Phoenix',
		// Miami
		'fort lauderdale': 'Miami',
		'boca raton': 'Miami',
		'hollywood beach': 'Miami',
	};
	/** Cities that are already the primary metro anchor — no second city. */
	const alreadyLarge = new Set(
		[
			'dallas',
			'houston',
			'austin',
			'san antonio',
			'oklahoma city',
			'tulsa',
			'new york',
			'nyc',
			'los angeles',
			'chicago',
			'denver',
			'seattle',
			'atlanta',
			'phoenix',
			'miami',
			'san francisco',
			'san jose',
			'fort worth',
			'ft worth',
			'ft. worth',
		].map((s) => s.toLowerCase()),
	);

	/** Primary city → largest suburb people also self-ID (LinkedIn / directories). */
	const largestSuburbByPrimary: Record<string, string> = {
		Dallas: 'Plano',
		'Fort Worth': 'Arlington',
		Houston: 'Pasadena',
		Austin: 'Round Rock',
		'San Antonio': 'New Braunfels',
		'Oklahoma City': 'Norman',
		Tulsa: 'Broken Arrow',
		'New York': 'Jersey City',
		'Los Angeles': 'Long Beach',
		Chicago: 'Aurora',
		Denver: 'Aurora',
		Seattle: 'Tacoma',
		Atlanta: 'Sandy Springs',
		Phoenix: 'Mesa',
		Miami: 'Fort Lauderdale',
		'San Francisco': 'Oakland',
		'San Jose': 'Fremont',
	};

	const fmt = (t: string) => (/^\w+$/.test(t) ? t : `"${t}"`);
	const uniqPush = (arr: string[], t: string) => {
		const v = String(t || '').replace(/"/g, '').trim();
		if (!v) return;
		if (arr.some((x) => x.toLowerCase() === v.toLowerCase())) return;
		arr.push(v);
	};
	const joinOr = (terms: string[]) => {
		if (!terms.length) return '';
		if (terms.length === 1) return terms[0]!;
		return `(${terms.map(fmt).join(' OR ')})`;
	};

	if (!cityRaw) {
		if (st === 'TX' || /texas/i.test(stateFull)) {
			return joinOr(['Dallas', largestSuburbByPrimary.Dallas!]);
		}
		if (st === 'OK' || /oklahoma/i.test(stateFull)) {
			return joinOr(['Oklahoma City', largestSuburbByPrimary['Oklahoma City']!]);
		}
		return String(stateFull || stateAbbrev || '').trim();
	}

	const canonAnchor: Record<string, string> = {
		nyc: 'New York',
		'ft worth': 'Fort Worth',
		'ft. worth': 'Fort Worth',
		okc: 'Oklahoma City',
	};

	if (alreadyLarge.has(cityKey)) {
		const primary = canonAnchor[cityKey] || cityRaw;
		const terms: string[] = [];
		uniqPush(terms, primary);
		const suburb = largestSuburbByPrimary[primary];
		if (suburb) uniqPush(terms, suburb);
		return joinOr(terms);
	}

	const stKey = st ? `${cityKey}|${st.toLowerCase()}` : '';
	const large = (stKey && nearestLarge[stKey]) || nearestLarge[cityKey];
	if (!large) {
		// Unmapped suburb: city only (do not invent metro soup).
		return cityRaw;
	}

	const terms: string[] = [];
	uniqPush(terms, cityRaw);
	uniqPush(terms, large);
	const suburb = largestSuburbByPrimary[large];
	if (suburb) uniqPush(terms, suburb);
	return joinOr(terms);
}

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

/**
 * Broad first-pass query: quoted display name only — no CRD/CIK/EIN/geo/keyword couples.
 * Person with first+last → `"First Last"` (e.g. "Melissa Plunkett"); firms → full quoted name.
 */
export function buildBroadNameOnlyQuery(input: SeedInput): string {
	const mode = detectEntityMode(input);
	const raw = String(input.name || '')
		.replace(/"/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!raw) return '';
	if (mode === 'person') {
		const { first, last } = parsePersonName(raw);
		const short = `${first} ${last}`.trim();
		if (first && last && short.split(/\s+/).length >= 2) return quote(short);
	}
	return quote(raw);
}

export type HarvestedSeedVars = {
	strictIds: SeedStrictId[];
	geo?: string;
	addressState?: string;
	addressHint?: string;
	fullStreetAddress?: string;
	secondaryTarget?: string;
	contextHints: string[];
	signals: string[];
};

const US_STATE_RE =
	/\b(Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia)\b/i;
const US_ST_ABBR_RE =
	/\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;

/**
 * Pull identity / place / org variables out of broad-name search titles, snippets, and URLs
 * so the follow-up seed queries can couple real discovered anchors (not only card IDs).
 */
export function harvestSeedVarsFromSearchHits(
	hits: Array<{ title?: string; content?: string; url?: string; snippet?: string }>,
	opts?: { subjectName?: string },
): HarvestedSeedVars {
	const out: HarvestedSeedVars = {
		strictIds: [],
		contextHints: [],
		signals: [],
	};
	const seenId = new Set<string>();
	const seenHint = new Set<string>();
	const pushId = (scheme: string, value: string, signal: string) => {
		const v = String(value || '').trim();
		if (!v) return;
		const key = `${scheme}:${v}`;
		if (seenId.has(key)) return;
		seenId.add(key);
		out.strictIds.push({ scheme, value: v });
		out.signals.push(signal);
	};
	const pushHint = (h: string, signal?: string) => {
		const t = String(h || '')
			.replace(/\s+/g, ' ')
			.trim();
		if (t.length < 3 || t.length > 80) return;
		const low = t.toLowerCase();
		if (seenHint.has(low)) return;
		const subj = String(opts?.subjectName || '').toLowerCase();
		if (subj && (low === subj || subj.includes(low))) return;
		seenHint.add(low);
		out.contextHints.push(t);
		if (signal) out.signals.push(signal);
	};

	for (const hit of hits.slice(0, 24)) {
		const title = String(hit.title || '');
		const body = String(hit.content || hit.snippet || '');
		const url = String(hit.url || '');
		const blob = `${title}\n${body}\n${url}`;

		// URL-shaped IDs
		const bcInd = url.match(/brokercheck\.finra\.org\/(?:individual|person)\/(?:summary\/)?(\d{4,10})/i);
		if (bcInd) pushId('finra_crd', bcInd[1]!, 'url:brokercheck-individual');
		const bcFirm = url.match(/brokercheck\.finra\.org\/firm\/(?:summary\/)?(\d{4,10})/i);
		if (bcFirm) pushId('finra_crd', bcFirm[1]!, 'url:brokercheck-firm');
		const aiInd = url.match(/adviserinfo\.sec\.gov\/(?:individual|person)\/(?:summary\/)?(\d{4,10})/i);
		if (aiInd) pushId('finra_crd', aiInd[1]!, 'url:adviserinfo-individual');
		const aiFirm = url.match(/adviserinfo\.sec\.gov\/firm\/(?:summary\/)?(\d{4,10})/i);
		if (aiFirm) pushId('finra_crd', aiFirm[1]!, 'url:adviserinfo-firm');
		const cikUrl = url.match(/[?&]CIK=0*(\d{1,10})\b/i) || url.match(/\/CIK(\d{1,10})\b/i);
		if (cikUrl) pushId('sec_cik', cikUrl[1]!.padStart(10, '0'), 'url:cik');

		// Text-shaped IDs (never invent — only explicit labels)
		for (const m of blob.matchAll(/\bCRD[#:\s]*([0-9]{4,10})\b/gi)) {
			pushId('finra_crd', m[1]!, 'text:crd');
		}
		for (const m of blob.matchAll(/\bCIK[#:\s]*0*([0-9]{1,10})\b/gi)) {
			pushId('sec_cik', m[1]!.padStart(10, '0'), 'text:cik');
		}
		for (const m of blob.matchAll(/\b(?:EIN|FEIN|Tax ID)[#:\s]*([0-9]{2}-?[0-9]{7})\b/gi)) {
			pushId('irs_ein', m[1]!.replace(/-/, ''), 'text:ein');
		}
		for (const m of blob.matchAll(/\bLEI[#:\s]*([0-9A-Z]{20})\b/gi)) {
			pushId('lei', m[1]!, 'text:lei');
		}

		// City, ST patterns (1–3 title-case tokens; skip long preamble like "Registered in Austin")
		const citySt = blob.match(
			/\b([A-Z][a-z]+(?:[\s-][A-Z][a-z]+){0,2}),\s*(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/,
		);
		if (citySt) {
			const city = citySt[1]!.trim();
			const st = citySt[2]!.toUpperCase();
			const noise = /\b(registered|formerly|based|located|inc|llc|corp|company|services)\b/i.test(city);
			if (!noise) {
				if (!out.geo) out.geo = `${city}, ${expandStateCode(st) || st}`;
				if (!out.addressState) out.addressState = expandStateCode(st) || st;
				pushHint(city, 'text:city');
				out.signals.push(`geo:${city},${st}`);
			} else if (!out.addressState) {
				out.addressState = expandStateCode(st) || st;
				out.signals.push(`state:${st}`);
			}
		} else {
			const stName = blob.match(US_STATE_RE);
			if (stName && !out.addressState) {
				out.addressState = stName[1]!;
				out.signals.push(`state:${stName[1]}`);
			} else {
				const stAb = blob.match(US_ST_ABBR_RE);
				if (stAb && !out.addressState) {
					out.addressState = expandStateCode(stAb[1]!) || stAb[1]!;
					out.signals.push(`state:${stAb[1]}`);
				}
			}
		}

		// Street-ish lines
		const street = blob.match(
			/\b(\d{1,6}\s+[A-Z][A-Za-z0-9 .'-]{2,40}\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Way|Pkwy|Parkway|Hwy|Highway)\.?)\b/,
		);
		if (street && !out.fullStreetAddress) {
			out.fullStreetAddress = street[1]!.replace(/\s+/g, ' ').trim();
			out.signals.push('text:street');
		}

		// LinkedIn / news "Name - Title at Company" / "at Company"
		const atCo =
			title.match(/\bat\s+([A-Z][A-Za-z0-9&.,' -]{2,60}?)(?:\s*[|·•-]|$)/) ||
			title.match(/\b(?:CEO|President|Director|Partner|Manager|Advisor|Analyst)\s+(?:of|at|,)\s+([A-Z][A-Za-z0-9&.,' -]{2,60})/i);
		if (atCo) {
			const co = atCo[1]!.replace(/\s+/g, ' ').trim();
			if (!out.secondaryTarget) out.secondaryTarget = co;
			pushHint(co, 'text:employer');
		}

		// OpenCorporates / company registry hosts → org hint from title
		if (/opencorporates\.com|sec\.gov|bloomberg\.com|reuters\.com/i.test(url)) {
			const t = title.split(/[|·•-]/)[0]?.trim();
			if (t && t.length >= 4) pushHint(t.slice(0, 60), 'host:corp');
		}
	}

	if (out.contextHints.length && !out.addressHint) {
		out.addressHint = out.contextHints[0];
	}
	return out;
}

/** Merge harvested broad-search vars into a SeedInput (card values win when already set). */
export function mergeHarvestedIntoSeedInput(
	input: SeedInput,
	harvested: HarvestedSeedVars,
): SeedInput {
	const existingIds = new Set(
		(input.strictIds || [])
			.map((s) => `${s.scheme}:${s.value}`)
			.concat(input.sourceId ? [`source:${input.sourceId}`] : []),
	);
	const strictIds = [...(input.strictIds || [])];
	for (const sid of harvested.strictIds) {
		const key = `${sid.scheme}:${sid.value}`;
		if (existingIds.has(key)) continue;
		// Prefer non-finra_crd for SearX couples; still keep CRD on vars for scoring.
		existingIds.add(key);
		strictIds.push(sid);
	}
	const contextHints = Array.from(
		new Set([...(input.contextHints || []), ...harvested.contextHints].map((h) => h.trim()).filter(Boolean)),
	).slice(0, 12);
	return {
		...input,
		strictIds,
		sourceId: input.sourceId || harvested.strictIds[0]?.value,
		geo: input.geo || harvested.geo,
		addressState: input.addressState || harvested.addressState,
		addressHint: input.addressHint || harvested.addressHint,
		fullStreetAddress: input.fullStreetAddress || harvested.fullStreetAddress,
		secondaryTarget: input.secondaryTarget || harvested.secondaryTarget,
		contextHints,
	};
}

/** Build ≤36 deduplicated SearX queries for seed stage (broad quoted name first). */
export function buildSeedQueries(input: SeedInput): {
	mode: SeedEntityMode;
	queries: string[];
} {
	const mode = detectEntityMode(input);
	const queries: string[] = [];
	const id = input.sourceId?.trim();
	const strictIds = collectStrictIds(input);

	// Lead with broad quoted name — unless deed/geo-required (namesake trap).
	const requireGeo = input.requireGeoSearch === true;
	const broad = buildBroadNameOnlyQuery(input);
	if (broad && !requireGeo) queries.push(broad);
	if (broad && requireGeo) {
		const geoLead = [input.geo, input.addressState, input.addressHint]
			.map((s) => String(s || '').trim())
			.filter(Boolean)[0];
		if (geoLead) queries.push(`${broad} ${quote(geoLead)}`.replace(/\s+/g, ' ').trim());
	}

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
			// Broad already added shortName; keep other variants without re-pushing shortName alone.
			queries.push(`"${full}"`, `"${initialName}"`, `"${last}, ${first}"`);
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

		// Bucket 3b: LinkedIn — living persons ≤60 only (skip age>60 / deceased)
		if (!input.skipCurrentIdentitySources) {
			const cityForLi =
				String(input.addressHint || '')
					.split(',')[0]
					?.replace(/^\d+[\w-]*\s+/, '')
					.trim() ||
				String(input.geo || '')
					.split(',')[0]
					?.trim() ||
				'';
			// Prefer explicit city from fullStreetAddress when present (e.g. Carrollton, TX 75006)
			const street = String(input.fullStreetAddress || '').trim();
			const streetCity =
				street.match(/,\s*([A-Za-z .'-]+)\s*,\s*[A-Z]{2}\b/)?.[1]?.trim() ||
				street.match(/\b([A-Za-z .'-]+)\s+[A-Z]{2}\s+\d{5}\b/)?.[1]?.trim() ||
				'';
			const metro = seedPersonAddressCityAndNearestLarge(streetCity || cityForLi, state || String(input.addressState || ''), state || '');
			const liGeo = metro || geoToken || '';
			queries.push(
				`site:linkedin.com/in "${full}"${liGeo ? ` ${liGeo}` : ''}`.replace(/\s+/g, ' ').trim(),
				`site:linkedin.com/in "${shortName}"${liGeo ? ` ${liGeo}` : ''}`.replace(/\s+/g, ' ').trim(),
			);
			if (initialName && initialName !== shortName && initialName !== full) {
				queries.push(
					`site:linkedin.com/in "${initialName}"${liGeo ? ` ${liGeo}` : ''}`.replace(/\s+/g, ' ').trim(),
				);
			}
			if (liGeo) {
				queries.push(`site:linkedin.com/in "${full}"`.replace(/\s+/g, ' ').trim());
			}
		}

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
		const needsPlace = entityNeedsPlaceCouple(entity);
		const nameTokens = entity.replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean);
		/** Distinctive 3+ word names (e.g. DURANT PARTNERS LLC): bare quoted name only. */
		/** Churches / denominations always take city+state — never bare-name-only. */
		const bareNameOnly = !generic && !needsPlace && nameTokens.length >= 3;
		const state = primaryState(input);
		const stateShort = state ? stateAbbrev(input, state) : '';
		const placeForce = Boolean(input.placeKind && input.placeKind !== 'unknown');
		const fullGeo = (input.geo || '').trim();
		const geoCouple =
			placeForce || generic || needsPlace
				? // Prefer city+state string for congregations; fall back to state / abbrev.
					(needsPlace && fullGeo ? fullGeo : undefined) ||
					stateShort ||
					state ||
					fullGeo ||
					undefined
				: undefined;

		// Distinctive names: bare entity first; 3+ words stay on that single term.
		// Region city/county/state: NEVER bare-name alone — always couple state/geo.
		if (placeForce && geoCouple) {
			const placeCore = entity.split(',')[0]!.trim() || coreName;
			queries.push(
				`${quote(placeCore)} ${quote(geoCouple)}`,
				`${quote(entity)}`,
				`${quote(placeCore)} ${state || geoCouple} history`,
				`${quote(placeCore)} ${state || geoCouple} (city OR town OR county OR government OR .gov)`,
				`intitle:${quote(placeCore)} ${quote(geoCouple)}`,
			);
			if (
				input.placeKind === 'city' &&
				stateShort &&
				stateShort !== 'MI' &&
				/\bbelle\s+isle\b/i.test(placeCore)
			) {
				queries.push(`${quote(placeCore)} ${quote(geoCouple)} -Michigan -Detroit`);
			}
		} else if (bareNameOnly) {
			queries.push(quote(entity));
		} else if (needsPlace && geoCouple) {
			const placeCore = entity.split(',')[0]!.trim() || coreName;
			queries.push(
				`${quote(placeCore)} ${quote(geoCouple)}`,
				`${quote(entity)} ${quote(geoCouple)}`,
				`${quote(placeCore)} ${geoCouple} (church OR pastor OR parish OR umc OR congregation)`,
				`intitle:${quote(placeCore)} ${quote(geoCouple)}`,
			);
		} else if (!generic) {
			queries.push(quote(entity), quote(coreName), `intitle:${quote(coreName)}`);
			if (geoCouple) {
				queries.push(`${quote(entity)} ${quote(geoCouple)}`, `${quote(coreName)} ${quote(geoCouple)}`);
			}
		} else if (geoCouple) {
			queries.push(`${quote(entity)} ${quote(geoCouple)}`, `${quote(coreName)} ${geoCouple}`);
		} else {
			queries.push(quote(entity));
		}

		// Alternate strict IDs — never OR them together.
		// Skip finra_crd: regulatory detail is local (visualizer/OCR); select-time API refresh
		// handles freshness — do not drive SearX with CRD/BrokerCheck queries.
		for (const sid of strictIds.slice(0, 8)) {
			if (sid.scheme === 'finra_crd') continue;
			const label =
				sid.scheme === 'sec_cik' || sid.scheme === 'cik'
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
		if (!bareNameOnly && !placeForce) {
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
		mode === 'person'
			? PERSON_SEARCH_SITE_EXCLUDES.map((d) => `-site:${d}`).join(' ')
			: CORP_SEARCH_SITE_EXCLUDES.map((d) => `-site:${d}`).join(' ');
	// Generation minuses are NOT applied to every name query — only the pointed
	// subset pushed above when disambiguation is needed (see excludeTerms / seedVars).
	// Keep the broad quoted-name query pure (no -site: / ID couples) and first.
	const uniqueQueries = Array.from(
		new Set(
			queries
				.map((q) => q.replace(/\s+/g, ' ').trim())
				.filter((q) => q.length >= 3)
				.map((q) => {
					if (!requireGeo && broad && q === broad) return q;
					return siteExcludes && !q.includes('-site:') ? `${q} ${siteExcludes}` : q;
				}),
		),
	);
	const ordered =
		!requireGeo && broad && uniqueQueries.includes(broad)
			? [broad, ...uniqueQueries.filter((q) => q !== broad)]
			: uniqueQueries.filter((q) => !(requireGeo && broad && q === broad));
	return { mode, queries: ordered.slice(0, 36) };
}
