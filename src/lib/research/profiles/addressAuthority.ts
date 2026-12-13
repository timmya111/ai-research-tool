/**
 * Address role taxonomy, registered-agent / mail classification, street norm keys,
 * and profile_type-aware primary address selection for profile_locations.
 */
import { normalizeLocationRecord, normalizeText } from '@/lib/research/profiles/normalize';
import type { LocationRole, ProfileType } from '@/lib/research/profiles/types';

/** Roles that must never win firm/org primary display or geo merge weight. */
export const NON_PRIMARY_ADDRESS_ROLES = new Set([
	'registered_agent',
	'mailing',
	'former_hq',
	'former',
	'birthplace',
]);

const ROLE_ALIASES: Record<string, LocationRole> = {
	headquarters: 'hq',
	hq: 'hq',
	primary: 'primary',
	office: 'associated',
	operations: 'associated',
	work: 'associated',
	workplace: 'associated',
	former: 'former_hq',
	former_hq: 'former_hq',
	registered_agent: 'registered_agent',
	mailing: 'mailing',
	mail: 'mailing',
	residence: 'residence',
	branch: 'branch',
	site: 'site',
	property_record: 'property_record',
	plant: 'plant',
	corridor: 'corridor',
	event_site: 'event_site',
	jurisdiction: 'jurisdiction',
	associated: 'associated',
	birthplace: 'birthplace',
	incorporation: 'registered_agent',
};

/** Famous DE / CT / CSC registered-agent streets and mail-drop cues. */
const REGISTERED_AGENT_STREET_RE =
	/\b(?:1209\s+orange\s+st(?:reet)?|251\s+little\s+falls\s+dr(?:ive)?|corporation\s+trust\s+center|ct\s+corporation(?:\s+system)?|corporation\s+service\s+company|\bcsc\b|national\s+registered\agents|registered\s+agents?\s+of|the\s+corporation\trust\s+company)\b/i;

const PO_BOX_RE = /\b(?:p\.?\s*o\.?\s*box|post\s*office\s*box|pmb)\b/i;

export function normalizeLocationRole(role?: string | null): LocationRole {
	const key = String(role || '')
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, '_');
	if (!key) return 'associated';
	return ROLE_ALIASES[key] || (key as LocationRole) || 'associated';
}

export function isPoBoxOrMailDrop(raw?: string | null): boolean {
	return PO_BOX_RE.test(String(raw || ''));
}

export function isRegisteredAgentAddress(raw?: string | null): boolean {
	const text = String(raw || '');
	if (!text.trim()) return false;
	if (REGISTERED_AGENT_STREET_RE.test(text)) return true;
	// Bare Wilmington DE street numbers often used by agents when city/state present
	if (/\bwilmington\b/i.test(text) && /\bde(?:laware)?\b/i.test(text) && /\b(?:1209|251)\b/.test(text)) {
		return true;
	}
	return false;
}

/**
 * Pre-insert classifier: force mail / registered-agent roles so they cannot
 * become PRINCIPAL_HQ via employment ingest or display picker.
 */
export function classifyAddressRole(
	raw: string,
	requestedRole?: string | null,
): { role: LocationRole; forced: boolean } {
	const requested = normalizeLocationRole(requestedRole);
	if (isRegisteredAgentAddress(raw)) {
		return { role: 'registered_agent', forced: true };
	}
	if (isPoBoxOrMailDrop(raw)) {
		// Keep residence PO boxes as residence (person mail); firm/branch → mailing
		if (requested === 'residence') return { role: 'residence', forced: false };
		return { role: 'mailing', forced: true };
	}
	return { role: requested, forced: false };
}

/**
 * Building-level norm key for street coexistence within the same city geo_key.
 * Strips unit/suite for building-level identity; empty when city-only.
 */
