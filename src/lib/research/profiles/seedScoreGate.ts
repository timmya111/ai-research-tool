/**
 * Dual-mode score gate for seed SearX hits.
 * Person: boost Métis/VAC/genealogy + address/state/context; allow partial-name
 * matches when wall/GDI/Saskatchewan context aligns; downrank BrokerCheck spam.
 * Corporate: boost SEC/OpenCorporates; downrank ticker SEO farms.
 */

import { expandStateCode, STATE_EXPAND } from '@/lib/research/profiles/seedQueryBuilder';

export type SeedSearxHit = {
	url: string;
	title: string;
	content?: string;
	engines?: string[];
	engine?: string | null;
};

export type SeedScoredHit = SeedSearxHit & {
	score: number;
	isPdf: boolean;
	matchedSignals: string[];
};

const PERSON_NOISE_DOMAINS = [
	'brokercheck.finra.org',
	'whitepages.com',
	'spokeo.com',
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
	'adviserinfo.sec.gov',
];

/** People-finder / data-broker hosts — high fraud / loose identity; never seed from these. */
const PERSON_PEOPLE_FINDER_DOMAINS = [
	'whitepages.com',
	'spokeo.com',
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
];

const PERSON_BOOST_DOMAINS = [
	'.ca',
	'gdins.org',
	'metismuseum.ca',
	'metis',
	'veterans.gc.ca',
	'findagrave.com',
	'legacy.com',
	'bac-lac.gc.ca',
	'ancestry',
	'familysearch.org',
	'wikitree.com',
	'gg.ca',
];

const CORP_NOISE_DOMAINS = [
	'finance.yahoo.com',
	'marketwatch.com',
	'simplywall.st',
	'tipranks.com',
	'zacks.com',
	'fool.com',
	'seekingalpha.com',
	'macrotrends.net',
];

const CORP_BOOST_DOMAINS = [
	'sec.gov',
	'sedarplus.ca',
	'gleif.org',
	'opencorporates.com',
	'icij.org',
	'littlesis.org',
	'courtlistener.com',
	'justice.gov',
	'federalreserve.gov',
	'finra.org',
];

const CONTEXT_PHRASES = [
	'métis veterans memorial wall',
	'metis veterans memorial wall',
	'métis veterans memorial',
	'metis veterans memorial',
	'gabriel dumont institute',
	'gabriel dumont',
	'gdins.org',
	'metis museum',
	'métis museum',
	'veterans affairs',
	'saskatchewan',
	'saskatoon',
];

function geoTokens(input: {
	geo?: string;
	addressState?: string;
	addressHint?: string;
	fullStreetAddress?: string;
	contextHints?: string[];
}): string[] {
	const bits: string[] = [];
	const push = (s: string | undefined | null) => {
		const t = String(s || '').trim();
		if (!t) return;
		bits.push(t);
		const exp = expandStateCode(t);
		if (exp && exp !== t) bits.push(exp);
	};
	push(input.addressState);
	for (const part of String(input.geo || '').split(/[\s,/|]+/)) push(part);
	for (const h of input.contextHints || []) push(h);
	// Pull province/city words from raw address
	const addr = `${input.addressHint || ''} ${input.fullStreetAddress || ''}`.trim();
	for (const m of addr.matchAll(
		/\b(Saskatchewan|Manitoba|Alberta|Saskatoon|Canada|Métis|Metis|Gabriel Dumont|GDI)\b/gi,
	)) {
		push(m[1]);
	}
	// City / ZIP-ish tokens from street lines (Google often echoes street+city)
	for (const part of addr.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
		if (/^\d{5}(-\d{4})?$/.test(part)) push(part.slice(0, 5));
		else if (part.length >= 3 && !/^\d/.test(part)) push(part.split(/\s+/)[0]);
	}
	// Expand any 2-letter codes present
	for (const [code, name] of Object.entries(STATE_EXPAND)) {
		if (new RegExp(`\\b${code}\\b`, 'i').test(addr) || new RegExp(`\\b${code}\\b`, 'i').test(String(input.geo || ''))) {
			bits.push(name);
		}
	}
	return Array.from(
		new Set(
			bits
				.map((b) => b.toLowerCase())
				.filter((b) => b.length > 1 && !/^(ca|us|the|and|of|st|ave|rd|dr|ln|ct)$/i.test(b)),
		),
	);
}

