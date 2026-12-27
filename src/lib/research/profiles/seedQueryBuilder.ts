/**
 * Dual-mode seed query builder (person kinship/heritage vs corporate ownership).
 * Strict ≤36 deduped queries; no Ollama.
 *
 * Person mode: injects address/state (esp. Saskatchewan), name variants, and
 * contextual anchors (Métis Veterans Memorial Wall / GDI) — not exact-name-only.
 * Person queries hard-exclude people-finder / data-broker hosts (-site:).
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

export type SeedInput = {
	name: string;
	entityType?: 'person' | 'corporate' | 'auto';
	/** Wall ID, CIK, LEI, CRD, registry number, etc. */
	sourceId?: string;
	/** Free-form geo string (may include city + expanded state + country). */
	geo?: string;
	/** Expanded state/province for query slots (e.g. "Saskatchewan", never bare "SK"). */
	addressState?: string;
	/** Raw address / place line from profile_locations (wall / institute / street). */
	addressHint?: string;
	/** Contextual place/org anchors (Memorial Wall, GDI, city, …). */
	contextHints?: string[];
	/** Optional 2nd entity for bridge/cross-relation discovery */
	secondaryTarget?: string;
};

const CORP_REGEX =
	/\b(inc|llc|ltd|corp|corporation|holdings|capital|partners|trust|bank|group|financial|lp|plc|gmbh|sa|ag|fund|ventures)\b/i;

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
};

export function expandStateCode(codeOrName: string | null | undefined): string | undefined {
	const raw = String(codeOrName || '').trim();
	if (!raw) return undefined;
	const upper = raw.toUpperCase();
	if (STATE_EXPAND[upper]) return STATE_EXPAND[upper];
	// Already a full name
	return raw;
}

export function detectEntityMode(input: SeedInput): SeedEntityMode {
	if (input.entityType && input.entityType !== 'auto') return input.entityType;
	return CORP_REGEX.test(input.name) ? 'corporate' : 'person';
}

function parsePersonName(fullName: string) {
	const parts = fullName.trim().split(/\s+/).filter(Boolean);
	const first = parts[0] || '';
	const last = parts.length > 1 ? parts[parts.length - 1] : '';
	const middle = parts.length > 2 ? parts.slice(1, -1).join(' ') : '';
	const middleInitial = middle ? middle[0] : '';
	return { full: fullName.trim(), first, middle, middleInitial, last, parts };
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
	// Initialisms: E. T. Clairmont / E. Clairmont
	if (first && last) push(`${first[0]}. ${last}`);
	if (first && middleInitial && last) push(`${first[0]}. ${middleInitial}. ${last}`);
	return Array.from(new Set(out));
}