export function buildAddressNormKey(input: {
	raw?: string | null;
	city?: string | null;
	state?: string | null;
	country?: string | null;
}): string | null {
	const norm = normalizeLocationRecord(input);
	const raw = String(norm.raw || '').trim();
	if (!raw || !/\d/.test(raw)) return null;

	let street = raw.split(',')[0] || raw;
	street = street
		.replace(/\b(?:suite|ste\.?|unit|apt\.?|apartment|floor|fl\.?|room|rm\.?|bldg\.?|building)\s*[#.]?\s*[a-z0-9-]+\b/gi, '')
		.replace(/\s+/g, ' ')
		.trim();

	const abbr: Record<string, string> = {
		street: 'st',
		st: 'st',
		avenue: 'ave',
		ave: 'ave',
		boulevard: 'blvd',
		blvd: 'blvd',
		drive: 'dr',
		dr: 'dr',
		road: 'rd',
		rd: 'rd',
		lane: 'ln',
		ln: 'ln',
		court: 'ct',
		ct: 'ct',
		place: 'pl',
		pl: 'pl',
		highway: 'hwy',
		hwy: 'hwy',
		parkway: 'pkwy',
		pkwy: 'pkwy',
	};
	street = street
		.toLowerCase()
		.replace(/[.,#]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.split(' ')
		.map((tok) => abbr[tok] || tok)
		.join(' ');

	const key = normalizeText(
		[street, norm.city || '', norm.state || '', norm.country || ''].filter(Boolean).join(' '),
	);
	return key.length >= 4 ? key.slice(0, 96) : null;
}

/**
 * Storage geo_key: keep regional key for city-only rows; append #nk:<norm> when a
 * street key exists so UNIQUE(profile_id, geo_key, role) allows multiple streets
 * in the same city without a table rebuild.
 */
export function storageGeoKeyForAddress(regionalGeoKey: string, normKey: string | null): string {
	if (!normKey) return regionalGeoKey;
	return `${regionalGeoKey}#nk:${normKey.slice(0, 48)}`;
}

const SOURCE_SCHEME_RANK: Record<string, number> = {
	sec_adv: 100,
	finra_bc: 95,
	edgar: 90,
	gleif: 80,
	uk_ch: 75,
	deed: 70,
	nbi: 65,
	nid: 65,
	rep_employment: 20,
	wikidata: 15,
	wikipedia: 10,
};

function sourceRank(scheme?: string | null, corpus?: string | null): number {
	const s = String(scheme || '').trim().toLowerCase();
	if (s && SOURCE_SCHEME_RANK[s] != null) return SOURCE_SCHEME_RANK[s]!;
	const c = String(corpus || '').toLowerCase();
	if (/adv|iapd|adviserinfo/.test(c)) return 90;
	if (/brokercheck|finra|form.?bd/.test(c)) return 88;
	if (/edgar|sec\.gov|10-k|def14a/.test(c)) return 85;
	if (/gleif|lei/.test(c)) return 75;
	if (/companies.?house|uk.?ch/.test(c)) return 70;
	if (/deed|assessor|parcel/.test(c)) return 65;
	if (/wiki/.test(c)) return 12;
	if (/employment|rep_/.test(c)) return 18;
	return 30;
}

function rolePriorityForType(profileType: ProfileType | string | null | undefined, role: string): number {
	const r = normalizeLocationRole(role);
	const t = String(profileType || '').toLowerCase();

	if (NON_PRIMARY_ADDRESS_ROLES.has(r) && r !== 'residence') return -1000;

	if (t === 'person') {
		const map: Record<string, number> = {
			residence: 100,
			branch: 80,
			associated: 40,
			hq: 30,
			office: 40,
			primary: 50,
		};
		// unconfirmed residence handled via confirmed boost below
		return map[r] ?? 10;
	}

	if (t === 'structure' || t === 'region' || t === 'historic_event') {
		const map: Record<string, number> = {
			site: 100,
			property_record: 95,
			plant: 90,
			corridor: 85,
			event_site: 80,
			hq: 50,
			branch: 40,
			associated: 20,
		};
		return map[r] ?? 10;
	}

	// firm + org types
	const map: Record<string, number> = {
		hq: 100,
		primary: 90,
		headquarters: 100,
		branch: 70,
		site: 55,
		office: 50,
		associated: 40,
		residence: -500,
		registered_agent: -1000,
		mailing: -1000,
		former_hq: -200,
	};
	return map[r] ?? 15;
}

export type PrimaryAddressCandidate = {
	raw?: string | null;
	city?: string | null;
	county?: string | null;
	state?: string | null;
	country?: string | null;
	role?: string | null;
	confirmed?: boolean | number | null;
	sourceScheme?: string | null;
	sourceCorpus?: string | null;
	normKey?: string | null;
};

export function scorePrimaryAddress(
	loc: PrimaryAddressCandidate,
	profileType?: ProfileType | string | null,
): number {
	const role = normalizeLocationRole(loc.role);
	if (NON_PRIMARY_ADDRESS_ROLES.has(role) && !(profileType === 'person' && role === 'residence')) {
		return -10_000;
	}
	const confirmed = Boolean(loc.confirmed);
	// Person: unconfirmed residence must not win header
	if (profileType === 'person' && role === 'residence' && !confirmed) {
		return -5_000;
	}
	const raw = String(loc.raw || '');
	const streety = /\d/.test(raw) ? 500 : 0;
	const roleScore = rolePriorityForType(profileType, role) * 100;
	const confBoost = confirmed ? 80 : 0;
	const src = sourceRank(loc.sourceScheme, loc.sourceCorpus);
	const lenBoost = Math.min(raw.length, 120);
	return roleScore + confBoost + streety + src + lenBoost;
}

export function pickPrimaryAddress<T extends PrimaryAddressCandidate>(
	locs: T[],
	profileType?: ProfileType | string | null,
): T | null {
	if (!locs.length) return null;
	let best: T | null = null;
	let bestScore = -Infinity;
	for (const loc of locs) {
		const score = scorePrimaryAddress(loc, profileType);
		if (score > bestScore) {
			bestScore = score;
			best = loc;
		}
	}
	return bestScore > -1000 ? best : null;
}

/** SQL ORDER BY fragment for primary_location subquery; bind profile alias `p`. */
export function primaryLocationOrderSql(profileAlias = 'p', locAlias = 'ploc'): string {
	// profile_type-aware role ranks; registered_agent/mailing/former sink
	return `
CASE
  WHEN lower(COALESCE(${locAlias}.role,'')) IN ('registered_agent','mailing','former_hq','former') THEN 900
  WHEN ${profileAlias}.profile_type = 'person' THEN CASE lower(COALESCE(${locAlias}.role,''))
    WHEN 'residence' THEN CASE WHEN COALESCE(${locAlias}.confirmed,0)=1 THEN 0 ELSE 80 END
    WHEN 'branch' THEN 10
    WHEN 'associated' THEN 20
    WHEN 'hq' THEN 30
    WHEN 'primary' THEN 25
    ELSE 40 END
  WHEN ${profileAlias}.profile_type IN ('structure','region','historic_event') THEN CASE lower(COALESCE(${locAlias}.role,''))
    WHEN 'site' THEN 0
    WHEN 'property_record' THEN 1
    WHEN 'plant' THEN 2
    WHEN 'corridor' THEN 3
    WHEN 'event_site' THEN 4
    WHEN 'hq' THEN 10
    WHEN 'branch' THEN 15
    ELSE 30 END
  ELSE CASE lower(COALESCE(${locAlias}.role,''))
    WHEN 'hq' THEN CASE WHEN COALESCE(${locAlias}.confirmed,0)=1 THEN 0 ELSE 2 END
    WHEN 'headquarters' THEN 1
    WHEN 'primary' THEN 3
    WHEN 'branch' THEN 10
    WHEN 'site' THEN 15
    WHEN 'associated' THEN 20
    WHEN 'residence' THEN 50
    ELSE 25 END
END,
CASE WHEN COALESCE(${locAlias}.confirmed,0)=1 THEN 0 ELSE 1 END,
CASE WHEN ${locAlias}.raw GLOB '*[0-9]*' THEN 0 ELSE 1 END,
length(${locAlias}.raw) DESC,
${locAlias}.raw ASC`.replace(/\s+/g, ' ').trim();
}
