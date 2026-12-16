import type { DatabaseSync } from 'node:sqlite';
import { detectProfileCountryCodes } from '@/lib/research/profiles/countries';
import { getProfilesDb } from '@/lib/research/profiles/db';
import {
	classifyLinkProximityCue,
	cleanAddressForProximity,
	extractAddressProximityKeys,
	extractSuiteFloorToken,
} from '@/lib/research/profiles/edgeWeights';
import {
	isTooGenericLocation,
	normalizeLocationRecord,
	normalizeText,
} from '@/lib/research/profiles/normalize';
import type { ProfileType } from '@/lib/research/profiles/types';

export type NearbyMode = 'same_building' | 'nearby';

export type NearbyProximityKind =
	| 'same_building'
	| 'linked_nearby'
	| 'same_street'
	| 'same_zip'
	| 'nearby_coords'
	| 'same_city';

export type NearbyProfileItem = {
	profileId: string;
	slug: string;
	name: string;
	profileType: ProfileType;
	/** ISO start / birth / founded — used for active vs ended chip styling. */
	startDate?: string | null;
	/** ISO end / death / dissolved — deceased people & defunct firms get gray chips. */
	endDate?: string | null;
	status?: string | null;
	countryCodes: string[];
	address: string;
	matchedSourceAddress: string;
	proximity: NearbyProximityKind;
	proximityLabel: string;
	suiteToken: string | null;
	distanceMiles: number | null;
	alreadyConnected: boolean;
	linkId?: string | null;
	linkRoleLabel?: string | null;
};

export type ProfileNearbyResult = {
	mode: NearbyMode;
	sourceLocations: string[];
	counts: {
		sameBuilding: number;
		nearby: number;
	};
	sameBuildingItems: NearbyProfileItem[];
	nearbyItems: NearbyProfileItem[];
	items: NearbyProfileItem[];
};

const PO_BOX_RE = /\bp\.?\s*o\.?\s*box\b|\bpost\s+office\s+box\b/i;
const ZIP5_RE = /\b(\d{5})(?:-\d{4})?\b/;

/** Org / registration edges already on Employment / Ownership — omit from Same Building & Nearby. */
const DIRECT_ORG_RELATIONS = new Set(['registered_at', 'employed_by', 'owned_by']);

/**
 * business_tie control / officer / BD principal roles already on the firm card
 * (Shared Regulatory overlay, Schedule A, executives). Weak ties stay eligible.
 */
function isControlOrOfficerBusinessTie(roleLabel: string | null | undefined): boolean {
	const r = String(roleLabel || '').toUpperCase();
	if (!r.trim()) return false;
	return (
		/\bFINOP\b|\bFIN-OP\b|\bFIN\s*OP\b|\bFINOPS\b|FINANCIAL AND OPERATIONS|REGISTERED FINANCIAL PRINCIPAL|INTRODUCING BD\/FINAN/.test(
			r,
		) ||
		/\bPFO\b|\bPOO\b|\bCCO\b|\bCFO\b|\bCEO\b|\bCOO\b|CHIEF COMPLIANCE|CHIEF FINANCIAL|CHIEF OPERATING|\bPRESIDENT\b/.test(
			r,
		) ||
		/\bGENERAL PARTNER\b|(?:^|[^A-Z])(?:GP|RR)(?:[^A-Z]|$)|REGISTERED REP/.test(r) ||
		/\bPRINCIPAL SHAREHOLDER\b|\bSHAREHOLDER\b|\bCONTROL PERSON\b|\bDIRECT OWNER\b|\bINDIRECT OWNER\b|\bSCHEDULE\s*[AB]\b|\bMANAGING MEMBER\b|\bDIRECTOR\b|\bOFFICER\b|\bPARTNER\b/.test(
			r,
		)
	);
}

function isDirectFirmTie(relationType: string, roleLabel: string | null | undefined): boolean {
	const rel = String(relationType || '');
	if (DIRECT_ORG_RELATIONS.has(rel)) return true;
	if (rel === 'business_tie' && isControlOrOfficerBusinessTie(roleLabel)) return true;
	return false;
}

const DIR_MAP: Record<string, string> = {
	north: 'n',
	south: 's',
	east: 'e',
	west: 'w',
	northeast: 'ne',
	northwest: 'nw',
	southeast: 'se',
	southwest: 'sw',
	'n w': 'nw',
	'n e': 'ne',
	's w': 'sw',
	's e': 'se',
};

const EXTRA_STREET_SUFFIX_MAP: Record<string, string> = {
	ext: 'extension',
	ex: 'extension',
	expy: 'expressway',
	exp: 'expressway',
	expwy: 'expressway',
	fwy: 'freeway',
	tpke: 'turnpike',
	pike: 'pike',
	st: 'street',
	ave: 'avenue',
	blvd: 'boulevard',
	rd: 'road',
	dr: 'drive',
	ln: 'lane',
	pl: 'place',
	plz: 'plaza',
	ct: 'court',
	cir: 'circle',
	pkwy: 'parkway',
	ter: 'terrace',
	sq: 'square',
	hwy: 'highway',
};

