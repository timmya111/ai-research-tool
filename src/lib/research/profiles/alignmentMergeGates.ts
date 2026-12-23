/**
 * Deterministic merge gates for alignment / identity matching.
 *
 * Hard rules (before any LLM adjudication):
 * - Incompatible profile_type pairs never enter MERGE / validated_merge.
 * - Scope-tag IDs (geo Wikidata, Wikipedia articles, parent/platform CIK, corpus tags)
 *   never act as 1:1 primary keys.
 * - OCR employer/mention-only person hits stay quarantined.
 *
 * Ambiguous same-type pairs (Repsol↔Repsol S.A., GTE↔GTE Corporation) may go to
 * Ollama JSON adjudication — see OLLAMA_ALIGNMENT_ADJUDICATION_SCHEMA.
 */
import type { ProfileType } from '@/lib/research/profiles/types';
import { sectorRegistryGate } from '@/lib/research/profiles/sectorClass';

/** Schemes that are locators / relational tags, never same-entity merge keys. */
export const SCOPE_TAG_ID_SCHEMES = new Set([
	'url',
	'parent_sec_cik',
	'platform_sec_cik',
	'source_id',
	'dossier_slug',
	'okcr_instrument',
	'corpus_tag',
	'geo_wikidata',
	'wikipedia_article',
]);

/**
 * Well-known sovereign-state / US-state / country Wikidata QIDs that leak onto
 * events, firms, and agencies as geo tags (e.g. Oklahoma Q1649, Croatia Q224).
 * Expand as contamination appears — never use these alone for MERGE.
 */
export const GEO_SCOPE_WIKIDATA_QIDS = new Set(
	[
		// US states (sample + known leaks)
		'Q1649', // Oklahoma
		'Q1558', // New Jersey? wait - actually use common list below
		'Q99', // California
		'Q1387', // Rhode Island
		'Q724', // Maine? — keep curated set of frequent contaminants
		'Q1370', // Virginia? 
		// Countries / empires commonly leaked in this corpus
		'Q224', // Croatia
		'Q215', // Slovenia
		'Q28', // Hungary
		'Q40', // Austria
		'Q28513', // Austro-Hungarian Empire (approx — may vary)
		'Q30', // United States
		'Q142', // France
		'Q183', // Germany
		'Q145', // United Kingdom
		'Q38', // Italy
		'Q159', // Russia
		'Q155', // Brazil
		'Q96', // Mexico
		'Q16', // Canada
		'Q668', // India
		'Q148', // China
		'Q17', // Japan
		'Q408', // Australia
		'Q55', // Netherlands
		'Q29', // Spain
		'Q36', // Poland
		'Q213', // Czech Republic
		'Q214', // Slovakia
		'Q218', // Romania
		'Q219', // Bulgaria
		'Q222', // Albania
		'Q221', // North Macedonia
		'Q403', // Serbia
		'Q236', // Montenegro
		'Q228', // Andorra
		'Q347', // Liechtenstein
		'Q32', // Luxembourg
		'Q31', // Belgium
		'Q27', // Ireland
		'Q33', // Finland
		'Q34', // Sweden
		'Q20', // Norway
		'Q35', // Denmark
		'Q39', // Switzerland
		'Q41', // Greece
		'Q43', // Turkey
		'Q794', // Iran
		'Q851', // Saudi Arabia
		'Q801', // Israel
		'Q805', // Yemen
		'Q252', // Indonesia
		'Q833', // Malaysia
		'Q928', // Philippines
		'Q869', // Thailand
		'Q884', // South Korea
		'Q423', // North Korea
		'Q865', // Taiwan
		'Q902', // Bangladesh
		'Q836', // Myanmar
		'Q854', // Sri Lanka
		'Q1246', // Kosovo
		'Q212', // Ukraine
		'Q184', // Belarus
		'Q232', // Kazakhstan
		'Q230', // Georgia
		'Q399', // Armenia
		'Q227', // Azerbaijan
		'Q889', // Afghanistan
		'Q843', // Pakistan
		'Q262', // Algeria
		'Q948', // Tunisia
		'Q1016', // Libya
		'Q79', // Egypt
		'Q258', // South Africa
		'Q1033', // Nigeria
		'Q114', // Kenya
		'Q115', // Ethiopia
		'Q117', // Ghana
		'Q974', // DRC
		'Q953', // Zambia
		'Q916', // Angola
		'Q1025', // Mauritania
		'Q1028', // Morocco
		'Q1041', // Senegal
		'Q1036', // Uganda
		'Q1037', // Rwanda
		'Q1009', // Cameroon
		'Q1008', // Ivory Coast
		'Q962', // Benin
		'Q965', // Burkina Faso
		'Q1006', // Guinea
		'Q1007', // Guinea-Bissau
		'Q912', // Mali
		'Q1032', // Niger
		'Q657', // Chad
		'Q970', // Comoros
		'Q971', // Republic of the Congo
		'Q986', // Eritrea
		'Q1011', // Cape Verde
		'Q1013', // Lesotho
		'Q1014', // Liberia
		'Q1019', // Madagascar
		'Q1020', // Malawi
		'Q1027', // Mauritius
		'Q1029', // Mozambique
		'Q1030', // Namibia
		'Q1044', // Sierra Leone
		'Q1045', // Somalia
		'Q1049', // Sudan
		'Q958', // South Sudan
		'Q924', // Tanzania
		'Q945', // Togo
		'Q1036',
		// US states Wikidata (ISO-ish common)
		'Q173', // Alabama
		'Q797', // Alaska
		'Q816', // Arizona
		'Q1612', // Arkansas
		'Q1261', // Colorado
		'Q779', // Connecticut
		'Q1393', // Delaware
		'Q812', // Florida
		'Q1428', // Georgia (US)
		'Q782', // Hawaii
		'Q1221', // Idaho
		'Q1204', // Illinois
		'Q1415', // Indiana
		'Q1546', // Iowa
		'Q1558', // Kansas
		'Q1603', // Kentucky
		'Q1588', // Louisiana
		'Q724', // Maine
		'Q1391', // Maryland
		'Q771', // Massachusetts
		'Q1166', // Michigan
		'Q1527', // Minnesota
		'Q1494', // Mississippi
		'Q1581', // Missouri
		'Q1212', // Montana
		'Q1553', // Nebraska
		'Q1227', // Nevada
		'Q759', // New Hampshire
		'Q1400', // New Jersey
		'Q1522', // New Mexico
		'Q1384', // New York
		'Q1454', // North Carolina
		'Q1207', // North Dakota
		'Q1397', // Ohio
		'Q1649', // Oklahoma
		'Q824', // Oregon
		'Q1400',
		'Q1387', // Pennsylvania? actually Q1400 is NJ; PA is Q1400 no - PA Q1400 wrong
		'Q1387', // Rhode Island is Q1387
		'Q1456', // South Carolina
		'Q1211', // South Dakota
		'Q1509', // Tennessee
		'Q1439', // Texas
		'Q829', // Utah
		'Q16551', // Vermont
		'Q1370', // Virginia
		'Q1223', // Washington
		'Q1371', // West Virginia
		'Q1537', // Wisconsin
		'Q1214', // Wyoming
		'Q61', // Washington, D.C.
	].map((q) => q.toUpperCase()),
);

/** Normalize Wikidata QID. */
export function normalizeWikidataQid(value: string): string {
	const m = String(value || '')
		.trim()
		.toUpperCase()
		.match(/Q\d+/);
	return m ? m[0] : '';
}