function primaryState(input: SeedInput): string {
	if (input.addressState?.trim()) return expandStateCode(input.addressState) || input.addressState.trim();
	const geo = `${input.geo || ''} ${input.addressHint || ''}`.trim();
	// Prefer expanded province / country names already in geo
	const hit = geo.match(
		/\b(Saskatchewan|Manitoba|Alberta|British Columbia|Ontario|Quebec|Switzerland|Germany|France|United Kingdom|England|Scotland|Ireland|Australia|Japan|China|Mexico|Brazil|India)\b/i,
	);
	if (hit) return hit[1];
	const code = geo.match(/\b(SK|MB|AB|BC|ON|QC|CH|DE|FR|UK|GB|AU|JP|MX)\b/i);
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
	// City, Country raw lines (e.g. "Zurich, Switzerland")
	const countryTail = geo.match(/,\s*([A-Za-z][A-Za-z .\-]{2,40})\s*$/);
	if (countryTail) return countryTail[1].trim();
	const first = geo.split(/[,\s]+/).filter(Boolean)[0];
	if (first && first.length >= 3 && !/^(the|and|of)$/i.test(first)) {
		return expandStateCode(first) || first;
	}
	// Do NOT invent Canada — empty geo means rely on secondaryTarget / contextHints instead.
	return '';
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

/** Build ≤36 deduplicated SearX queries for seed stage. */
export function buildSeedQueries(input: SeedInput): {
	mode: SeedEntityMode;
	queries: string[];
} {
	const mode = detectEntityMode(input);
	const queries: string[] = [];
	const id = input.sourceId?.trim();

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

		// Bucket 5: IDs / bridges / bare variant fallbacks
		if (id) {
			queries.push(`"${last}" "${id}"`, `"${id}"`, `"${shortName}" "${id}"`);
		}
		if (input.secondaryTarget) {
			queries.push(`"${shortName}" "${input.secondaryTarget}"`, `"${last}" "${input.secondaryTarget}"`);
		}
		queries.push(`"${full}"`, `"${initialName}"`, `intitle:"${shortName}"`, `intitle:"Bob ${last}"`);
	} else {
		const entity = input.name.trim();
		const coreName = entity.replace(CORP_REGEX, '').replace(/[.,]/g, '').trim() || entity;
		const regGeo = input.addressState || input.geo || '';

		queries.push(
			`"${entity}" ("subsidiary of" OR "wholly owned" OR "parent company")`,
			`"${entity}" ("subsidiaries" OR "affiliates" OR "holding company")`,
			`"${entity}" "Exhibit 21"`,
			`"${entity}" ("doing business as" OR "formerly known as" OR "f/k/a")`,
			`"${entity}" ("beneficial owner" OR "majority shareholder" OR "ownership")`,
			`"${coreName}" ("corporate structure" OR "organizational chart")`,
			`"${entity}" ("acquired by" OR "merger" OR "spin-off")`,
			`"${entity}" ("Schedule 13D" OR "Schedule 13G")`,
			`"${entity}" "Form 10-K" "subsidiaries"`,
			`"${entity}" ("special purpose vehicle" OR "SPV")`,
		);

		queries.push(
			`"${entity}" ("board of directors" OR "managing director")`,
			`"${entity}" ("registered agent" OR "signatory" OR "trustee")`,
			`"${entity}" ("chief executive" OR "founder" OR "general partner")`,
			`"${coreName}" ("interlocking" OR "board member")`,
			`"${entity}" ("Form D" OR "Form ADV")`,
			`"${entity}" "beneficial ownership"`,
			`"${entity}" "executive officer"`,
			`"${entity}" "authorized representative"`,
		);

		queries.push(
			`"${entity}" ("joint venture" OR "strategic partnership")`,
			`"${entity}" ("credit facility" OR "lender" OR "guarantor")`,
			`"${entity}" ("underwriter" OR "custodian" OR "prime broker")`,
			`"${entity}" ("counterparty" OR "clearing" OR "syndicate")`,
			`"${entity}" ("13F" OR "institutional holdings")`,
			`"${entity}" ("consent order" OR "enforcement" OR "complaint")`,
			`"${entity}" ("v." OR "plaintiff" OR "defendant")`,
			`"${entity}" ("master agreement" OR "indenture")`,
		);

		queries.push(
			`"${entity}" ("subsidiaries" OR "Exhibit 21") filetype:pdf`,
			`"${entity}" ("credit agreement" OR "facility") filetype:pdf`,
			`"${entity}" ("beneficial owner" OR "shareholder") filetype:pdf`,
			`"${entity}" ("consent order" OR "filing") filetype:pdf`,
		);
		if (id) {
			queries.push(`"${entity}" "${id}"`, `"${coreName}" "${id}"`, `"${id}"`);
		}
		if (input.secondaryTarget) {
			queries.push(
				`"${entity}" "${input.secondaryTarget}"`,
				`"${coreName}" "${input.secondaryTarget}"`,
			);
		}
		if (regGeo) {
			queries.push(`"${entity}" "${regGeo}" ("registry" OR "incorporation")`);
		}
		queries.push(`"${entity}"`, `intitle:"${coreName}"`);
	}

	// Person SearX: strip Spokeo / Whitepages / people-finder noise (loose & fraud-prone).
	const siteExcludes =
		mode === 'person'
			? PERSON_SEARCH_SITE_EXCLUDES.map((d) => `-site:${d}`).join(' ')
			: '';
	const uniqueQueries = Array.from(
		new Set(
			queries
				.map((q) => q.replace(/\s+/g, ' ').trim())
				.filter(Boolean)
				.map((q) => (siteExcludes && !q.includes('-site:') ? `${q} ${siteExcludes}` : q)),
		),
	).slice(0, 36);
	return { mode, queries: uniqueQueries };
}