export function scoreAndFilterSeedResults(
	results: SeedSearxHit[],
	input: {
		name: string;
		sourceId?: string;
		strictIds?: Array<{ scheme: string; value: string }>;
		geo?: string;
		addressState?: string;
		addressHint?: string;
		fullStreetAddress?: string;
		contextHints?: string[];
		secondaryTarget?: string;
		excludeTerms?: string[];
	},
	mode: 'person' | 'corporate',
	minScore = 15,
): SeedScoredHit[] {
	const seenUrls = new Set<string>();
	const scored: SeedScoredHit[] = [];
	const nameParts = input.name
		.toLowerCase()
		.split(/\s+/)
		.filter((t) => t.length > 1);
	const lastName = nameParts.length ? nameParts[nameParts.length - 1] : '';
	const firstName = nameParts[0] || '';
	const geos = geoTokens(input);

	for (const item of results) {
		if (!item.url || seenUrls.has(item.url)) continue;
		seenUrls.add(item.url);

		let score = 0;
		const signals: string[] = [];
		const urlLower = item.url.toLowerCase();
		const textLower = `${item.title || ''} ${item.content || ''}`.toLowerCase();
		const isPdf = urlLower.endsWith('.pdf') || urlLower.includes('.pdf?') || urlLower.includes('/pdf');

		// 1. Partial name — surname + any given-name token (exact full-name not required)
		const matchedTokens = nameParts.filter((t) => t.length > 2 && textLower.includes(t));
		const hasLast = Boolean(lastName && lastName.length > 2 && textLower.includes(lastName));
		const hasFirst = Boolean(firstName && firstName.length > 2 && textLower.includes(firstName));
		if (hasLast && hasFirst) {
			score += 18;
			signals.push('name_first_last');
		} else if (hasLast) {
			score += 10;
			signals.push('name_surname');
		}
		score += matchedTokens.length * 4;

		if (input.sourceId) {
			const idLower = input.sourceId.toLowerCase();
			const idCore = idLower.replace(/^gdi-metis-wall:/i, '').split(':')[0];
			if (textLower.includes(idLower) || (idCore && textLower.includes(idCore))) {
				score += 35;
				signals.push('exact_source_id');
			}
		}

		// Strict IDs kept as decision vars (Google / multi-engine hits often cite CRD/CIK/EIN)
		for (const sid of input.strictIds || []) {
			const v = String(sid.value || '').trim().toLowerCase();
			if (!v || v.length < 3) continue;
			if (textLower.includes(v) || urlLower.includes(v)) {
				score += 28;
				signals.push(`strict_id:${sid.scheme || 'id'}`);
			}
		}

		// Full street — strong person disambiguation when Google returns directory/deed pages
		const street = String(input.fullStreetAddress || '').trim();
		if (street.length >= 8) {
			const streetLower = street.toLowerCase();
			const streetCore = streetLower.split(',')[0].trim();
			const house = streetCore.match(/^(\d+[\w-]*)/)?.[1];
			if (textLower.includes(streetLower) || textLower.includes(streetCore)) {
				score += 26;
				signals.push('full_street');
			} else if (house && house.length >= 2 && textLower.includes(house)) {
				const road = streetCore.replace(/^\d+[\w-]*\s+/, '').trim();
				if (road.length >= 4 && textLower.includes(road)) {
					score += 18;
					signals.push('street_house_road');
				}
			}
		}

		const secondary = String(input.secondaryTarget || '').trim().toLowerCase();
		if (secondary.length >= 3 && (textLower.includes(secondary) || urlLower.includes(secondary.replace(/\s+/g, '')))) {
			score += 16;
			signals.push('secondary_target');
		}

		// 2. Address / state / geo tokens (Saskatchewan beats bare SK)
		let geoHits = 0;
		for (const g of geos) {
			if (g.length > 2 && textLower.includes(g)) {
				geoHits += 1;
			}
		}
		if (geoHits) {
			score += Math.min(28, 10 + geoHits * 6);
			signals.push(`geo_match:${geoHits}`);
		}

		// 3. Contextual place/org (Wall / GDI) — can carry a surname-only hit
		let contextHits = 0;
		for (const phrase of CONTEXT_PHRASES) {
			if (textLower.includes(phrase) || urlLower.includes(phrase.replace(/\s+/g, ''))) {
				contextHits += 1;
				signals.push(`ctx:${phrase}`);
			}
		}
		for (const h of input.contextHints || []) {
			const hl = h.toLowerCase();
			if (hl.length > 3 && (textLower.includes(hl) || urlLower.includes(hl.replace(/\s+/g, '')))) {
				contextHits += 1;
				signals.push(`ctx_hint:${h.slice(0, 40)}`);
			}
		}
		if (contextHits) {
			score += Math.min(36, contextHits * 12);
		}
		// Surname + Métis/GDI/Saskatchewan context without exact full name
		if (hasLast && contextHits > 0 && !hasFirst) {
			score += 14;
			signals.push('surname_plus_context');
		}
		if (hasLast && geoHits > 0 && contextHits > 0) {
			score += 10;
			signals.push('surname_geo_context');
		}

		if (isPdf) {
			score += 18;
			signals.push('pdf_document');
		}

		const engines = item.engines?.length
			? item.engines
			: item.engine
				? [String(item.engine)]
				: [];
		if (engines.length > 1) {
			score += engines.length * 4;
			signals.push(`engines:${engines.join(',')}`);
		}

		if (mode === 'person') {
			if (PERSON_NOISE_DOMAINS.some((d) => urlLower.includes(d))) score -= 35;
			if (urlLower.includes('sec.gov') && !urlLower.includes('adviserinfo')) score -= 12;
			if (PERSON_BOOST_DOMAINS.some((d) => urlLower.includes(d))) {
				score += 22;
				signals.push('heritage_or_genealogy_domain');
			}
			const kinshipTerms = [
				'survived by',
				'predeceased by',
				'née',
				'obituary',
				'métis',
				'metis',
				'gabriel dumont',
				'veterans',
				'regiment',
				'scrip',
				'son of',
				'daughter of',
				'married',
				'memorial wall',
			];
			for (const term of kinshipTerms) {
				if (textLower.includes(term)) {
					score += 10;
					signals.push(`kw:${term}`);
				}
			}
		} else {
			if (CORP_NOISE_DOMAINS.some((d) => urlLower.includes(d))) score -= 30;
			if (CORP_BOOST_DOMAINS.some((d) => urlLower.includes(d))) {
				score += 22;
				signals.push('regulatory_or_graph_domain');
			}
			// Long forms scored here (queries stay short: owner / 13D / broker / agree).
			const corpTerms = [
				'subsidiary',
				'wholly owned',
				'affiliate',
				'parent company',
				'exhibit 21',
				'beneficial owner',
				'beneficial ownership',
				'majority shareholder',
				'schedule 13d',
				'schedule 13g',
				'13d',
				'13g',
				'13f',
				'joint venture',
				'credit facility',
				'registered agent',
				'managing director',
				'underwriter',
				'custodian',
				'prime broker',
				'master agreement',
				'indenture',
				'consent order',
				'formerly known as',
				'trustee',
				'grantor',
				'grantee',
				'mortgage',
				'deed',
				'parcel',
			];
			for (const term of corpTerms) {
				if (textLower.includes(term)) {
					score += 10;
					signals.push(`kw:${term}`);
				}
			}
		}

		// Person hits need a name token, source/strict id, or street — context alone is not enough
		const hasSourceSignal =
			signals.includes('exact_source_id') ||
			signals.some((s) => s.startsWith('strict_id:')) ||
			signals.includes('full_street') ||
			signals.includes('street_house_road');
		if (
			mode === 'person' &&
			!hasLast &&
			!hasFirst &&
			matchedTokens.length === 0 &&
			!hasSourceSignal
		) {
			continue;
		}

		if (score >= minScore) {
			scored.push({ ...item, score, isPdf, matchedSignals: Array.from(new Set(signals)) });
		}
	}

	return scored.sort((a, b) => b.score - a.score);
}
