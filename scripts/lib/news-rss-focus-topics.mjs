/**
 * Preferred historic-news focus for daily high-signal ingest:
 * laws/land/military/government, science & bioengineering, photonic/quantum,
 * geomagnetic / geodynamo / polar regions, private explorations & digs,
 * significant deals and forums — not small personal stories, pet pieces,
 * worker anecdotes, or routine earnings.
 */

export const DEFAULT_FOCUS_TOPICS = [
	// Forums / summits / multilateral
	'World Economic Forum',
	'WEF',
	'Davos',
	'AMNC',
	'Annual Meeting',
	'summit',
	'G7',
	'G20',
	'COP30',
	'COP31',
	'UN General Assembly',
	'Security Council',
	'multilateral',
	'Bretton Woods',
	'ASEAN',
	'NATO',
	'North Atlantic Council',
	// Money / deals (keep significant — paired with significance gate)
	'billion',
	'million contract',
	'contract award',
	'acquisition',
	'merger',
	'joint venture',
	'critical minerals',
	'private equity',
	'venture funding',
	// Geology / earth / magnetic / polar / digs
	'seismic',
	'earthquake',
	'geology',
	'geotech',
	'geomagnetic',
	'magnetic field',
	'magnetosphere',
	'geodynamo',
	'geo-dynamo',
	'dynamo theory',
	'space weather',
	'solar storm',
	'aurora',
	'magnetic pole',
	'north magnetic',
	'south magnetic',
	'Arctic',
	'Antarctic',
	'Svalbard',
	'Greenland ice',
	'excavation',
	'archaeological dig',
	'archaeology',
	'expedition',
	'exploration drilling',
	'subsurface',
	'aquifer',
	'USGS',
	// Quantum / photonics / bioengineering / blood science
	'quantum',
	'photonic',
	'photonics',
	'quantum computing',
	'bioengineering',
	'biotech',
	'synthetic biology',
	'gene therapy',
	'CRISPR',
	'blood plasma',
	'synthetic blood',
	'blood product',
	'hematology',
	// Land / deeds / property law
	'land deed',
	'property deed',
	'quitclaim',
	'eminent domain',
	'land grant',
	'cadastral',
	'real property',
	'mineral rights',
	// Military / defense
	'MILCON',
	'Sentinel',
	'ICBM',
	'shipyard',
	'defense',
	'defence',
	'USACE',
	'Army Corps',
	'Vandenberg',
	'Global Strike',
	'DoD',
	'Pentagon',
	// Law / regulation / government
	'legislation',
	'statute',
	'permitting reform',
	'regulation',
	'Congress passes',
	'Senate passes',
	'House passes',
	'executive order',
	'sanctions',
	'treaty',
	'FOIA',
	'federal rule',
	'rulemaking',
];

/** Headline/body cues that an item is “significant” enough for a historic_event card. */
const SIGNIFICANCE_RE =
	/\b(?:billion|\$\d|\d\s*billion|treaty|executive order|legislation|statute|sanctions|magnitude\s+\d|earthquake|geomagnetic|magnetic\s+(?:field|pole|storm)|geodynamo|solar\s+storm|space\s+weather|quantum|photonic|CRISPR|bioengineering|synthetic\s+biolog|gene\s+therap|excavation|archaeolog|expedition|Arctic|Antarctic|magnetic\s+north|magnetic\s+south|MILCON|ICBM|NATO|WEF|Davos|G7|G20|Security Council|eminent\s+domain|mineral\s+rights|land\s+deed|critical\s+minerals|contract\s+award|acquisition|merger)\b/i;

/**
 * Small personal / human-interest stories (skip for historic timelines).
 */
const SMALL_PERSONAL_TITLE_RE =
	/\b(?:heartwarming|viral (?:tiktok|video|clip)|local hero|my journey|our family|wedding day|birthday surprise|proud (?:mom|dad|parent)|meet the|day in the life|feel[- ]good|tear[- ]jerker|wholesome|adopted (?:a |their )?(?:dog|cat|puppy)|blood drive|donates? blood|fundraiser for|goFundMe|neighborhood watch|high school (?:student|senior)|prom night|retirement party|surprise party)\b/i;

const SMALL_PERSONAL_BODY_RE =
	/\b(?:told our reporter|spoke exclusively about (?:his|her|their) (?:family|struggle)|personal struggle|overcame adversity with the help of neighbors)\b/i;