const GENERIC_STREET_CORE_WORDS = new Set([
	'n',
	's',
	'e',
	'w',
	'ne',
	'nw',
	'se',
	'sw',
	'street',
	'avenue',
	'boulevard',
	'road',
	'drive',
	'lane',
	'place',
	'plaza',
	'court',
	'circle',
	'parkway',
	'terrace',
	'square',
	'highway',
	'way',
	'expressway',
	'extension',
	'freeway',
	'suite',
	'floor',
	'unit',
	'box',
	'po',
]);

type ParsedLocFingerprint = {
	raw: string;
	city: string | null;
	state: string | null;
	country: string | null;
	geoKey: string;
	lat: number | null;
	lon: number | null;
	zip: string | null;
	isPoBox: boolean;
	houseNumber: string | null;
	streetCanon: string | null;
	streetCoreTokens: string[];
	buildingName: string | null;
	suiteToken: string | null;
	buildingFingerprint: string | null;
};

function canonicalizeStreet(rawStreet: string | null): {
	streetCanon: string | null;
	coreTokens: string[];
} {
	if (!rawStreet) return { streetCanon: null, coreTokens: [] };
	let s = rawStreet
		.toLowerCase()
		.replace(/\bn\.\s*w\.?\b/g, 'nw')
		.replace(/\bn\.\s*e\.?\b/g, 'ne')
		.replace(/\bs\.\s*w\.?\b/g, 'sw')
		.replace(/\bs\.\s*e\.?\b/g, 'se')
		.replace(/[^a-z0-9\s]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return { streetCanon: null, coreTokens: [] };
	const tokens = s.split(' ').map((tok) => {
		if (DIR_MAP[tok]) return DIR_MAP[tok]!;
		if (EXTRA_STREET_SUFFIX_MAP[tok]) return EXTRA_STREET_SUFFIX_MAP[tok]!;
		return tok;
	});
	// Deduplicate adjacent repeated suffix (e.g. "extension extension")
	const deduped: string[] = [];
	for (const t of tokens) {
		if (deduped[deduped.length - 1] !== t) deduped.push(t);
	}
	const streetCanon = deduped.join(' ').trim();
	const coreTokens = deduped.filter(
		(t) => t.length >= 4 && !/^\d+$/.test(t) && !GENERIC_STREET_CORE_WORDS.has(t),
	);
	return { streetCanon: streetCanon || null, coreTokens };
}

function parseLocationFingerprint(row: {
	raw: string;
	city: string | null;
	state: string | null;
	country: string | null;
	geo_key: string;
	lat: number | null;
	lon: number | null;
}): ParsedLocFingerprint {
	const raw = String(row.raw || '').trim();
	const isPoBox = PO_BOX_RE.test(raw);
	const norm = normalizeLocationRecord({
		raw,
		city: row.city,
		state: row.state,
		country: row.country,
	});
	const city = norm.city ? norm.city.trim() : row.city ? String(row.city).trim() : null;
	const state = norm.state ? norm.state.trim().toUpperCase() : row.state ? String(row.state).trim().toUpperCase() : null;
	const country = norm.country ? norm.country.trim() : row.country ? String(row.country).trim() : null;
	const zipM = raw.match(ZIP5_RE);
	const zip = zipM ? zipM[1]! : null;
	const keys = extractAddressProximityKeys(raw, row.geo_key);
	const suiteToken = extractSuiteFloorToken(raw);

	// Also handle street formats edgeWeights didn't strip city from (e.g. "6621 N. Meridian Avenue, Oklahoma City, OK 73116")
	const firstSegment = raw.split(',')[0]?.trim() || raw;
	const segKeys = firstSegment !== raw ? extractAddressProximityKeys(firstSegment, row.geo_key) : keys;
	const houseNumber = isPoBox ? null : segKeys.houseNumber || keys.houseNumber;
	const rawStreet = isPoBox ? null : segKeys.street || keys.street;
	const { streetCanon, coreTokens } = canonicalizeStreet(rawStreet);
	const buildingName = isPoBox ? null : keys.buildingName || segKeys.buildingName;

	const localeKey =
		city && state
			? `${normalizeText(city)}|${state.toLowerCase()}`
			: zip
				? `zip:${zip}`
				: row.geo_key || '';

	let buildingFingerprint: string | null = null;
	if (!isPoBox) {
		if (houseNumber && streetCanon && localeKey) {
			buildingFingerprint = `addr:${houseNumber.toLowerCase()}|${streetCanon}|${localeKey}`;
		} else if (buildingName && localeKey) {
			buildingFingerprint = `bldg:${normalizeText(buildingName)}|${localeKey}`;
		}
	}

	return {
		raw,
		city,
		state,
		country,
		geoKey: String(row.geo_key || ''),
		lat: typeof row.lat === 'number' && Number.isFinite(row.lat) ? row.lat : null,
		lon: typeof row.lon === 'number' && Number.isFinite(row.lon) ? row.lon : null,
		zip,
		isPoBox,
		houseNumber: houseNumber ? houseNumber.toLowerCase() : null,
		streetCanon,
		streetCoreTokens: coreTokens,
		buildingName,
		suiteToken,
		buildingFingerprint,
	};
}

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const R = 3958.8;
	const dLat = ((lat2 - lat1) * Math.PI) / 180;
	const dLon = ((lon2 - lon1) * Math.PI) / 180;
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos((lat1 * Math.PI) / 180) *
			Math.cos((lat2 * Math.PI) / 180) *
			Math.sin(dLon / 2) ** 2;
	return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function sameLocale(a: ParsedLocFingerprint, b: ParsedLocFingerprint): boolean {
	if (a.city && b.city && a.state && b.state) {
		return (
			a.city.toLowerCase() === b.city.toLowerCase() &&
			a.state.toUpperCase() === b.state.toUpperCase()
		);
	}
	if (a.zip && b.zip && a.zip === b.zip) return true;
	if (a.geoKey && b.geoKey && a.geoKey === b.geoKey && !/^country:/i.test(a.geoKey)) return true;
	return false;
}

function formatStreetLabel(streetCanon: string): string {
	return streetCanon
		.split(' ')
		.map((w) =>
			/^(?:n|s|e|w|ne|nw|se|sw)$/.test(w)
				? w.toUpperCase()
				: w.charAt(0).toUpperCase() + w.slice(1),
		)
		.join(' ');
}

function formatSuiteLabel(suiteToken: string | null): string | null {
	if (!suiteToken) return null;
	const [kind, val] = suiteToken.split(':');
	if (!kind || !val) return null;
	return `${kind.charAt(0).toUpperCase() + kind.slice(1)} ${val.toUpperCase()}`;
}

/** Drop filler articles so "camino de la reina" ≈ "camino del la reina". */
function streetCanonKey(canon: string | null): string {
	if (!canon) return '';
	return canon
		.split(/\s+/)
		.filter((t) => t && !['de', 'del', 'la', 'las', 'el', 'los', 'the', 'of', 'and', 'a', 'an'].includes(t))
		.join(' ');
}

function coreTokenOverlap(a: string[], b: string[]): string[] {
	const setB = new Set(b);
	return a.filter((t) => setB.has(t));
}

/**
 * True same-street identity. A single shared weak token ("camino") must not glue
 * unrelated streets (El Camino Real / Camino del Rio ≠ Camino de la Reina).
 */
function streetsLooselyMatch(src: ParsedLocFingerprint, peer: ParsedLocFingerprint): boolean {
	if (src.isPoBox || peer.isPoBox) return false;
	if (src.streetCanon && peer.streetCanon && src.streetCanon === peer.streetCanon) return true;
	const srcKey = streetCanonKey(src.streetCanon);
	const peerKey = streetCanonKey(peer.streetCanon);
	if (srcKey && peerKey && srcKey === peerKey) return true;
	const overlap = coreTokenOverlap(src.streetCoreTokens, peer.streetCoreTokens);
	if (overlap.length >= 2) return true;
	if (
		overlap.length === 1 &&
		src.streetCoreTokens.length === 1 &&
		peer.streetCoreTokens.length === 1 &&
		src.streetCoreTokens[0] === peer.streetCoreTokens[0]
	) {
		return true;
	}
	return false;
}

/** House number must sit on the street token — Suite/Unit digits never count. */
function peerMentionsHouseOnSourceStreet(src: ParsedLocFingerprint, peerRaw: string): boolean {
	if (!src.houseNumber || src.streetCoreTokens.length === 0) return false;
	const cleaned = cleanAddressForProximity(peerRaw);
	if (!cleaned) return false;
	for (const tok of src.streetCoreTokens) {
		const re = new RegExp(`\\b${src.houseNumber}\\s+(?:[nsewb.]{1,4}\\s+)?${tok}\\b`, 'i');
		if (re.test(cleaned)) return true;
	}
	return false;
}

function nearbyProximityKindTier(kind: NearbyProximityKind): number {
	switch (kind) {
		case 'nearby_coords':
			return 0;
		case 'same_street':
			return 1;
		case 'linked_nearby':
			return 2;
		case 'same_zip':
			return 3;
		case 'same_city':
			return 4;
		case 'same_building':
			return 0;
		default:
			return 5;
	}
}

/**
 * Same-building / nearby panels only use real street addresses.
 * City-only rows ("New York, NY") flood candidate queries (22k+ NY rows) and starve
 * ZIP / building matches for the profile's actual branch address.
 */
function isFullStreetAddressLoc(loc: ParsedLocFingerprint): boolean {
	if (loc.isPoBox) return false;
	if (loc.buildingFingerprint) return true;
	if (loc.houseNumber && (loc.streetCanon || loc.streetCoreTokens.length > 0)) return true;
	const raw = String(loc.raw || '').trim();
	if (raw.length < 12) return false;
	const withoutZip = raw.replace(/\b\d{5}(?:-\d{4})?\b/g, ' ');
	if (!/\d/.test(withoutZip)) return false;
	return /\b(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|cir|circle|hwy|highway|pkwy|parkway|pl|place|ter|terrace|trl|trail|broadway|row|m-\d+)\b/i.test(
		raw,
	);
}

export function findNearbyProfilesForProfile(
	profileId: string,
	opts?: {
		mode?: NearbyMode;
		limit?: number;
	},
	dbOverride?: DatabaseSync,
): ProfileNearbyResult {
	const db = dbOverride ?? getProfilesDb();
	const mode: NearbyMode = opts?.mode === 'same_building' ? 'same_building' : 'nearby';
	const limit = Math.max(5, Math.min(200, Number(opts?.limit || 120)));

	const srcRows = db
		.prepare(
			`SELECT raw, city, state, country, geo_key, lat, lon
       FROM profile_locations
       WHERE profile_id = ?`,
		)
		.all(profileId) as Array<{
		raw: string;
		city: string | null;
		state: string | null;
		country: string | null;
		geo_key: string;
		lat: number | null;
		lon: number | null;
		confirmed: boolean;
	}>;

	const srcAll = srcRows
		.map(parseLocationFingerprint)
		.filter((l) => !isTooGenericLocation(l));
	// Prefer full street addresses only. City-only employment theaters must not drive nearby.
	const srcFull = srcAll.filter(isFullStreetAddressLoc);
	const srcParsed = srcFull.length > 0 ? srcFull : [];

	const connectedIds = new Set<string>();
	/** Peers already on FINRA/SEC registration, employment, ownership, or control/officer business_tie. */
	const directTieIds = new Set<string>();
	const linkedPeerInfo = new Map<
		string,
		{
			linkId: string;
			relationType: string;
			roleLabel: string | null;
			evidenceNote: string | null;
			proximityCue: 'same_building' | 'nearby' | null;
			peer: {
				id: string;
				slug: string;
				name: string;
				profileType: ProfileType;
				status: string;
				summary: string | null;
				metadataJson: string | null;
				startDate: string | null;
				endDate: string | null;
			};
		}
	>();
	for (const r of db
		.prepare(
			`SELECT pl.id AS link_id, pl.from_profile_id, pl.to_profile_id, pl.relation_type, pl.role_label, pl.evidence_note,
              p.id AS peer_id, p.slug AS peer_slug, p.name AS peer_name, p.profile_type AS peer_type,
              p.status AS peer_status, p.summary AS peer_summary, p.metadata_json AS peer_meta,
              p.start_date AS peer_start, p.end_date AS peer_end
       FROM profile_links pl
       JOIN profiles p ON p.id = CASE WHEN pl.from_profile_id = ? THEN pl.to_profile_id ELSE pl.from_profile_id END
       WHERE (pl.from_profile_id = ? OR pl.to_profile_id = ?)
         AND p.status NOT IN ('archived', 'merged')
         AND p.profile_type != 'historic_event'`,
		)
		.all(profileId, profileId, profileId) as Array<{
		link_id: string;
		from_profile_id: string;
		to_profile_id: string;
		relation_type: string;
		role_label: string | null;
		evidence_note: string | null;
		peer_id: string;
		peer_slug: string;
		peer_name: string;
		peer_type: ProfileType;
		peer_status: string;
		peer_summary: string | null;
		peer_meta: string | null;
		peer_start: string | null;
		peer_end: string | null;
	}>) {
		const pid = String(r.peer_id);
		connectedIds.add(pid);
		if (isDirectFirmTie(r.relation_type, r.role_label)) directTieIds.add(pid);
		const cue = classifyLinkProximityCue({
			relationType: r.relation_type,
			roleLabel: r.role_label,
			evidenceNote: r.evidence_note,
		});
		const prev = linkedPeerInfo.get(pid);
		if (!prev || (cue === 'same_building' && prev.proximityCue !== 'same_building') || (cue && !prev.proximityCue)) {
			linkedPeerInfo.set(pid, {
				linkId: String(r.link_id),
				relationType: String(r.relation_type || ''),
				roleLabel: r.role_label ? String(r.role_label) : null,
				evidenceNote: r.evidence_note ? String(r.evidence_note) : null,
				proximityCue: cue,
				peer: {
					id: pid,
					slug: String(r.peer_slug),
					name: String(r.peer_name),
					profileType: r.peer_type,
					status: String(r.peer_status),
					summary: r.peer_summary ? String(r.peer_summary) : null,
					metadataJson: r.peer_meta ? String(r.peer_meta) : null,
					startDate: r.peer_start != null ? String(r.peer_start) : null,
					endDate: r.peer_end != null ? String(r.peer_end) : null,
				},
			});
		}
	}

	const hasExplicitProximityLinks = [...linkedPeerInfo.values()].some((v) => v.proximityCue !== null);
	if (srcParsed.length === 0 && !hasExplicitProximityLinks) {
		return {
			mode,
			sourceLocations: [],
			counts: { sameBuilding: 0, nearby: 0 },
			sameBuildingItems: [],
			nearbyItems: [],
			items: [],
		};
	}

	// Build candidate queries from FULL street addresses only.
	// Prioritize ZIP + house-number matches so a city like New York (20k+ rows) cannot
	// exhaust LIMIT before same-building peers in Raleigh / Clarkston appear.
	const tightClauses: string[] = [];
	const tightParams: Array<string | number> = [];
	const cityClauses: string[] = [];
	const cityParams: Array<string | number> = [];

	const seenGeoKeys = new Set<string>();
	const seenCityState = new Set<string>();
	const seenZips = new Set<string>();
	const seenHouse = new Set<string>();

	for (const s of srcParsed) {
		if (s.zip && !seenZips.has(s.zip)) {
			seenZips.add(s.zip);
			tightClauses.push('pl.raw LIKE ?');
			tightParams.push(`%${s.zip}%`);
		}
		if (s.houseNumber && !seenHouse.has(s.houseNumber)) {
			seenHouse.add(s.houseNumber);
			tightClauses.push('pl.raw LIKE ?');
			tightParams.push(`%${s.houseNumber}%`);
		}
		if (s.geoKey && /^us:[a-z]{2}:city:/i.test(s.geoKey) && !seenGeoKeys.has(s.geoKey)) {
			seenGeoKeys.add(s.geoKey);
			// City geo_key peers that still look like street addresses (digit in raw).
			cityClauses.push('(pl.geo_key = ? AND pl.raw GLOB \'*[0-9]*\')');
			cityParams.push(s.geoKey);
		}
		if (s.city && s.state) {
			const csKey = `${s.city.toLowerCase()}|${s.state.toUpperCase()}`;
			if (!seenCityState.has(csKey)) {
				seenCityState.add(csKey);
				cityClauses.push('(lower(pl.city) = ? AND upper(pl.state) = ? AND pl.raw GLOB \'*[0-9]*\')');
				cityParams.push(s.city.toLowerCase(), s.state.toUpperCase());
			}
		}
		if (s.lat != null && s.lon != null) {
			tightClauses.push('(pl.lat BETWEEN ? AND ? AND pl.lon BETWEEN ? AND ?)');
			tightParams.push(s.lat - 0.09, s.lat + 0.09, s.lon - 0.11, s.lon + 0.11);
		}
	}

	type CandidateRow = {
		id: string;
		slug: string;
		name: string;
		profile_type: ProfileType;
		status: string;
		summary: string | null;
		metadata_json: string | null;
		start_date: string | null;
		end_date: string | null;
		raw: string;
		city: string | null;
		state: string | null;
		country: string | null;
		geo_key: string;
		lat: number | null;
		lon: number | null;
		role: string | null;
		confirmed: boolean;
	};

	const candidateSql = `SELECT p.id, p.slug, p.name, p.profile_type, p.status, p.summary, p.metadata_json,
              p.start_date, p.end_date,
              pl.raw, pl.city, pl.state, pl.country, pl.geo_key, pl.lat, pl.lon, pl.role, pl.confirmed
       FROM profile_locations pl
       JOIN profiles p ON p.id = pl.profile_id
       WHERE p.id != ?
         AND p.status NOT IN ('archived', 'merged')
         AND p.profile_type != 'historic_event'
         AND (%CLAUSES%)
       LIMIT ?`;

	const seenCandidateKeys = new Set<string>();
	const candidateRows: CandidateRow[] = [];
	const pushCandidates = (rows: CandidateRow[]) => {
		for (const row of rows) {
			const key = `${row.id}|${row.raw}`;
			if (seenCandidateKeys.has(key)) continue;
			seenCandidateKeys.add(key);
			candidateRows.push(row);
		}
	};

	if (tightClauses.length > 0) {
		pushCandidates(
			db
				.prepare(candidateSql.replace('%CLAUSES%', tightClauses.join(' OR ')))
				.all(profileId, ...tightParams, 1600) as CandidateRow[],
		);
	}
	// Fill remaining capacity from same-city street addresses when ZIP/house set is thin.
	if (cityClauses.length > 0 && candidateRows.length < 900) {
		pushCandidates(
			db
				.prepare(candidateSql.replace('%CLAUSES%', cityClauses.join(' OR ')))
				.all(profileId, ...cityParams, Math.max(200, 1600 - candidateRows.length)) as CandidateRow[],
		);
	}

	// Also pick up any explicit non-dismissed building_colocation alignment peers
	const buildingAlignedPeerIds = new Set<string>();
	for (const r of db
		.prepare(
			`SELECT left_profile_id, right_profile_id
       FROM alignment_candidates
       WHERE (left_profile_id = ? OR right_profile_id = ?)
         AND alignment_kind = 'building_colocation'
         AND status != 'dismissed'`,
		)
		.all(profileId, profileId) as Array<{ left_profile_id: string; right_profile_id: string | null }>) {
		if (r.left_profile_id && r.left_profile_id !== profileId) buildingAlignedPeerIds.add(String(r.left_profile_id));
		if (r.right_profile_id && r.right_profile_id !== profileId) buildingAlignedPeerIds.add(String(r.right_profile_id));
	}

	type ScoredMatch = {
		item: NearbyProfileItem;
		/** Lower = physically closer (miles or block-estimated distance). */
		distanceRank: number;
		subRank: number;
	};

	const bestSameBuilding = new Map<string, ScoredMatch>();
	const bestNearby = new Map<string, ScoredMatch>();

	const recordMatch = (map: Map<string, ScoredMatch>, match: ScoredMatch) => {
		const prev = map.get(match.item.profileId);
		if (
			!prev ||
			match.distanceRank < prev.distanceRank - 0.001 ||
			(Math.abs(match.distanceRank - prev.distanceRank) <= 0.001 && match.subRank > prev.subRank)
		) {
			map.set(match.item.profileId, match);
		}
	};

	const parseNum = (h: string | null): number | null => {
		if (!h) return null;
		const m = h.match(/^(\d+)/);
		return m ? Number(m[1]) : null;
	};

	const evalLocationPair = (
		row: {
			id: string;
			slug: string;
			name: string;
			profile_type: ProfileType;
			status: string;
			summary: string | null;
			metadata_json: string | null;
			start_date: string | null;
			end_date: string | null;
			raw: string;
			city: string | null;
			state: string | null;
			country: string | null;
			geo_key: string;
			lat: number | null;
			lon: number | null;
			confirmed?: boolean;
		},
		peerLoc: ParsedLocFingerprint,
	) => {
		const peerRawLow = peerLoc.raw.toLowerCase();
		const hasStreetAddress =
			/\d/.test(peerLoc.raw.replace(/\b\d{5}(?:-\d{4})?\b/g, '')) && !peerLoc.isPoBox;
		const isPinned = row.status === 'pinned';
		const linkInfo = linkedPeerInfo.get(row.id);

		for (const src of srcParsed) {
			const localeMatches = sameLocale(src, peerLoc);
			const distMiles =
				src.lat != null && src.lon != null && peerLoc.lat != null && peerLoc.lon != null
					? Number(haversineMiles(src.lat, src.lon, peerLoc.lat, peerLoc.lon).toFixed(2))
					: null;

			// 1. SAME BUILDING COMPLEX check
			const exactBldgFp =
				Boolean(src.buildingFingerprint && peerLoc.buildingFingerprint) &&
				src.buildingFingerprint === peerLoc.buildingFingerprint;
			const exactHouseAndCore =
				!src.isPoBox &&
				!peerLoc.isPoBox &&
				localeMatches &&
				Boolean(src.houseNumber && peerLoc.houseNumber && src.houseNumber === peerLoc.houseNumber) &&
				src.streetCoreTokens.length > 0 &&
				src.streetCoreTokens.some((tok) => peerLoc.streetCoreTokens.includes(tok));
			const veryCloseCoords = distMiles != null && distMiles <= 0.12;
			const alignedBuilding = buildingAlignedPeerIds.has(row.id) && localeMatches && hasStreetAddress;

			const makeItem = (
				proximity: NearbyProximityKind,
				proximityLabel: string,
				opts?: { sortMiles?: number | null },
			): NearbyProfileItem => {
				let meta: Record<string, unknown> = {};
				try {
					meta = row.metadata_json ? (JSON.parse(row.metadata_json) as Record<string, unknown>) : {};
				} catch {
					meta = {};
				}
				const countryCodes = detectProfileCountryCodes({
					name: row.name,
					profileType: row.profile_type,
					summary: row.summary || '',
					locations: [
						{
							raw: peerLoc.raw,
							city: peerLoc.city,
							state: peerLoc.state,
							country: peerLoc.country,
							confirmed: Boolean(row.confirmed),
						},
					],
					identifiers: [],
					metadata: meta,
				});
				return {
					profileId: row.id,
					slug: row.slug,
					name: row.name,
					profileType: row.profile_type,
					startDate: row.start_date != null ? String(row.start_date) : null,
					endDate: row.end_date != null ? String(row.end_date) : null,
					status: row.status != null ? String(row.status) : null,
					countryCodes,
					address: peerLoc.raw,
					matchedSourceAddress: src.raw,
					proximity,
					proximityLabel,
					suiteToken: peerLoc.suiteToken,
					distanceMiles:
						distMiles != null ? distMiles
						: opts?.sortMiles != null && Number.isFinite(opts.sortMiles) ? Number(opts.sortMiles)
						: null,
					alreadyConnected: connectedIds.has(row.id),
					linkId: linkInfo?.linkId || null,
					linkRoleLabel: linkInfo?.roleLabel || null,
				};
			};

			if (exactBldgFp || exactHouseAndCore || veryCloseCoords || alignedBuilding) {
				const sameSuite =
					Boolean(src.suiteToken && peerLoc.suiteToken) && src.suiteToken === peerLoc.suiteToken;
				const suitePretty = formatSuiteLabel(peerLoc.suiteToken);
				const label = sameSuite && suitePretty
					? `Same suite · ${suitePretty}`
					: suitePretty
						? `Same building · ${suitePretty}`
						: distMiles != null && veryCloseCoords
							? `Same complex (${distMiles < 0.05 ? '<0.1' : distMiles} mi)`
							: 'Same building';
				const distRank = sameSuite
					? 0.0
					: distMiles != null
						? distMiles
						: exactBldgFp
							? 0.02
							: exactHouseAndCore
								? 0.03
								: 0.05;
				recordMatch(bestSameBuilding, {
					item: makeItem('same_building', label),
					distanceRank: distRank,
					subRank: (isPinned ? 20 : 0) + (connectedIds.has(row.id) ? 10 : 0) + (row.summary?.length || 0) / 1000,
				});
				continue;
			}

			// 2. NEARBY check — ranked strictly by closest distance first
			if (distMiles != null && distMiles <= 5.0) {
				const label = `${distMiles < 0.1 ? '<0.1' : distMiles.toFixed(1)} mi away`;
				recordMatch(bestNearby, {
					item: makeItem('nearby_coords', label),
					distanceRank: distMiles,
					subRank: (isPinned ? 20 : 0) + (hasStreetAddress ? 10 : 0),
				});
				continue;
			}

			// Same street or corridor (same city/state). Require real street identity —
			// a lone shared token like "camino" must not merge El Camino Real / Camino del Rio
			// with Camino de la Reina. Suite digits must not count as the house number.
			const exactStreetMatch =
				!src.isPoBox &&
				!peerLoc.isPoBox &&
				localeMatches &&
				streetsLooselyMatch(src, peerLoc);
			const mentionsSourceHouseOnCorridor =
				!src.isPoBox &&
				localeMatches &&
				exactStreetMatch &&
				peerMentionsHouseOnSourceStreet(src, peerLoc.raw);

			if (exactStreetMatch || mentionsSourceHouseOnCorridor) {
				const streetLabel = src.streetCanon
					? formatStreetLabel(src.streetCanon)
					: src.streetCoreTokens[0] || 'same street';
				const srcNum = parseNum(src.houseNumber);
				// House number sitting directly before a matching street token
				// (e.g. "Lake Park Tower, 6525 N. Meridian")
				let peerNum = parseNum(peerLoc.houseNumber);
				if (peerNum == null && src.streetCoreTokens.length > 0) {
					const cleanedPeer = cleanAddressForProximity(peerLoc.raw);
					for (const tok of src.streetCoreTokens) {
						const hm = cleanedPeer.match(
							new RegExp(`\\b(\\d{2,6})\\s+(?:[nsewb.]{1,4}\\s+)?${tok}\\b`, 'i'),
						);
						if (hm) {
							peerNum = Number(hm[1]);
							break;
						}
					}
				}
				const blockDelta = srcNum != null && peerNum != null ? Math.abs(srcNum - peerNum) : null;
				// ~1000 street numbers ≈ 1 mile; ~100 numbers ≈ 1 block (~0.1 mi)
				const estMiles = mentionsSourceHouseOnCorridor
					? 0.14
					: blockDelta != null
						? Math.max(0.08, Math.min(4.5, Number((blockDelta / 1000).toFixed(2))))
						: src.zip && peerLoc.zip === src.zip
							? 0.55
							: 1.1;
				const label = mentionsSourceHouseOnCorridor
					? `Same corridor · near ${src.houseNumber} ${streetLabel}`
					: blockDelta != null && blockDelta <= 250
						? `Same block · ${streetLabel}`
						: `Same street · ${streetLabel}`;
				recordMatch(bestNearby, {
					item: makeItem('same_street', label, { sortMiles: estMiles }),
					distanceRank: estMiles,
					subRank:
						(isPinned ? 20 : 0) +
						(connectedIds.has(row.id) ? 12 : 0) +
						(hasStreetAddress ? 10 : 0) +
						(blockDelta != null ? Math.max(0, 8 - Math.floor(blockDelta / 50)) : 0),
				});
				continue;
			}

			// Same 5-digit ZIP code in same state — street addresses before ZIP-only stubs
			if (src.zip && peerLoc.zip && src.zip === peerLoc.zip && (!src.state || !peerLoc.state || src.state === peerLoc.state)) {
				const srcNumZip = parseNum(src.houseNumber);
				const peerNumZip = parseNum(peerLoc.houseNumber);
				let estMiles =
					linkInfo?.proximityCue === 'nearby' ? 0.7
					: hasStreetAddress ? 1.05
					: 1.55;
				// Soft house-number proximity within the ZIP so nearer blocks float up
				if (hasStreetAddress && srcNumZip != null && peerNumZip != null) {
					estMiles = Number(
						Math.min(1.45, Math.max(0.85, 0.85 + Math.abs(srcNumZip - peerNumZip) / 4000)).toFixed(2),
					);
				}
				recordMatch(bestNearby, {
					item: makeItem('same_zip', `Same ZIP · ${src.zip}`, { sortMiles: estMiles }),
					distanceRank: estMiles,
					subRank:
						(isPinned ? 20 : 0) +
						(connectedIds.has(row.id) ? 12 : 0) +
						(peerLoc.isPoBox ? -15 : 0) +
						(hasStreetAddress ? 8 : 0),
				});
				continue;
			}

			// Nearby ZIP code in the same city & state (e.g. 73116 <-> 73118, 73112, 73132)
			if (localeMatches && src.zip && peerLoc.zip && hasStreetAddress) {
				const zipDiff = Math.abs(Number(src.zip) - Number(peerLoc.zip));
				if (Number.isFinite(zipDiff) && zipDiff > 0 && zipDiff <= 20) {
					const estMiles = Number((1.75 + zipDiff * 0.08).toFixed(2));
					recordMatch(bestNearby, {
						item: makeItem('same_zip', `Nearby · ZIP ${peerLoc.zip}`, { sortMiles: estMiles }),
						distanceRank: estMiles,
						subRank: (isPinned ? 20 : 0) + (connectedIds.has(row.id) ? 12 : 0) + (row.summary?.length || 0) / 1000,
					});
					continue;
				}
			}

			// Same-city fallback is intentionally omitted when the profile has full street
			// addresses — city-only matches (e.g. every NY firm) drown out ZIP/street peers.
			// Profiles without any full address never enter srcParsed in that mode.
		}
	};

	for (const row of candidateRows) {
		const peerLoc = parseLocationFingerprint(row);
		if (isTooGenericLocation(peerLoc)) continue;
		evalLocationPair(row, peerLoc);
	}

	// Include explicit proximity links from profile_links (e.g. corridor / near / same-building links),
	// evaluating their actual addresses first so closer corridor addresses (like 6525 N. Meridian or same-ZIP 73116)
	// sort ahead of farther corridor addresses (like 73118 / 73112 / 73132).
	const srcZipsNum = srcParsed
		.map((s) => (s.zip ? Number(s.zip) : null))
		.filter((n): n is number => n != null && Number.isFinite(n));

	for (const [peerId, info] of linkedPeerInfo.entries()) {
		// Already on Employment / Ownership / Shared Regulatory — do not re-list as proximity discovery.
		if (directTieIds.has(peerId)) continue;
		if (!info.proximityCue) continue;
		const peerLocRows = db
			.prepare(
				`SELECT raw, city, state, country, geo_key, lat, lon, confirmed FROM profile_locations
         WHERE profile_id = ?
         ORDER BY confirmed DESC, CASE role WHEN 'hq' THEN 0 WHEN 'residence' THEN 1 ELSE 2 END, length(raw) DESC
         LIMIT 4`,
			)
			.all(peerId) as Array<{
			raw: string;
			city: string | null;
			state: string | null;
			country: string | null;
			geo_key: string;
			lat: number | null;
			lon: number | null;
			confirmed: boolean;
		}>;

		// Run full address proximity check on all locations of this linked peer (catches candidate-status peers like Lake Park Tower at 6525 N. Meridian!)
		for (const plRow of peerLocRows) {
			const parsed = parseLocationFingerprint(plRow);
			if (isTooGenericLocation(parsed)) continue;
			evalLocationPair(
				{
					id: peerId,
					slug: info.peer.slug,
					name: info.peer.name,
					profile_type: info.peer.profileType,
					status: info.peer.status,
					summary: info.peer.summary,
					metadata_json: info.peer.metadataJson,
					start_date: info.peer.startDate,
					end_date: info.peer.endDate,
					...plRow,
				},
				parsed,
			);
		}

		const topLoc = peerLocRows[0] || null;
		let meta: Record<string, unknown> = {};
		try {
			meta = info.peer.metadataJson ? (JSON.parse(info.peer.metadataJson) as Record<string, unknown>) : {};
		} catch {
			meta = {};
		}
		const countryCodes = detectProfileCountryCodes({
			name: info.peer.name,
			profileType: info.peer.profileType,
			summary: info.peer.summary || '',
			locations: topLoc ? [topLoc] : [],
			identifiers: [],
			metadata: meta,
		});

		// Estimate corridor distance via ZIP proximity when not already scored closer by exact street/coords
		const peerZipM = String(topLoc?.raw || '').match(ZIP5_RE);
		const peerZipNum = peerZipM ? Number(peerZipM[1]) : null;
		let zipEstMiles = 2.4;
		if (peerZipNum != null && srcZipsNum.length > 0) {
			const minDiff = Math.min(...srcZipsNum.map((z) => Math.abs(z - peerZipNum)));
			zipEstMiles = minDiff === 0 ? 0.7 : Math.min(3.8, Number((1.7 + minDiff * 0.06).toFixed(2)));
		}

		const item: NearbyProfileItem = {
			profileId: peerId,
			slug: info.peer.slug,
			name: info.peer.name,
			profileType: info.peer.profileType,
			startDate: info.peer.startDate,
			endDate: info.peer.endDate,
			status: info.peer.status,
			countryCodes,
			address: topLoc?.raw || '',
			matchedSourceAddress: srcParsed[0]?.raw || '',
			proximity: info.proximityCue === 'same_building' ? 'same_building' : 'linked_nearby',
			proximityLabel: info.proximityCue === 'same_building' ? 'Same building' : 'Nearby',
			suiteToken: topLoc?.raw ? extractSuiteFloorToken(topLoc.raw) : null,
			distanceMiles: zipEstMiles,
			alreadyConnected: true,
			linkId: info.linkId,
			linkRoleLabel: info.roleLabel,
		};
		if (info.proximityCue === 'same_building') {
			item.distanceMiles = 0.04;
			recordMatch(bestSameBuilding, {
				item,
				distanceRank: 0.04,
				subRank: (info.peer.status === 'pinned' ? 20 : 0) + 15,
			});
		} else if (!bestSameBuilding.has(peerId)) {
			recordMatch(bestNearby, {
				item,
				distanceRank: zipEstMiles,
				subRank: (info.peer.status === 'pinned' ? 20 : 0) + (topLoc?.raw ? 12 : 0),
			});
		}
	}

	// Remove exact same-building profiles from the Nearby list so the two sections stay distinct
	for (const pid of bestSameBuilding.keys()) {
		bestNearby.delete(pid);
	}

	// Drop peers already listed via FINRA/SEC registration, employment, ownership, or
	// control/officer business_tie — Same Building / Nearby is for undiscovered neighbors only.
	for (const pid of directTieIds) {
		bestSameBuilding.delete(pid);
		bestNearby.delete(pid);
	}

	const sortClosestFirst = (a: ScoredMatch, b: ScoredMatch) =>
		a.distanceRank - b.distanceRank ||
		nearbyProximityKindTier(a.item.proximity) - nearbyProximityKindTier(b.item.proximity) ||
		b.subRank - a.subRank ||
		a.item.name.localeCompare(b.item.name);

	const sameBuildingSorted = [...bestSameBuilding.values()].sort(sortClosestFirst);

	// Nearby list is street / ZIP / coords / linked proximity only (no same-city filler).
	const nearbySorted = [...bestNearby.values()].sort(sortClosestFirst);

	const sameBuildingItems = sameBuildingSorted.slice(0, limit).map((m) => m.item);
	const nearbyItems = nearbySorted.slice(0, limit).map((m) => m.item);
	const activeItems = mode === 'same_building' ? sameBuildingItems : nearbyItems;
	return {
		mode,
		sourceLocations: srcParsed.map((s) => s.raw),
		counts: {
			sameBuilding: sameBuildingSorted.length,
			nearby: nearbySorted.length,
		},
		sameBuildingItems,
		nearbyItems,
		items: activeItems,
	};
}