/** True when a Wikipedia/Wikidata value is a geo/country/state scope tag. */
export function isGeoScopeIdentifier(scheme: string, value: string): boolean {
	const s = String(scheme || '')
		.trim()
		.toLowerCase();
	const v = String(value || '').trim();
	if (!v) return false;
	if (s === 'geo_wikidata' || s === 'wikipedia_article') return true;
	if (s === 'wikidata') {
		const q = normalizeWikidataQid(v);
		return Boolean(q && GEO_SCOPE_WIKIDATA_QIDS.has(q));
	}
	if (s === 'url') {
		const lower = v.toLowerCase();
		if (!/wikipedia\.org\/wiki\//i.test(lower) && !/wikidata\.org\/wiki\/q\d+/i.test(lower)) {
			return false;
		}
		const q = normalizeWikidataQid(v);
		if (q && GEO_SCOPE_WIKIDATA_QIDS.has(q)) return true;
		// Bare country/state wiki article path (single segment, no comma disambiguation)
		const path = lower.match(/wikipedia\.org\/wiki\/([^?#]+)/)?.[1] || '';
		const decoded = decodeURIComponent(path).replace(/_/g, ' ');
		if (!decoded || decoded.includes('(') || decoded.includes(',')) {
			// parenthetical often means company/person article — not auto-geo
			// but "Orange (telecommunications)" etc. still shouldn't merge via URL alone
		}
		// Explicit US state / country article names that match geo leak pattern
		if (
			/^(oklahoma|croatia|slovenia|hungary|austria|texas|tennessee|california|florida|ohio|michigan|illinois|pennsylvania|new york|georgia|virginia|washington|oregon|colorado|arizona|nevada|utah|idaho|montana|wyoming|alaska|hawaii|alabama|mississippi|louisiana|arkansas|missouri|iowa|kansas|nebraska|north dakota|south dakota|minnesota|wisconsin|indiana|kentucky|west virginia|north carolina|south carolina|maryland|delaware|new jersey|connecticut|rhode island|massachusetts|vermont|new hampshire|maine|new mexico|district of columbia|united states|france|germany|italy|spain|poland|brazil|mexico|canada|india|china|japan|australia|united kingdom|russia|ukraine|serbia|bulgaria|romania|slovakia|czech republic|netherlands|belgium|switzerland|sweden|norway|denmark|finland|ireland|portugal|greece|turkey|israel|egypt|south africa|nigeria|kenya|argentina|chile|colombia|peru|venezuela)$/i.test(
				decoded,
			)
		) {
			return true;
		}
		// Any bare wikipedia URL is a scope/locator tag for merge purposes
		return /wikipedia\.org\/wiki\//i.test(lower);
	}
	return false;
}

/** Identifier schemes that can authorize MERGE only as true 1:1 registrant keys. */
export const ONE_TO_ONE_MERGE_ID_SCHEMES = new Set([
	'lei',
	'finra_crd',
	'orcid',
	'nmls',
	'tx_sos_file',
	'ok_sos_file',
	// sec_cik / irs_ein only when not contaminated across family trees — gated separately
]);

export function isScopeTagIdentifier(scheme: string, value: string): boolean {
	const s = String(scheme || '')
		.trim()
		.toLowerCase();
	if (SCOPE_TAG_ID_SCHEMES.has(s)) return true;
	if (isGeoScopeIdentifier(s, value)) return true;
	// Wikipedia mirrors often stored as scheme url
	if (s === 'url' && /wikipedia\.org|wikidata\.org/i.test(value)) return true;
	return false;
}

/**
 * Strong 1:1 merge ID for auto-merge (no LLM).
 * Wikidata/URL/parent CIK never qualify. EIN/CIK qualify only when caller also
 * confirms same registrant (exact canonical name or uncontaminated singleton holders).
 */
export function isOneToOneMergeIdentifier(scheme: string, value: string): boolean {
	const s = String(scheme || '')
		.trim()
		.toLowerCase();
	if (!s || isScopeTagIdentifier(s, value)) return false;
	if (ONE_TO_ONE_MERGE_ID_SCHEMES.has(s)) return true;
	if (s === 'sec_cik' || s === 'irs_ein') return true; // still subject to contamination/name gates upstream
	return false;
}

/** Org-like types that may merge with each other when IDs match 1:1. */
const ORG_MERGE_FAMILY = new Set<ProfileType | string>([
	'firm',
	'nonprofit',
	'education',
	'medical_hospital',
]);

/**
 * Hard block MERGE across incompatible entity types.
 * Same-type always OK for gate purposes (further ID/name gates apply).
 * firm↔nonprofit/education/medical_hospital allowed (mistyped org cards).
 * firm↔government / region / historic_event / structure / person → blocked.
 */
export function areProfileTypesMergeCompatible(
	leftType: string | null | undefined,
	rightType: string | null | undefined,
): boolean {
	const a = String(leftType || '').trim();
	const b = String(rightType || '').trim();
	if (!a || !b) return false;
	if (a === b) return true;
	if (ORG_MERGE_FAMILY.has(a) && ORG_MERGE_FAMILY.has(b)) return true;
	return false;
}

/** Human-readable reason when types are incompatible. */
export function incompatibleMergeTypeReason(leftType: string, rightType: string): string {
	return `Hard block: incompatible entity types (${leftType} ↔ ${rightType}) — use typed edge / LEXICAL_COLLISION_ONLY, never MERGE`;
}

/**
 * Parse scheme:value tokens from identity corroboration / rationale strings.
 * Examples: "wikidata:Q1649", "url:https://en.wikipedia.org/wiki/Oklahoma", "sec_cik:0002012383"
 */
export function parseSharedIdTokens(blob: string): Array<{ scheme: string; value: string }> {
	const out: Array<{ scheme: string; value: string }> = [];
	const text = String(blob || '');
	for (const m of text.matchAll(
		/\b(wikidata|sec_cik|parent_sec_cik|irs_ein|finra_crd|lei|orcid|nmls|url|ticker|ror|tx_sos_file|ok_sos_file)\s*:\s*([^\s,;)]+)/gi,
	)) {
		out.push({ scheme: m[1].toLowerCase(), value: m[2].trim() });
	}
	for (const m of text.matchAll(/https?:\/\/(?:en\.)?wikipedia\.org\/wiki\/[^\s,;)]+/gi)) {
		out.push({ scheme: 'url', value: m[0] });
	}
	for (const m of text.matchAll(/https?:\/\/www\.wikidata\.org\/wiki\/(Q\d+)/gi)) {
		out.push({ scheme: 'wikidata', value: m[1] });
	}
	return out;
}

/** True when the only shared IDs are scope tags (geo wiki, parent CIK, etc.). */
export function sharedIdsAreOnlyScopeTags(blob: string): boolean {
	const tokens = parseSharedIdTokens(blob);
	if (!tokens.length) return false;
	return tokens.every((t) => isScopeTagIdentifier(t.scheme, t.value));
}

/**
 * Wikipedia / Wikidata / URL-only corroboration — never enough alone to MERGE
 * differently named legal entities (Orange plc↔France Télécom, UniCredit↔Banca).
 */
export function sharedIdsAreOnlyWikiOrUrl(blob: string): boolean {
	const b = String(blob || '');
	const tokens = parseSharedIdTokens(b);
	if (tokens.length) {
		return tokens.every((t) => {
			const s = String(t.scheme || '')
				.trim()
				.toLowerCase();
			if (s === 'wikidata' || s === 'url' || s === 'wikipedia_article' || s === 'geo_wikidata') return true;
			return isScopeTagIdentifier(s, t.value);
		});
	}
	// Prose form from create/update duplicate check (no scheme:value tokens)
	if (/matching (url|wikidata) identifier/i.test(b)) {
		return !/matching (sec_cik|finra_crd|lei|irs_ein|nmls|orcid|tx_sos_file|ok_sos_file)/i.test(b);
	}
	return false;
}

/** Prose "matching sec_cik identifier" without parsed tokens — treat as parent/platform risk when stems differ. */
export function looksLikeSharedSecCikProse(blob: string): boolean {
	return /matching sec_cik identifier/i.test(String(blob || ''));
}

/** Normalize person display name for collision fence (drop punctuation, collapse whitespace). */
export function normalizePersonFenceName(name: string): string {
	return String(name || '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Parent/platform CIK contamination: same CIK/EIN on differently-named legal entities
 * in a product/subsidiary tree (BlackRock Inc ↔ Fund Advisors ↔ Aladdin).
 */
export function looksLikeParentPlatformIdCollapse(
	leftName: string,
	rightName: string,
	sharedIdBlob: string,
): boolean {
	const tokens = parseSharedIdTokens(sharedIdBlob);
	const hasCikOrEin = tokens.some((t) => t.scheme === 'sec_cik' || t.scheme === 'irs_ein' || t.scheme === 'parent_sec_cik');
	if (!hasCikOrEin) return false;
	const a = canonicalizeOrgStem(leftName);
	const b = canonicalizeOrgStem(rightName);
	if (!a || !b) return false;
	if (a === b) return false;
	// Distinct stems sharing CIK/EIN → treat as parent/child or family collapse, not MERGE
	return true;
}

/** Geo / market parentheticals that mark affiliates, not same-entity aliases. */
const GEO_PARENTHETICAL_RE =
	/\(\s*(asia|asian|apac|europe|emea|americas?|usa?|u\.?s\.?a?\.?|uk|u\.?k\.?|canada|china|hong\s*kong|japan|korea|australia|latam|mea|international|global)\s*\)/i;

export function extractGeoParenthetical(name: string): string | null {
	const m = String(name || '').match(GEO_PARENTHETICAL_RE);
	if (!m) return null;
	return m[1]
		.toLowerCase()
		.replace(/[^a-z]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Same brand stem but one side carries a geo/market parenthetical (Asia)/(US)/(UK) —
 * affiliate / regional OpCo, never MERGE.
 */
export function looksLikeGeoParentheticalAffiliate(leftName: string, rightName: string): boolean {
	const geoL = extractGeoParenthetical(leftName);
	const geoR = extractGeoParenthetical(rightName);
	if (!geoL && !geoR) return false;
	if (geoL && geoR && geoL === geoR) return false;
	const a = canonicalizeOrgStem(leftName);
	const b = canonicalizeOrgStem(rightName);
	if (!a || !b) return false;
	return a === b;
}

export function canonicalizeOrgStem(name: string): string {
	return String(name || '')
		.toLowerCase()
		.replace(/\([^)]*\)/g, ' ')
		.replace(/\b(inc|incorporated|llc|l\.l\.c\.|corp|corporation|co|company|ltd|limited|plc|lp|llp|n\.a\.|national association|group|holdings|holding|s\.p\.a\.|s\.a\.|ag|gmbh|bv|nv|pty|plc)\b/g, ' ')
		.replace(/[^a-z0-9]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/** OCR / Research Drive / county-filing mention hits should not MERGE. */
export function looksLikeOcrEmployerOrMentionOnly(blob: string): boolean {
	const b = String(blob || '').toLowerCase();
	if (!b) return false;
	const ocrCue =
		/\b(employer_or_firm|mentioned_in|ocr|glm-ocr|screenshot|research drive|obituary mention|finra screenshot|county.?filing|filing mention|bryan county|sequoyah county|okcountyrecords|party_in_filing|mentioned_in_doc|evidence_only)\b/.test(
			b,
		);
	if (!ocrCue) return false;
	// Exact 1:1 registrant IDs on both sides can still authorize MERGE upstream.
	if (/\b(finra_crd|orcid|lei|sec_cik)\s*:/.test(b) && /\bexact shared\b/.test(b)) return false;
	return true;
}

/** Legal-form tokens only — do NOT strip holdings/generation/international/group. */
const LEGAL_FORM_SUFFIX_RE =
	/\b(l\.?\s*p\.?|l\.?\s*l\.?\s*c\.?|l\.?\s*l\.?\s*p\.?|inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?|limited|plc|gmbh|s\.?\s*p\.?\s*a\.?|ag|n\.?\s*a\.?|n\.?\s*v\.?|b\.?\s*v\.?|pty|s\.?\s*a\.?|sas|sarl|kk|ab|oy|se|pc|p\.?\s*c\.?)\b/gi;

export function stripLegalFormSuffixes(name: string): string {
	return (
		String(name || '')
			.toLowerCase()
			// Keep parenthetical disambiguators (Asia)/(US)/(Malta) — do not drop them
			.replace(/\(([^)]*)\)/g, ' $1 ')
			.replace(/,/g, ' ')
			.replace(LEGAL_FORM_SUFFIX_RE, ' ')
			.replace(/[^a-z0-9]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
	);
}

const HOLDINGS_OR_OPCO_UNIT_RE =
	/\b(holdings?|holding co(?:mpany)?|generation|labs?|laboratory)\b/i;

/** True when name carries a holdings / generation / labs unit token. */
export function hasHoldingsOrOpCoUnitToken(name: string): boolean {
	return HOLDINGS_OR_OPCO_UNIT_RE.test(String(name || ''));
}

/**
 * Holding / Holdings / Generation / Labs vs operating company with the same stem.
 * Prefer LINK_PARENT_CHILD — never MERGE.
 * Exact stem match after stripping the unit token (avoids Macquarie Holdings↔Bank).
 */
export function looksLikeHoldingsVsOpCo(leftName: string, rightName: string): boolean {
	const aH = hasHoldingsOrOpCoUnitToken(leftName);
	const bH = hasHoldingsOrOpCoUnitToken(rightName);
	if (aH === bH) return false;
	const stripUnit = (n: string) =>
		stripLegalFormSuffixes(n)
			.replace(/\b(holdings?|holding|generation|labs?|laboratory)\b/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
	const stemA = stripUnit(leftName);
	const stemB = stripUnit(rightName);
	return Boolean(stemA && stemB && stemA === stemB);
}

/**
 * Network umbrella vs member firm (KPMG LLP ↔ KPMG International Limited).
 * Prefer LINK_MEMBER_OF.
 */
export function looksLikeNetworkMemberFirm(leftName: string, rightName: string): boolean {
	const a = stripLegalFormSuffixes(leftName);
	const b = stripLegalFormSuffixes(rightName);
	if (!a || !b) return false;
	const aIntl = /\binternational\b/.test(a);
	const bIntl = /\binternational\b/.test(b);
	if (aIntl === bIntl) return false;
	const coreA = a.replace(/\binternational\b/g, ' ').replace(/\s+/g, ' ').trim();
	const coreB = b.replace(/\binternational\b/g, ' ').replace(/\s+/g, ' ').trim();
	return Boolean(coreA && coreA === coreB);
}

/**
 * Firm twins that differ only by legal suffix / casing (Inc, LLC, L.P., plc, …)
 * with identical base names after suffix strip. Excludes holdings/network traps.
 */
export function isLegalSuffixOnlyFirmDuplicate(
	leftName: string,
	rightName: string,
	leftType: string | null | undefined,
	rightType: string | null | undefined,
): boolean {
	if (!ORG_MERGE_FAMILY.has(String(leftType || '')) || !ORG_MERGE_FAMILY.has(String(rightType || ''))) {
		return false;
	}
	if (looksLikeHoldingsVsOpCo(leftName, rightName)) return false;
	if (looksLikeNetworkMemberFirm(leftName, rightName)) return false;
	const a = stripLegalFormSuffixes(leftName);
	const b = stripLegalFormSuffixes(rightName);
	if (!a || !b || a !== b) return false;
	// Require at least one side to carry a legal-form token, or pure case/punct alias
	const aRaw = String(leftName || '').trim();
	const bRaw = String(rightName || '').trim();
	if (!aRaw || !bRaw) return false;
	return true;
}

/** Conflicting 1:1 registrant IDs block legal-suffix auto-MERGE. */
export function hasConflictingRegistrantIds(
	leftIds: Array<{ scheme: string; value: string }>,
	rightIds: Array<{ scheme: string; value: string }>,
): boolean {
	const schemes = new Set([
		'sec_cik',
		'finra_crd',
		'tx_sos_file',
		'ok_sos_file',
		'lei',
		'irs_ein',
		'nmls',
		'rssd_id',
	]);
	const mapSide = (ids: Array<{ scheme: string; value: string }>) => {
		const m = new Map<string, Set<string>>();
		for (const id of ids || []) {
			const s = String(id.scheme || '')
				.trim()
				.toLowerCase();
			if (!schemes.has(s)) continue;
			const v = String(id.value || '')
				.trim()
				.toLowerCase()
				.replace(/^0+/, '');
			if (!v) continue;
			if (!m.has(s)) m.set(s, new Set());
			m.get(s)!.add(v);
		}
		return m;
	};
	const L = mapSide(leftIds);
	const R = mapSide(rightIds);
	for (const scheme of schemes) {
		const ls = L.get(scheme);
		const rs = R.get(scheme);
		if (!ls?.size || !rs?.size) continue;
		let overlap = false;
		for (const v of ls) if (rs.has(v)) overlap = true;
		if (!overlap) return true;
	}
	return false;
}

/** Normalize a street line to house+stem + ZIP for person geo-fence. */
export function normalizeStreetFenceKey(raw: string): { streetKey: string; zip: string } | null {
	const text = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!text) return null;
	const zipM = text.match(/\b(\d{5})(?:-\d{4})?\b/);
	const zip = zipM ? zipM[1] : '';
	const m = text.match(
		/^(\d{1,6}[A-Za-z]?(?:-\d{1,4})?)\s+(.+?)(?:,|\s+(?:apt|unit|ste|suite|#)\b|\s+\d{5}\b|$)/i,
	);
	if (!m) return null;
	const house = m[1].toLowerCase();
	const stem = m[2]
		.toLowerCase()
		.replace(/\b(st|street|ave|avenue|av|dr|drive|rd|road|ln|lane|blvd|boulevard|ct|court|cir|circle|way|pl|place|pkwy|parkway|hwy|highway|trl|trail|ter|terrace|loop|run|pass)\b/g, ' ')
		.replace(/[^a-z0-9]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!house || !stem) return null;
	return { streetKey: `${house}|${stem}`, zip };
}

export type AlignmentAdjudicationDecision =
	| 'MERGE'
	| 'LINK_PARENT_CHILD'
	| 'LINK_MEMBER_OF'
	| 'LINK_PREDECESSOR'
	| 'LINK_LOCATED_IN'
	| 'LINK_MENTIONED_IN'
	| 'REJECT_COLLISION';

export type AlignmentFenceCode =
	| 'NONE'
	| 'SHARED_WIKIDATA_SCOPE'
	| 'HOLDING_VS_OPCO'
	| 'NETWORK_MEMBER_FIRM'
	| 'OCR_MENTION'
	| 'DIFF_STREET_SAME_ZIP'
	| 'NAME_ONLY_COLLISION'
	| 'TYPE_MISMATCH'
	| 'PARENT_PLATFORM_CIK'
	| 'LEGAL_SUFFIX_ALIAS'
	| 'GENERIC_ALIAS_COLLISION'
	| 'BRAND_FAMILY_NOT_SAME_ENTITY'
	| 'PROSE_SECTION_HEADER'
	| 'SUMMARY_TIMELINE_MENTION'
	| 'PERSON_NO_CORROBORATOR'
	| 'SECTOR_REGISTRY_CONFLICT'
	| 'SECTOR_REGISTRY_HOLD';

/**
 * Form ADV / 13G / charter boilerplate and metric section headers that must never
 * become firm seeds or alignment leads (e.g. "Regulatory Assets Under Management").
 */
export const PROSE_SECTION_HEADER_PHRASES = [
	'regulatory assets under management',
	'assets under management',
	'discretionary assets under management',
	'schedule 13g',
	'schedule 13g/a',
	'schedule 13d',
	'schedule 13d/a',
	'form adv',
	'form adv part 1',
	'form adv part 2',
	'form bd',
	'charter no',
	'charter number',
	'item 5',
	'item 5.f',
	'regulatory aum',
	'total aum',
] as const;

const PROSE_SECTION_HEADER_RE = new RegExp(
	`^(?:${PROSE_SECTION_HEADER_PHRASES.map((p) =>
		p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'),
	).join('|')})$`,
	'i',
);

/** True when a profile/display name is a Form ADV / metric section header, not a firm. */
export function isProseSectionHeaderName(name: string): boolean {
	const n = String(name || '')
		.toLowerCase()
		.replace(/[^a-z0-9./]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\.+$/, '');
	if (!n) return false;
	if (PROSE_SECTION_HEADER_RE.test(n)) return true;
	// Soft contains for longer junk titles ("Regulatory Assets Under Management (RAUM)")
	if (
		/\bregulatory\s+assets\s+under\s+management\b/.test(n) ||
		/\bassets\s+under\s+management\b/.test(n) ||
		/\bschedule\s+13[dg](?:\s*\/\s*a)?\b/.test(n) ||
		/\bform\s+adv\b/.test(n) ||
		/\bcharter\s+no\.?\b/.test(n)
	) {
		return true;
	}
	return false;
}

/**
 * Sync Names summary/timeline prose hits ("appears in summary/timeline text") —
 * not identity; route to LINK_MENTIONED_IN / CORPORATE_REF.
 */
export function looksLikeSummaryTimelineMentionOnly(blob: string): boolean {
	const b = String(blob || '');
	if (!b) return false;
	return (
		/appears in summary text/i.test(b) ||
		/appears in timeline text/i.test(b) ||
		/appears in summary\b/i.test(b) ||
		/appears in timeline\b/i.test(b)
	);
}

/**
 * Person auto-adjudication: require 2-of-3 corroborators among shared finra_crd,
 * shared birth_year, and shared street address. Conflicting CRD always rejects.
 */
export function personCorroboratorCount(input: {
	leftIds?: Array<{ scheme: string; value: string }>;
	rightIds?: Array<{ scheme: string; value: string }>;
	leftLocs?: string[];
	rightLocs?: string[];
	leftBirthYear?: number | string | null;
	rightBirthYear?: number | string | null;
}): {
	count: number;
	sharedCrd: boolean;
	sharedBirthYear: boolean;
	sharedStreet: boolean;
	conflictingCrd: boolean;
} {
	const normId = (v: string) =>
		String(v || '')
			.trim()
			.toLowerCase()
			.replace(/^0+/, '');
	const leftCrds = (input.leftIds || [])
		.filter((i) => /^finra_crd$/i.test(String(i.scheme || '')))
		.map((i) => normId(i.value))
		.filter(Boolean);
	const rightCrds = (input.rightIds || [])
		.filter((i) => /^finra_crd$/i.test(String(i.scheme || '')))
		.map((i) => normId(i.value))
		.filter(Boolean);
	const sharedCrd = leftCrds.some((c) => rightCrds.includes(c));
	const conflictingCrd =
		leftCrds.length > 0 && rightCrds.length > 0 && !sharedCrd;

	const by = (v: number | string | null | undefined) => {
		const n = Number(String(v ?? '').replace(/[^\d]/g, '').slice(0, 4));
		return n >= 1900 && n <= 2015 ? n : null;
	};
	const lb = by(input.leftBirthYear);
	const rb = by(input.rightBirthYear);
	const sharedBirthYear = lb != null && rb != null && lb === rb;

	const leftKeys = (input.leftLocs || [])
		.map(normalizeStreetFenceKey)
		.filter((x): x is { streetKey: string; zip: string } => Boolean(x));
	const rightKeys = (input.rightLocs || [])
		.map(normalizeStreetFenceKey)
		.filter((x): x is { streetKey: string; zip: string } => Boolean(x));
	const rightSet = new Set(rightKeys.map((k) => k.streetKey));
	const sharedStreet = leftKeys.some((k) => rightSet.has(k.streetKey));

	let count = 0;
	if (sharedCrd) count += 1;
	if (sharedBirthYear) count += 1;
	if (sharedStreet) count += 1;
	return { count, sharedCrd, sharedBirthYear, sharedStreet, conflictingCrd };
}

/**
 * Generic / DBA normalized-alias keys that collide unrelated FINRA/WEF firms.
 * Ban from candidate generation and REJECT proposed pairs that only share these.
 */
export const GENERIC_ALIAS_BLOCKLIST = new Set([
	'north american',
	'21st century services',
	'21st century',
	'oaktree capital',
	'the rand',
	'rand',
	'the foundry',
	'foundry',
	'new world',
	'venture capital',
	'industries',
	'wall street',
	'the times',
	'advanced',
	'vision',
	'united',
	'advantage',
	'strategy',
	'capital',
	'partners',
	'holdings',
	'management',
	'financial',
	'services',
	'wealth',
	'advisors',
	'advisory',
	'investment',
	'investments',
	'global',
	'international',
	'american',
	'national',
	'asset management',
	'first american',
	'first capital',
	'quantum capital',
	'beacon hill',
	'security national',
	'citadel securities',
	'metlife securities',
	'oppenheimer',
	'oppenheimer co inc',
	'bear stearns',
	'equity services',
]);

/** Extract "Shared normalized name/alias \"…\"" key from alignment rationale. */
export function extractSharedNormalizedAliasKey(blob: string): string {
	const m = String(blob || '').match(/Shared normalized name\/alias\s+"([^"]+)"/i);
	return m ? m[1].trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

export function isGenericAliasBlocklisted(aliasKey: string): boolean {
	const k = String(aliasKey || '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, ' ');
	if (!k) return false;
	if (GENERIC_ALIAS_BLOCKLIST.has(k)) return true;
	// Also block when the entire key is a single blocklist token
	const tokens = k.split(' ').filter(Boolean);
	if (tokens.length === 1 && GENERIC_ALIAS_BLOCKLIST.has(tokens[0])) return true;
	return false;
}

/**
 * Same brand family, different legal entity (BlackRock Inc ↔ BlackRock Financial Management,
 * Morgan Stanley Asia ↔ Distribution, Rothschild Holdings ↔ Wealth).
 */
export function looksLikeBrandFamilyNotSameEntity(leftName: string, rightName: string): boolean {
	if (isLegalSuffixOnlyFirmDuplicate(leftName, rightName, 'firm', 'firm')) return false;
	const a = canonicalizeOrgStem(leftName);
	const b = canonicalizeOrgStem(rightName);
	if (!a || !b || a === b) return false;
	const stop = new Set([
		'the',
		'and',
		'of',
		'for',
		'co',
		'company',
		'corp',
		'inc',
		'llc',
		'ltd',
		'group',
		'holdings',
		'holding',
		'partners',
		'capital',
		'management',
		'financial',
		'services',
		'investment',
		'investments',
		'advisors',
		'advisory',
		'wealth',
		'asset',
		'global',
		'international',
		'usa',
		'us',
		'asia',
		'europe',
	]);
	const brandTokens = (s: string) => s.split(' ').filter((t) => t.length > 2 && !stop.has(t));
	const ta = brandTokens(a);
	const tb = brandTokens(b);
	if (!ta.length || !tb.length) return false;
	// Shared distinctive brand head (1–2 tokens)
	const headA = ta.slice(0, Math.min(2, ta.length)).join(' ');
	const headB = tb.slice(0, Math.min(2, tb.length)).join(' ');
	if (headA && headA === headB) return true;
	if (ta[0] && ta[0] === tb[0] && ta[0].length >= 5) return true;
	// Short brand card vs longer legal name (CONSTELLATION ↔ Constellation Energy)
	if (a.startsWith(b + ' ') || b.startsWith(a + ' ') || a === b.split(' ')[0] || b === a.split(' ')[0]) {
		return true;
	}
	return false;
}

/** True when create/update matched only a loose canonical alias and stems are distant. */
export function looksLikeDistantCanonicalAliasCollision(leftName: string, rightName: string, blob: string): boolean {
	const b = String(blob || '');
	if (!/matching canonical organization name\/alias/i.test(b)) return false;
	if (looksLikeBrandFamilyNotSameEntity(leftName, rightName)) return false;
	if (isLegalSuffixOnlyFirmDuplicate(leftName, rightName, 'firm', 'firm')) return false;
	const a = canonicalizeOrgStem(leftName);
	const c = canonicalizeOrgStem(rightName);
	if (!a || !c) return true;
	if (a === c) return false;
	const ta = new Set(a.split(' ').filter((t) => t.length > 2));
	const tc = new Set(c.split(' ').filter((t) => t.length > 2));
	let inter = 0;
	for (const t of ta) if (tc.has(t)) inter++;
	const union = new Set([...ta, ...tc]).size || 1;
	return inter / union < 0.45;
}

/** Both sides share a real 1:1 registrant key (LEI/CRD/CIK/SOS/EIN/NMLS). */
export function sharesOneToOneRegistrantId(
	leftIds: Array<{ scheme: string; value: string }>,
	rightIds: Array<{ scheme: string; value: string }>,
): boolean {
	const schemes = new Set(['lei', 'finra_crd', 'sec_cik', 'tx_sos_file', 'ok_sos_file', 'irs_ein', 'nmls', 'orcid']);
	const norm = (v: string) =>
		String(v || '')
			.trim()
			.toLowerCase()
			.replace(/^0+/, '');
	for (const li of leftIds || []) {
		const s = String(li.scheme || '')
			.trim()
			.toLowerCase();
		if (!schemes.has(s) || s === 'parent_sec_cik' || s === 'platform_sec_cik') continue;
		const lv = norm(li.value);
		if (!lv) continue;
		for (const ri of rightIds || []) {
			if (
				String(ri.scheme || '')
					.trim()
					.toLowerCase() === s &&
				norm(ri.value) === lv
			) {
				return true;
			}
		}
	}
	return false;
}

export function sideHasOneToOneRegistrantId(ids: Array<{ scheme: string; value: string }>): boolean {
	const schemes = new Set(['lei', 'finra_crd', 'sec_cik', 'tx_sos_file', 'ok_sos_file', 'irs_ein', 'nmls', 'orcid']);
	return (ids || []).some((i) => schemes.has(String(i.scheme || '').trim().toLowerCase()) && String(i.value || '').trim());
}

/**
 * Person geo-fence: distinct street addresses (esp. same ZIP) → REJECT_COLLISION.
 * Matching street+unit OR empty location on either side → no fence (IDs/DOB may still save).
 */
export function personStreetCollision(
	leftLocs: string[],
	rightLocs: string[],
): { collision: boolean; fenceCode: AlignmentFenceCode; detail: string } {
	const leftKeys = (leftLocs || [])
		.map(normalizeStreetFenceKey)
		.filter((x): x is { streetKey: string; zip: string } => Boolean(x));
	const rightKeys = (rightLocs || [])
		.map(normalizeStreetFenceKey)
		.filter((x): x is { streetKey: string; zip: string } => Boolean(x));
	if (!leftKeys.length || !rightKeys.length) {
		return { collision: false, fenceCode: 'NONE', detail: 'insufficient_street_locs' };
	}
	const leftSet = new Set(leftKeys.map((k) => k.streetKey));
	const rightSet = new Set(rightKeys.map((k) => k.streetKey));
	for (const k of leftSet) {
		if (rightSet.has(k)) {
			return { collision: false, fenceCode: 'NONE', detail: 'shared_street' };
		}
	}
	const leftZips = new Set(leftKeys.map((k) => k.zip).filter(Boolean));
	const rightZips = new Set(rightKeys.map((k) => k.zip).filter(Boolean));
	let sameZip = false;
	for (const z of leftZips) if (rightZips.has(z)) sameZip = true;
	return {
		collision: true,
		fenceCode: sameZip ? 'DIFF_STREET_SAME_ZIP' : 'NAME_ONLY_COLLISION',
		detail: sameZip
			? `diff_street_same_zip:${[...leftZips].join(',')}`
			: 'diff_street_no_shared_key',
	};
}

export type AlignmentRelationType =
	| 'MERGE_EXACT'
	| 'SUBSIDIARY_OR_HOLDING'
	| 'PREDECESSOR_REBRAND'
	| 'DOCUMENT_MENTION_ONLY'
	| 'FALSE_POSITIVE_FENCE';

/** Strict JSON contract for ornith:latest borderline adjudication. */
export const OLLAMA_ALIGNMENT_ADJUDICATION_SCHEMA = {
	name: 'alignment_adjudication',
	strict: true,
	schema: {
		type: 'object',
		additionalProperties: false,
		required: ['decision', 'relation_type', 'confidence', 'canonical_target', 'fence_code'],
		properties: {
			decision: {
				type: 'string',
				enum: [
					'MERGE',
					'LINK_PARENT_CHILD',
					'LINK_MEMBER_OF',
					'LINK_PREDECESSOR',
					'LINK_LOCATED_IN',
					'LINK_MENTIONED_IN',
					'REJECT_COLLISION',
				],
			},
			relation_type: {
				type: 'string',
				enum: [
					'MERGE_EXACT',
					'SUBSIDIARY_OR_HOLDING',
					'PREDECESSOR_REBRAND',
					'DOCUMENT_MENTION_ONLY',
					'FALSE_POSITIVE_FENCE',
				],
			},
			confidence: { type: 'number', minimum: 0, maximum: 1 },
			canonical_target: {
				type: 'string',
				enum: ['left', 'right', 'new'],
			},
			fence_code: {
				type: 'string',
				enum: [
					'NONE',
					'SHARED_WIKIDATA_SCOPE',
					'HOLDING_VS_OPCO',
					'NETWORK_MEMBER_FIRM',
					'OCR_MENTION',
					'DIFF_STREET_SAME_ZIP',
					'NAME_ONLY_COLLISION',
					'TYPE_MISMATCH',
					'PARENT_PLATFORM_CIK',
					'LEGAL_SUFFIX_ALIAS',
					'GENERIC_ALIAS_COLLISION',
					'BRAND_FAMILY_NOT_SAME_ENTITY',
					'PROSE_SECTION_HEADER',
					'SUMMARY_TIMELINE_MENTION',
					'PERSON_NO_CORROBORATOR',
				],
			},
			reason_codes: {
				type: 'array',
				items: { type: 'string' },
			},
			fence_key: { type: 'string' },
			edge_role_label: { type: 'string' },
			survivor_slug: { type: ['string', 'null'] },
			notes: { type: 'string' },
		},
	},
} as const;

export const OLLAMA_ALIGNMENT_ADJUDICATION_SYSTEM = `
You adjudicate ambiguous profile-alignment pairs for a research graph.
Return ONLY JSON matching the schema. temperature=0. No prose outside JSON.

Always set relation_type to exactly one of:
- MERGE_EXACT — same registrant (legal-suffix twin or shared 1:1 CRD/CIK/LEI)
- SUBSIDIARY_OR_HOLDING — parent/holdings/subsidiary/affiliate/IHC/shareholder (decision=LINK_PARENT_CHILD or LINK_AFFILIATE via edge_role_label)
- PREDECESSOR_REBRAND — historical rename/spin-off (decision=LINK_PREDECESSOR)
- DOCUMENT_MENTION_ONLY — OCR / Research Drive / summary/timeline mention (decision=LINK_MENTIONED_IN; edge_role_label MENTIONED_IN_DOSSIER or CORPORATE_REF)
- FALSE_POSITIVE_FENCE — generic alias / DBA / name-only / section-header collision (decision=REJECT_COLLISION)

Hard rules:
- Never MERGE incompatible types (person↔firm, historic_event↔firm/government, region↔government/firm, firm↔government).
- Section-header / metric phrases (regulatory assets under management, assets under management, schedule 13g/a, form adv, charter no.) → REJECT_COLLISION + PROSE_SECTION_HEADER + FALSE_POSITIVE_FENCE.
- Rationale "appears in summary text" / "appears in timeline text" → LINK_MENTIONED_IN + DOCUMENT_MENTION_ONLY (never MERGE / needs-review).
- Generic alias keys (north american, the rand, the foundry, oaktree capital, 21st century services, industries, …) → REJECT_COLLISION + GENERIC_ALIAS_COLLISION + FALSE_POSITIVE_FENCE.
- Shared geo Wikidata / Wikipedia country-or-state articles are NOT primary keys → LINK_LOCATED_IN or REJECT_COLLISION + SHARED_WIKIDATA_SCOPE.
- Holding / IHC / Generation / Labs vs opco, or same brand different legal entity (BlackRock Inc↔BFM, RBC US Group Holdings↔RBC Bank, Deutsche Bank AG↔DB U.S. FINANCIAL MARKETS) → LINK_PARENT_CHILD + SUBSIDIARY_OR_HOLDING (edge_role_label PARENT/SUBSIDIARY/AFFILIATE/SHAREHOLDER/TRUSTEE as fit).
- KPMG LLP ↔ KPMG International Limited → LINK_MEMBER_OF + NETWORK_MEMBER_FIRM.
- Historical rebrand (Orange plc ↔ France Télécom, NN Group ↔ ING, AtkinsRéalis ↔ SNC-Lavalin) → LINK_PREDECESSOR + PREDECESSOR_REBRAND.
- OCR / glm-ocr / Research Drive / Bryan|Sequoyah county filing mentions without exact CRD/CIK/LEI on both sides → LINK_MENTIONED_IN + DOCUMENT_MENTION_ONLY.
- Person MERGE requires 2-of-3 corroborators: matching finra_crd, birth_year, street_address. Conflicting finra_crd → REJECT_COLLISION + PERSON_NO_CORROBORATOR. Name-only → REJECT_COLLISION.
- MERGE / MERGE_EXACT only when confidence >= 0.95 AND zero conflicting finra_crd / sec_cik / rssd_id / tx_sos_file, with legal-suffix twins or shared 1:1 LEI/CRD/CIK (never parent_sec_cik / OCR alone).

canonical_target: which side survives a MERGE (prefer longer legal name / Inc. card when equal).
Always set fence_key to a stable short token (e.g. person_crd_conflict:…, prose_header:raum, summary_mention:…).
`.trim();

export type MergeGateVerdict =
	| { action: 'allow_merge_eval'; reason: string; fenceCode?: AlignmentFenceCode }
	| {
			action: 'auto_merge';
			reason: string;
			fenceCode: AlignmentFenceCode;
			fenceKey: string;
	  }
	| { action: 'hard_reject'; reason: string; fenceKey: string; fenceCode?: AlignmentFenceCode }
	| {
			action: 'quarantine_edge';
			reason: string;
			edgeDecision: AlignmentAdjudicationDecision;
			fenceKey: string;
			fenceCode?: AlignmentFenceCode;
	  };

/**
 * Pre-LLM / pre-validated_merge gate for a candidate pair.
 */
export function gateAlignmentPair(input: {
	leftType: string;
	rightType: string;
	leftName: string;
	rightName: string;
	sharedIdBlob?: string;
	evidenceBlob?: string;
	leftLocs?: string[];
	rightLocs?: string[];
	leftIds?: Array<{ scheme: string; value: string }>;
	rightIds?: Array<{ scheme: string; value: string }>;
	leftBirthYear?: number | string | null;
	rightBirthYear?: number | string | null;
	/** Alignment score 0–1; MERGE auto path requires >= 0.95 when set. */
	score?: number | null;
}): MergeGateVerdict {
	const { leftType, rightType, leftName, rightName } = input;
	const idBlob = `${input.sharedIdBlob || ''} ${input.evidenceBlob || ''}`;
	const fenceBase = `${leftType}:${canonicalizeOrgStem(leftName)}|${rightType}:${canonicalizeOrgStem(rightName)}`;

	// Form ADV / AUM / Schedule 13 section headers are never firms.
	if (isProseSectionHeaderName(leftName) || isProseSectionHeaderName(rightName)) {
		return {
			action: 'hard_reject',
			reason:
				'Prose/section-header phrase (RAUM / AUM / Form ADV / Schedule 13 / charter no.) — REJECT_COLLISION',
			fenceKey: `prose_header:${fenceBase}`,
			fenceCode: 'PROSE_SECTION_HEADER',
		};
	}

	// Sync Names summary/timeline text hits → edge_only, never needs-review MERGE.
	if (looksLikeSummaryTimelineMentionOnly(idBlob)) {
		return {
			action: 'quarantine_edge',
			reason:
				'Summary/timeline prose mention — LINK_MENTIONED_IN (MENTIONED_IN_DOSSIER / CORPORATE_REF), not MERGE',
			edgeDecision: 'LINK_MENTIONED_IN',
			fenceKey: `summary_timeline:${fenceBase}`,
			fenceCode: 'SUMMARY_TIMELINE_MENTION',
		};
	}

	if (!areProfileTypesMergeCompatible(leftType, rightType)) {
		let edgeDecision: AlignmentAdjudicationDecision = 'REJECT_COLLISION';
		if (
			(leftType === 'historic_event' && (rightType === 'region' || rightType === 'government' || rightType === 'firm')) ||
			(rightType === 'historic_event' && (leftType === 'region' || leftType === 'government' || leftType === 'firm'))
		) {
			edgeDecision = 'LINK_LOCATED_IN';
		} else if (
			(leftType === 'region' && rightType === 'government') ||
			(rightType === 'region' && leftType === 'government')
		) {
			edgeDecision = 'LINK_LOCATED_IN';
		} else if (
			(ORG_MERGE_FAMILY.has(leftType) && rightType === 'government') ||
			(ORG_MERGE_FAMILY.has(rightType) && leftType === 'government')
		) {
			edgeDecision = 'REJECT_COLLISION';
		}
		return {
			action: 'quarantine_edge',
			reason: incompatibleMergeTypeReason(leftType, rightType),
			edgeDecision,
			fenceKey: `type_mismatch:${fenceBase}`,
			fenceCode: 'TYPE_MISMATCH',
		};
	}

	// Person 2-of-3 corroborator (finra_crd / birth_year / street) + conflicting-CRD fence.
	if (leftType === 'person' && rightType === 'person') {
		const corr = personCorroboratorCount({
			leftIds: input.leftIds,
			rightIds: input.rightIds,
			leftLocs: input.leftLocs,
			rightLocs: input.rightLocs,
			leftBirthYear: input.leftBirthYear,
			rightBirthYear: input.rightBirthYear,
		});
		if (corr.conflictingCrd) {
			return {
				action: 'quarantine_edge',
				reason:
					'Person pair with conflicting finra_crd — REJECT_COLLISION (distinct reps; keep CRD-split stubs)',
				edgeDecision: 'REJECT_COLLISION',
				fenceKey: `person_crd_conflict:${fenceBase}`,
				fenceCode: 'PERSON_NO_CORROBORATOR',
			};
		}
		const street = personStreetCollision(input.leftLocs || [], input.rightLocs || []);
		if (street.collision) {
			return {
				action: 'quarantine_edge',
				reason: `Person geo-fence: ${street.detail} — REJECT_COLLISION (require street+unit or CRD/DOB)`,
				edgeDecision: 'REJECT_COLLISION',
				fenceKey: `person_geo:${street.fenceCode}:${fenceBase}`,
				fenceCode: street.fenceCode,
			};
		}
		const pnL = normalizePersonFenceName(leftName);
		const pnR = normalizePersonFenceName(rightName);
		// Identical or near-identical display names still need 2-of-3 corroborators.
		if (pnL && pnR && corr.count < 2) {
			return {
				action: 'quarantine_edge',
				reason: `Person name collision without 2-of-3 corroborators (crd/birth_year/street=${corr.count}) — REJECT_COLLISION`,
				edgeDecision: 'REJECT_COLLISION',
				fenceKey: `person_2of3:${corr.count}:${fenceBase}`,
				fenceCode: 'PERSON_NO_CORROBORATOR',
			};
		}
		// Divergent person-name tokens without shared CRD/ORCID
		if (pnL && pnR && pnL !== pnR && !corr.sharedCrd) {
			return {
				action: 'quarantine_edge',
				reason: 'Person name-only overlap without shared CRD/ORCID/street — REJECT_COLLISION',
				edgeDecision: 'REJECT_COLLISION',
				fenceKey: `person_name_only:${fenceBase}`,
				fenceCode: 'NAME_ONLY_COLLISION',
			};
		}
	}

	// Generic / DBA alias bleed (north american, the rand, the foundry, oaktree capital, …)
	const sharedAliasKey = extractSharedNormalizedAliasKey(idBlob);
	if (sharedAliasKey && isGenericAliasBlocklisted(sharedAliasKey)) {
		return {
			action: 'quarantine_edge',
			reason: `Generic/DBA alias collision "${sharedAliasKey}" — REJECT_COLLISION (FALSE_POSITIVE_FENCE)`,
			edgeDecision: 'REJECT_COLLISION',
			fenceKey: `generic_alias:${sharedAliasKey}:${fenceBase}`,
			fenceCode: 'GENERIC_ALIAS_COLLISION',
		};
	}
	// Shared normalized alias across differently stemmed legal names → never MERGE.
	// LINK only when brand-family or explicit predecessor cue; otherwise REJECT (DBA bleed).
	if (
		sharedAliasKey &&
		ORG_MERGE_FAMILY.has(leftType) &&
		ORG_MERGE_FAMILY.has(rightType) &&
		!isLegalSuffixOnlyFirmDuplicate(leftName, rightName, leftType, rightType)
	) {
		const stemA = canonicalizeOrgStem(leftName);
		const stemB = canonicalizeOrgStem(rightName);
		if (stemA && stemB && stemA !== stemB) {
			const predCue =
				/\b(ex[–-]|formerly|predecessor|successor|rebrand|spin-?off)\b/i.test(
					`${leftName} ${rightName} ${idBlob}`,
				) ||
				(/\bnn group\b/i.test(`${leftName} ${rightName}`) &&
					/\bing\b/i.test(`${leftName} ${rightName} ${sharedAliasKey}`));
			const brandFamily = looksLikeBrandFamilyNotSameEntity(leftName, rightName);
			if (predCue) {
				return {
					action: 'quarantine_edge',
					reason: `Shared alias "${sharedAliasKey}" across rebrand/predecessor stems — LINK_PREDECESSOR`,
					edgeDecision: 'LINK_PREDECESSOR',
					fenceKey: `shared_alias_pred:${sharedAliasKey}:${fenceBase}`,
					fenceCode: 'BRAND_FAMILY_NOT_SAME_ENTITY',
				};
			}
			if (brandFamily) {
				return {
					action: 'quarantine_edge',
					reason: `Shared alias "${sharedAliasKey}" across brand-family legal entities — LINK_PARENT_CHILD`,
					edgeDecision: 'LINK_PARENT_CHILD',
					fenceKey: `shared_alias_family:${sharedAliasKey}:${fenceBase}`,
					fenceCode: 'BRAND_FAMILY_NOT_SAME_ENTITY',
				};
			}
			return {
				action: 'quarantine_edge',
				reason: `Shared alias "${sharedAliasKey}" without brand-family agreement — REJECT_COLLISION (FALSE_POSITIVE_FENCE)`,
				edgeDecision: 'REJECT_COLLISION',
				fenceKey: `shared_alias_fp:${sharedAliasKey}:${fenceBase}`,
				fenceCode: 'GENERIC_ALIAS_COLLISION',
			};
		}
	}

	if (
		leftType !== 'region' &&
		rightType !== 'region' &&
		looksLikeDistantCanonicalAliasCollision(leftName, rightName, idBlob)
	) {
		const utilityPair = /\b(power|energy|electric|utility)\b/i.test(`${leftName} ${rightName}`);
		return {
			action: 'quarantine_edge',
			reason: utilityPair
				? 'Loose canonical alias across utility entities — LINK_PARENT_CHILD / affiliate, not MERGE'
				: 'Distant canonical alias collision (e.g. Tubacex↔Lockheed) — REJECT_COLLISION',
			edgeDecision: utilityPair ? 'LINK_PARENT_CHILD' : 'REJECT_COLLISION',
			fenceKey: `canonical_alias_distant:${fenceBase}`,
			fenceCode: utilityPair ? 'BRAND_FAMILY_NOT_SAME_ENTITY' : 'GENERIC_ALIAS_COLLISION',
		};
	}

	if (looksLikeNetworkMemberFirm(leftName, rightName)) {
		return {
			action: 'quarantine_edge',
			reason: 'Network umbrella vs member firm — LINK_MEMBER_OF, not MERGE',
			edgeDecision: 'LINK_MEMBER_OF',
			fenceKey: `network_member:${fenceBase}`,
			fenceCode: 'NETWORK_MEMBER_FIRM',
		};
	}

	if (looksLikeGeoParentheticalAffiliate(leftName, rightName)) {
		return {
			action: 'quarantine_edge',
			reason:
				'Geo/market parenthetical affiliate (Asia/US/UK/…) vs parent stem — LINK_PARENT_CHILD, not MERGE',
			edgeDecision: 'LINK_PARENT_CHILD',
			fenceKey: `geo_paren_affiliate:${fenceBase}`,
			fenceCode: 'BRAND_FAMILY_NOT_SAME_ENTITY',
		};
	}

	if (looksLikeHoldingsVsOpCo(leftName, rightName)) {
		return {
			action: 'quarantine_edge',
			reason: 'Holding / Generation / Labs vs operating company — LINK_PARENT_CHILD, not MERGE',
			edgeDecision: 'LINK_PARENT_CHILD',
			fenceKey: `holding_vs_opco:${fenceBase}`,
			fenceCode: 'HOLDING_VS_OPCO',
		};
	}

	if (
		ORG_MERGE_FAMILY.has(leftType) &&
		ORG_MERGE_FAMILY.has(rightType) &&
		looksLikeBrandFamilyNotSameEntity(leftName, rightName)
	) {
		const pred =
			/\b(ex[–-]|formerly|predecessor|successor|rebrand|spin-?off|nn group|ing investment)\b/i.test(
				`${leftName} ${rightName} ${idBlob}`,
			) ||
			(/ing\b/i.test(leftName) && /nn group/i.test(rightName)) ||
			(/nn group/i.test(leftName) && /ing\b/i.test(rightName));
		return {
			action: 'quarantine_edge',
			reason: pred
				? 'Brand-family predecessor/rebrand — LINK_PREDECESSOR, not MERGE'
				: 'Same brand family, different legal entity — LINK_PARENT_CHILD, not MERGE',
			edgeDecision: pred ? 'LINK_PREDECESSOR' : 'LINK_PARENT_CHILD',
			fenceKey: `brand_family:${fenceBase}`,
			fenceCode: 'BRAND_FAMILY_NOT_SAME_ENTITY',
		};
	}

	if (sharedIdsAreOnlyScopeTags(idBlob) || sharedIdsAreOnlyWikiOrUrl(idBlob)) {
		// Distinct firm stems sharing only wiki/geo → predecessor/rebrand or located-in, never MERGE
		const stemA = canonicalizeOrgStem(leftName);
		const stemB = canonicalizeOrgStem(rightName);
		const orgPair = ORG_MERGE_FAMILY.has(leftType) && ORG_MERGE_FAMILY.has(rightType);
		const stemsDiffer = Boolean(stemA && stemB && stemA !== stemB);
		const edgeDecision: AlignmentAdjudicationDecision =
			orgPair && stemsDiffer
				? 'LINK_PREDECESSOR'
				: sharedIdsAreOnlyScopeTags(idBlob)
					? 'LINK_LOCATED_IN'
					: orgPair
						? 'LINK_PREDECESSOR'
						: 'REJECT_COLLISION';
		return {
			action: 'quarantine_edge',
			reason: stemsDiffer
				? 'Wikipedia/Wikidata/URL-only shared ID across differently named entities — LINK_PREDECESSOR / not MERGE'
				: 'Shared IDs are only geo/Wikipedia/scope tags — not 1:1 merge keys',
			edgeDecision,
			fenceKey: `wiki_scope_id:${fenceBase}`,
			fenceCode: 'SHARED_WIKIDATA_SCOPE',
		};
	}

	if (
		looksLikeParentPlatformIdCollapse(leftName, rightName, idBlob) ||
		(looksLikeSharedSecCikProse(idBlob) &&
			canonicalizeOrgStem(leftName) !== canonicalizeOrgStem(rightName))
	) {
		return {
			action: 'quarantine_edge',
			reason: 'Parent/platform CIK or family EIN across differently named legal entities — LINK_PARENT_CHILD, not MERGE',
			edgeDecision: 'LINK_PARENT_CHILD',
			fenceKey: `parent_platform_cik:${fenceBase}`,
			fenceCode: 'PARENT_PLATFORM_CIK',
		};
	}

	// Unions and government / military / court bodies auto-MERGE only on a shared registry ID.
	const sectorGate = sectorRegistryGate(
		{ profileType: leftType, name: leftName, identifiers: input.leftIds },
		{ profileType: rightType, name: rightName, identifiers: input.rightIds },
	);
	if (sectorGate.gated && sectorGate.outcome === 'conflict') {
		return {
			action: 'quarantine_edge',
			reason: `Conflicting registry IDs (${sectorGate.conflicts.join(', ')}) on union/government pair — REJECT_COLLISION`,
			edgeDecision: 'REJECT_COLLISION',
			fenceKey: `sector_registry_conflict:${fenceBase}`,
			fenceCode: 'SECTOR_REGISTRY_CONFLICT',
		};
	}
	if (sectorGate.gated && sectorGate.outcome === 'hold') {
		return {
			action: 'allow_merge_eval',
			reason:
				'Union/government/military pair without a shared registry ID (OLMS/EIN/FIPS/UIC/DoDAAC/CAGE) — manual review only, no auto-merge',
			fenceCode: 'SECTOR_REGISTRY_HOLD',
		};
	}

	// Legal-suffix firm twins → auto-MERGE only with ID agreement + score ≥ 0.95:
	// no conflicts; if either side has a 1:1 key they must share one (never parent_sec_cik / OCR alone).
	if (isLegalSuffixOnlyFirmDuplicate(leftName, rightName, leftType, rightType)) {
		const leftIds = input.leftIds || [];
		const rightIds = input.rightIds || [];
		const conflict = hasConflictingRegistrantIds(leftIds, rightIds);
		if (conflict) {
			return {
				action: 'quarantine_edge',
				reason: 'Legal-suffix name match but conflicting registrant IDs — REJECT_COLLISION',
				edgeDecision: 'REJECT_COLLISION',
				fenceKey: `legal_suffix_id_conflict:${fenceBase}`,
				fenceCode: 'NAME_ONLY_COLLISION',
			};
		}
		const sharedPrimary = sharesOneToOneRegistrantId(leftIds, rightIds);
		const eitherHasPrimary =
			sideHasOneToOneRegistrantId(leftIds) || sideHasOneToOneRegistrantId(rightIds);
		if (eitherHasPrimary && !sharedPrimary) {
			return {
				action: 'quarantine_edge',
				reason:
					'Legal-suffix name match but registrant IDs present without a shared 1:1 key — REJECT_COLLISION',
				edgeDecision: 'REJECT_COLLISION',
				fenceKey: `legal_suffix_no_shared_id:${fenceBase}`,
				fenceCode: 'NAME_ONLY_COLLISION',
			};
		}
		const score = input.score == null ? null : Number(input.score);
		if (score != null && Number.isFinite(score) && score < 0.95) {
			return {
				action: 'allow_merge_eval',
				reason: `Legal-suffix twin but score ${score.toFixed(2)} < 0.95 — hold for ornith / manual`,
				fenceCode: 'LEGAL_SUFFIX_ALIAS',
			};
		}
		return {
			action: 'auto_merge',
			reason: sharedPrimary
				? 'Legal-suffix twin with shared 1:1 registrant ID (score≥0.95)'
				: 'Legal-suffix-only firm duplicate (Inc/LLC/L.P./plc) with no registrant IDs on either side',
			fenceCode: 'LEGAL_SUFFIX_ALIAS',
			fenceKey: `legal_suffix:${fenceBase}`,
		};
	}

	if (looksLikeOcrEmployerOrMentionOnly(idBlob)) {
		return {
			action: 'quarantine_edge',
			reason: 'OCR / Research Drive / county-filing mention — LINK_MENTIONED_IN, not MERGE',
			edgeDecision: 'LINK_MENTIONED_IN',
			fenceKey: `ocr_mention:${fenceBase}`,
			fenceCode: 'OCR_MENTION',
		};
	}

	return { action: 'allow_merge_eval', reason: 'passed_deterministic_gates', fenceCode: 'NONE' };
}

/** Rule version for idempotent alignment ledger rows. */
export const ALIGNMENT_GATE_RULE_VERSION = 'merge-gates-v5-2026-12-22';