const PERSONAL_INJURY_TITLE_RE =
	/\b(?:electrical injury|cumulative injur(?:y|ies)|worker(?:s)? (?:injured|hurt|killed|shocked)|shock injury|personal injury|deserve(?:d)? a .{0,20}(?:safety )?fine|lock\s*out\s*tag\s*out|OSHA .{0,40}injury|injury deserve|safety fine for .{0,40}injury|hurt on the job|workplace injury|prevent .{0,40}injur(?:y|ies) among .{0,40}workers?)\b/i;

const PERSONAL_INJURY_BODY_RE =
	/\b(?:administrative law judge|lock\s*out\/?\s*tag\s*out|worker was (?:shocked|injured|electrocuted)|personal injury|injury case)\b/i;

/** Pet / animal-breeder human-interest (skip for historic timelines). */
const PET_STORY_TITLE_RE =
	/\b(?:puppies?|kitten(?:s)?|dog breeder|puppy mill|cat breeder|pet shop|sick (?:puppies?|dogs?|kittens?|cats?)|selling (?:sick )?(?:puppies?|dogs?|kittens?)|rescue (?:dog|cat|puppy|kitten)|animal rescue|pet adoption|stray (?:dogs?|cats?)|exotic pet)\b/i;

const PET_STORY_BODY_RE =
	/\b(?:dog breeder|puppy mill|breeding (?:dogs?|puppies?|cats?)|selling .{0,40}(?:puppies?|kittens?) for .{0,20}(?:£|\$|€)|secret filming .{0,40}(?:breeder|puppies?|dogs?))\b/i;

/** Routine quarterly earnings / revenue-release stories (skip for historic timelines). */
const QUARTERLY_EARNINGS_TITLE_RE =
	/\b(?:quarterly (?:earnings|results|revenue|profit)|(?:Q[1-4]|first|second|third|fourth)[- ]quarter (?:earnings|results|revenue|profit|guidance)|(?:earnings|results) (?:call|report|release)|(?:beats|misses|meets) (?:earnings|estimates|EPS)|revenue growth in Q[1-4]|delivers .{0,40}revenue growth in Q[1-4]|Q[1-4] \d{4} (?:earnings|results|revenue|profit)|reports? (?:Q[1-4]|quarterly) (?:revenue|earnings|results|profit)|(?:net (?:income|profit)|EBITDA|EPS) .{0,30}(?:Q[1-4]|quarter))\b/i;

const QUARTERLY_EARNINGS_BODY_RE =
	/\b(?:reported (?:Q[1-4]|quarterly) (?:revenue|earnings|results)|(?:Q[1-4]|quarterly) (?:earnings|results) (?:call|release)|year[- ]over[- ]year revenue growth of|adjusted EBITDA for the (?:quarter|period))\b/i;

const PROFILE_NAME_STOP = new Set(
	[
		'inc',
		'llc',
		'ltd',
		'corp',
		'corporation',
		'company',
		'group',
		'the',
		'and',
		'of',
		'united states',
		'u.s.',
		'us',
		'new',
		'bank',
		'national',
		'international',
		'services',
		'holdings',
		'partners',
		'capital',
		'management',
		'financial',
		'securities',
		'investment',
		'advisors',
		'advisory',
	].map((s) => s.toLowerCase()),
);

/**
 * @param {string[]} topics
 * @param {{ title?: string, summary?: string, description?: string, rssBody?: string }} item
 */
export function itemMatchesFocusTopics(item, topics = DEFAULT_FOCUS_TOPICS) {
	const list = (topics || []).map(String).filter(Boolean);
	if (!list.length) return true;
	const hay = `${item.title || ''} ${item.description || ''} ${item.summary || ''} ${item.rssBody || ''}`.toLowerCase();
	return list.some((k) => {
		const needle = String(k || '')
			.trim()
			.toLowerCase();
		if (!needle) return false;
		if (/\s/.test(needle) || needle.length >= 12) return hay.includes(needle);
		const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'i').test(hay);
	});
}

/**
 * True when the item looks like a significant headline (not routine chatter).
 * @param {{ title?: string, summary?: string, description?: string, rssBody?: string }} item
 */
export function itemHasSignificance(item = {}) {
	const hay = `${item.title || ''}\n${item.description || ''}\n${item.summary || ''}\n${String(item.rssBody || '').slice(0, 1_500)}`;
	return SIGNIFICANCE_RE.test(hay);
}

/**
 * Match against notable existing profile names (firms/regions/gov).
 * @param {{ title?: string, summary?: string, description?: string, rssBody?: string }} item
 * @param {string[]} profileNames
 */
export function itemMatchesProfileNames(item, profileNames = []) {
	const list = (profileNames || []).map(String).filter((n) => n && n.length >= 5);
	if (!list.length) return { matched: false, name: null };
	const hay = `${item.title || ''} ${item.description || ''} ${item.summary || ''}`.toLowerCase();
	for (const name of list) {
		const needle = name.toLowerCase().trim();
		if (needle.length < 5) continue;
		if (PROFILE_NAME_STOP.has(needle)) continue;
		if (hay.includes(needle)) return { matched: true, name };
	}
	return { matched: false, name: null };
}

/**
 * Worker-anecdote / personal-injury safety stories (skip for historic timelines).
 * @param {{ title?: string, summary?: string, description?: string }} input
 */
export function classifyPersonalInjuryStory(input = {}) {
	const title = String(input.title || '');
	const body = String(input.summary || input.description || '');
	const reasons = [];
	if (PERSONAL_INJURY_TITLE_RE.test(title)) reasons.push('personal_injury_title');
	if (PERSONAL_INJURY_BODY_RE.test(title) || PERSONAL_INJURY_BODY_RE.test(body.slice(0, 1_500))) {
		if (!reasons.includes('personal_injury_body')) reasons.push('personal_injury_body');
	}
	if (/\bdeserve|\binjury\b.*\b(?:fine|penalty|osha)\b|\b(?:fine|penalty|osha)\b.*\binjury\b/i.test(title)) {
		if (!reasons.length) reasons.push('injury_fine_framing');
	}
	return { soft: reasons.length > 0, reasons, score: reasons.length ? 4 : 0 };
}

/**
 * Pet / animal-breeder human-interest stories (skip for historic timelines).
 * @param {{ title?: string, summary?: string, description?: string }} input
 */
export function classifyPetStory(input = {}) {
	const title = String(input.title || '');
	const body = String(input.summary || input.description || '');
	const reasons = [];
	if (PET_STORY_TITLE_RE.test(title)) reasons.push('pet_story_title');
	if (PET_STORY_BODY_RE.test(title) || PET_STORY_BODY_RE.test(body.slice(0, 1_500))) {
		if (!reasons.includes('pet_story_body')) reasons.push('pet_story_body');
	}
	return { soft: reasons.length > 0, reasons, score: reasons.length ? 4 : 0 };
}

/**
 * Routine quarterly earnings / revenue-release stories (skip for historic timelines).
 * @param {{ title?: string, summary?: string, description?: string }} input
 */
export function classifyQuarterlyEarnings(input = {}) {
	const title = String(input.title || '');
	const body = String(input.summary || input.description || '');
	const reasons = [];
	if (QUARTERLY_EARNINGS_TITLE_RE.test(title)) reasons.push('quarterly_earnings_title');
	if (QUARTERLY_EARNINGS_BODY_RE.test(title) || QUARTERLY_EARNINGS_BODY_RE.test(body.slice(0, 1_500))) {
		if (!reasons.includes('quarterly_earnings_body')) reasons.push('quarterly_earnings_body');
	}
	return { soft: reasons.length > 0, reasons, score: reasons.length ? 4 : 0 };
}

/**
 * Small personal / human-interest stories (skip for historic timelines).
 * @param {{ title?: string, summary?: string, description?: string }} input
 */
export function classifySmallPersonalStory(input = {}) {
	const title = String(input.title || '');
	const body = String(input.summary || input.description || '');
	const reasons = [];
	if (SMALL_PERSONAL_TITLE_RE.test(title)) reasons.push('small_personal_title');
	if (SMALL_PERSONAL_BODY_RE.test(title) || SMALL_PERSONAL_BODY_RE.test(body.slice(0, 1_500))) {
		if (!reasons.includes('small_personal_body')) reasons.push('small_personal_body');
	}
	return { soft: reasons.length > 0, reasons, score: reasons.length ? 4 : 0 };
}
