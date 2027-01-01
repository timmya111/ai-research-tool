import crypto from 'node:crypto';
import type { ActorProfileType, ProfileType } from '@/lib/research/profiles/types';

export function normalizeText(input: string): string {
	return String(input || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/['’`]/g, '')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

/**
 * True when an alias is just the profile's canonical name after case/punctuation
 * normalization (e.g. "David O. Beal" on person:david-o-beal). Those rows are
 * redundant with `profiles.name` / `normalized_name` and must not be stored or shown.
 * Identifier-style kinds (slug / crd / ticker) are exempt.
 */
export function isSelfCanonicalAlias(input: {
	alias?: string | null;
	normalizedAlias?: string | null;
	aliasKind?: string | null;
	canonicalName?: string | null;
	normalizedCanonicalName?: string | null;
}): boolean {
	const kind = String(input.aliasKind || 'name').trim().toLowerCase();
	// Clerk / recorder index forms may normalize equal to the canonical name but must
	// stay visible for deed auto-match (ALL-CAPS firms, inverted persons).
	if (
		kind === 'slug' ||
		kind === 'crd' ||
		kind === 'ticker' ||
		kind === 'recorder_variant' ||
		kind === 'deed_party' ||
		kind === 'source_roll_header'
	) {
		return false;
	}
	const aliasNorm =
		(input.normalizedAlias != null && String(input.normalizedAlias).trim()) ||
		normalizeText(String(input.alias || ''));
	if (!aliasNorm || aliasNorm.length < 2) return false;
	const canonNorms = new Set<string>();
	const stored = String(input.normalizedCanonicalName || '').trim();
	if (stored) canonNorms.add(stored);
	const fromName = normalizeText(String(input.canonicalName || ''));
	if (fromName) canonNorms.add(fromName);
	return canonNorms.has(aliasNorm);
}

export function slugifyPart(input: string, maxLen = 84): string {
	const s = normalizeText(input).replace(/\s+/g, '-');
	if (!s) return 'unknown';
	if (s.length <= maxLen) return s;
	const hash = crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
	return `${s.slice(0, maxLen - 9)}-${hash}`;
}

/**
 * Split `Name (ShortAlias)` into canonical display name + short alias before slug/name
 * indexing. Handles acronyms (`FEMA`) and covered short brands (`Fitch Ratings (Fitch)`).
 * Skips year/lifespan/date parentheticals and long clarifications.
 */
export function splitTrailingShortAliasParenthetical(
	name: string,
): { canonical: string; alias: string } | null {
	const raw = String(name || '').trim();
	const m = raw.match(/^(.{2,}?)\s*\(([^)]+)\)\s*$/);
	if (!m) return null;
	const canonical = m[1]!.trim();
	const alias = m[2]!.trim();
	if (canonical.length < 2 || alias.length < 1) return null;
	// Year / lifespan / circa / founded markers stay on the display name.
	if (/^\d{3,4}(\s*[–—\-]\s*\d{0,4})?$/.test(alias)) return null;
	if (/^(?:c\.?\s*)?\d{3,4}\b/i.test(alias)) return null;
	if (/\b(?:born|died|b\.|d\.|est\.?|founded|fl\.|circa)\b/i.test(alias)) return null;
	if (/^\d{4}\s*[–—\-]\s*(?:present|now|current)?$/i.test(alias)) return null;

	const aliasNorm = normalizeText(alias);
	const canonNorm = normalizeText(canonical);
	if (!aliasNorm || !canonNorm) return null;
	if (aliasNorm.length >= canonNorm.length) return null;

	const aliasTokens = aliasNorm.split(/\s+/).filter(Boolean);
	if (aliasTokens.length === 0 || aliasTokens.length > 4) return null;

	const isAcronym = /^[A-Z][A-Z0-9&./\s-]{0,22}$/.test(alias);
	if (!isAcronym) {
		// Short brand / nickname: every alias token must appear as a canonical token
		// (e.g. "Fitch" ⊂ "Fitch Ratings"). Reject unrelated clarifiers like "(China)".
		const canonTokens = new Set(canonNorm.split(/\s+/).filter(Boolean));
		const covered = aliasTokens.every((t) => canonTokens.has(t));
		if (!covered) return null;
	}
	return { canonical, alias };
}

/** Name used for slug generation after stripping trailing short-alias parentheticals. */
/**
 * Professional / certification suffixes that must never live in person display
 * names or slugs (CSPO, PMC-I, Ph.D., MBA, PMP, …). Put them on
 * `metadata.credentials` instead.
 */
const PERSON_CREDENTIAL_TOKEN_RE =
	/^(?:cspo|csm|csp|cspo-?i|pmc-?i|pmc|pmp|pmi-?acp|cfa|cpa|cfp|cissp|ccna|ccnp|ccie|aws|azure|gcp|safe|phr|sphr|shrm-?cp|shrm-?scp|leed(?:-?ap)?|pe|ra|aia|esq\.?|phd|ph\.?d\.?|dphil|d\.?phil\.?|mba|m\.?b\.?a\.?|ms|m\.?s\.?|ma|m\.?a\.?|msc|m\.?sc\.?|meng|m\.?eng\.?|med|m\.?ed\.?|jd|j\.?d\.?|llm|ll\.?m\.?|md|m\.?d\.?|do|d\.?o\.?|rn|np|pa-?c|dds|dmd|od|pharm\.?d\.?|cma|cia|cfe|frm|caia|cqf)$/i;

/**
 * Strip trailing credential / certification tokens from a person name.
 * "Tiny Freeman, CSPO, PMC-I" → { name: "Tiny Freeman", credentials: ["CSPO","PMC-I"] }
 */
export function stripPersonCredentialSuffixes(raw: string): { name: string; credentials: string[] } {
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return { name: '', credentials: [] };
	const credentials: string[] = [];
	// Peel trailing ", CRED" / "; CRED" / " CRED" tokens from the end.
	for (let i = 0; i < 8; i++) {
		const m = s.match(/^(.*?)(?:[,;|/]+|\s+)([A-Za-z][A-Za-z0-9.+-]{1,24})\s*$/);
		if (!m) break;
		const head = String(m[1] || '').trim();
		const tok = String(m[2] || '').trim();
		if (!head || head.split(/\s+/).filter(Boolean).length < 2) break;
		if (!PERSON_CREDENTIAL_TOKEN_RE.test(tok.replace(/\./g, ''))) break;
		credentials.unshift(tok.toUpperCase().replace(/\s+/g, ''));
		s = head.replace(/[,;|/]+$/g, '').trim();
	}
	// Also strip trailing parenthetical credential lists: "Jane Doe (CSPO, PMP)"
	s = s
		.replace(/\(([^)]+)\)\s*$/g, (_w, inner: string) => {
			const parts = String(inner || '')
				.split(/[,;/|]+/)
				.map((p) => p.trim())
				.filter(Boolean);
			if (parts.length && parts.every((p) => PERSON_CREDENTIAL_TOKEN_RE.test(p.replace(/\./g, '')))) {
				for (const p of parts) credentials.unshift(p.toUpperCase().replace(/\s+/g, ''));
				return '';
			}
			return _w;
		})
		.replace(/\s+/g, ' ')
		.trim();
	return { name: s, credentials: [...new Set(credentials)] };
}

export function nameForProfileSlug(nameOrSlug: string): string {
	const raw = String(nameOrSlug || '').trim();
	const split = splitTrailingShortAliasParenthetical(raw);
	const base = split?.canonical || raw;
	return stripPersonCredentialSuffixes(base).name || base;
}

export function makeProfileSlug(profileType: ProfileType, nameOrSlug: string): string {
	const raw = String(nameOrSlug || '').trim();
	if (raw.startsWith(`${profileType}:`)) {
		const bare = raw.slice(profileType.length + 1);
		const forSlug =
			profileType === 'person' ? stripPersonCredentialSuffixes(nameForProfileSlug(bare)).name : nameForProfileSlug(bare);
		return `${profileType}:${slugifyPart(forSlug)}`;
	}
	const forSlug =
		profileType === 'person' ? stripPersonCredentialSuffixes(nameForProfileSlug(raw)).name : nameForProfileSlug(raw);
	return `${profileType}:${slugifyPart(forSlug)}`;
}

export function sha256Key(parts: Array<string | number | null | undefined>): string {
	const joined = parts.map((p) => String(p ?? '').trim()).join('|');
	return crypto.createHash('sha256').update(joined, 'utf8').digest('hex').slice(0, 32);
}

/**
 * Strip common corporate / institutional suffixes for secondary alias matching.
 */
export function stripLegalSuffixes(name: string): string {
	const norm = normalizeText(name);
	return norm
		.replace(
			/\b(inc|incorporated|llc|l l c|lp|l p|llp|corp|corporation|co|company|ltd|limited|plc|holdings|group|technologies|tech|financial|partners|international|global)\b/g,
			' ',
		)
		.replace(/\s+/g, ' ')
		.trim();
}

/** Terminal legal-entity suffixes only (Inc./LLC/L.P./…); identity words like "Holdings" stay. */
export const CORPORATE_LEGAL_ENTITY_SUFFIXES = [
	'limited liability company',
	'limited liability partnership',
	'l l c',
	'l l p',
	'l p',
	'incorporated',
	'corporation',
	'company',
	'limited',
	'inc',
	'corp',
	'llc',
	'llp',
	'ltd',
	'plc',
	'co',
	'lp',
] as const;

/** Normalize only terminal legal forms; retain identity-bearing words like "Holdings". */
export function normalizeCorporateLegalName(name: string): string {
	const tokens = normalizeText(name).split(/\s+/).filter(Boolean);
	let changed = true;
	while (changed && tokens.length > 1) {
		changed = false;
		for (const suffix of CORPORATE_LEGAL_ENTITY_SUFFIXES) {
			const parts = suffix.split(' ');
			if (parts.length > tokens.length) continue;
			const start = tokens.length - parts.length;
			if (!parts.every((part, index) => tokens[start + index] === part)) continue;
			tokens.splice(start, parts.length);
			changed = true;
			break;
		}
	}
	return tokens.join(' ');
}

/**
 * True when two firm names share the same corporate base after stripping terminal
 * legal-entity suffixes (Inc. / LLC / L.P. / Ltd. / Corp. / …) but are not the same
 * normalized string — e.g. "B. Riley Securities Holdings, Inc." vs "... LLC".
 */
export function differsOnlyByLegalEntitySuffix(a: string, b: string): boolean {
	const aNorm = normalizeText(a);
	const bNorm = normalizeText(b);
	if (!aNorm || !bNorm || aNorm === bNorm) return false;
	const aBase = normalizeCorporateLegalName(a);
	const bBase = normalizeCorporateLegalName(b);
	return Boolean(aBase) && aBase === bBase;
}

/**
 * Extra segments that mark a distinct OpCo / country subsidiary rather than a
 * trading-name alias of the parent brand (e.g. "Maybank Finance", "Maybank Indonesia").
 * Do not collapse these onto the parent via addAlias / same_entity merge.
 */
const BRAND_SUBSIDIARY_SEGMENT_RE =
	/\b(?:finance|multifinance|indonesia|securities|leasing|insurance|assurance|factoring|asset\s+management|investment\s+bank|investment|capital|holdings|ibg|bank\s+indonesia|technologies|technology|ops|operations|services|international|ventures|wireless|semiconductor|semiconductors)\b/i;

/**
 * True when `aliasCandidate` looks like `<Brand> <SubsidiarySegment…>` of `baseName`
 * (or of a short trading name), e.g. base "Maybank" + alias "Maybank Finance",
 * or base "Qualcomm Incorporated" + alias "Qualcomm Technologies Inc.".
 * Used to keep Brand Finance / Brand Technologies cards as separate firms.
 */
export function looksLikeBrandSubsidiaryAlias(
	baseName: string,
	aliasCandidate: string,
): boolean {
	const pairs: Array<[string, string]> = [
		[normalizeText(baseName), normalizeText(aliasCandidate)],
		[normalizeCorporateLegalName(baseName), normalizeCorporateLegalName(aliasCandidate)],
	];
	for (const [base, alias] of pairs) {
		if (!base || !alias || alias === base) continue;
		if (!(alias === base || alias.startsWith(`${base} `))) continue;
		const rest = alias.slice(base.length).trim();
		if (!rest) continue;
		if (BRAND_SUBSIDIARY_SEGMENT_RE.test(rest)) return true;
	}
	return false;
}

const SEC_JURISDICTION_SUFFIXES = new Set([
	'AK',
	'AL',
	'AR',
	'AS',
	'AZ',
	'CA',
	'CO',
	'CT',
	'DC',
	'DE',
	'FL',
	'GA',
	'GU',
	'HI',
	'IA',
	'ID',
	'IL',
	'IN',
	'KS',
	'KY',
	'LA',
	'MA',
	'MD',
	'ME',
	'MI',
	'MN',
	'MO',
	'MP',
	'MS',
	'MT',
	'NC',
	'ND',
	'NE',
	'NH',
	'NJ',
	'NM',
	'NV',
	'NY',
	'OH',
	'OK',
	'OR',
	'PA',
	'PR',
	'RI',
	'SC',
	'SD',
	'TN',
	'TX',
	'UT',
	'VA',
	'VI',
	'VT',
	'WA',
	'WI',
	'WV',
	'WY',
]);

/** Strip SEC's trailing incorporation jurisdiction marker (e.g. "Wells Fargo & Company/MN"). */
export function stripSecJurisdictionSuffix(name: string): string {
	const raw = String(name || '').trim();
	const match = raw.match(/\/\s*([A-Z]{2})\s*$/i);
	if (!match || !SEC_JURISDICTION_SUFFIXES.has(match[1]!.toUpperCase())) return raw;
	return raw.slice(0, match.index).trim();
}

export function normalizeSecIssuerName(name: string): string {
	return normalizeCorporateLegalName(stripSecJurisdictionSuffix(name));
}

const MEDICAL_HOSPITAL_RE =
	/\b(hospital|medical\s+center|medical\s+centre|health\s+system|healthcare\s+system|health\s+center|health\s+centre|infirmary|clinic\b|mayo\s+clinic|cleveland\s+clinic|va\s+medical|children'?s\s+hospital|general\s+hospital|memorial\s+hospital|regional\s+medical|surgical\s+center|trauma\s+center|cancer\s+center|maternity\s+hospital|psychiatric\s+(?:hospital|center|centre|institute|clinic|facility)|behavioral\s+health\s+(?:hospital|center|centre|system)|asylum|sanitarium|sanatorium|neuropsychiatric|mental\s+health\s+(?:hospital|center|centre|institute|facility|authority))\b/i;

/** Adult / juvenile corrections + residential youth homes (not NID dams co-named with prisons). */
const CORRECTIONAL_YOUTH_FACILITY_RE =
	/\b(?:state\s+prison|federal\s+prison|federal\s+correctional|correctional\s+(?:facility|institution|center|centre)|penitentiary|county\s+jail|city\s+jail|parish\s+jail|detention\s+(?:center|centre|facility|home)|juvenile\s+(?:detention|justice|facility|center|centre|hall)|youth\s+(?:detention|facility|center|centre|home|ranch)|boys?\s+town|girls?\s+(?:and\s+)?boys?\s+town|orphanage|children'?s\s+home|residential\s+(?:treatment|youth|care)\s+(?:center|centre|facility|home)|reformatory|training\s+school\s+for\s+(?:boys|girls))\b/i;

/** Built-work tokens that co-occur with prison names on NID / HIFLD dams — stay structure. */
const FACILITY_BUILTWORK_EXCLUDE_RE =
	/\b(?:dam|dike|levee|spillway|reservoir|lake|bridge|lock|canal|tower|tunnel|pipeline|water\s+suppl)\b/i;

export type FacilityType =
	| 'general_hospital'
	| 'psychiatric_hospital'
	| 'mental_health_residential'
	| 'juvenile_detention'
	| 'youth_home_boys_town'
	| 'adult_prison'
	| 'county_jail'
	| 'historic_asylum_orphanage';

export type FacilityOwnershipClass =
	| 'nonprofit'
	| 'for_profit'
	| 'state'
	| 'county'
	| 'municipal'
	| 'federal'
	| 'religious_affiliated'
	| 'unknown';

/**
 * Physical institutional facilities for the medical_hospital lane:
 * hospitals, psych/MH, juvenile detention, boys towns / youth homes, adult prisons/jails.
 * Excludes dams/bridges that merely mention a prison campus.
 */
export function looksLikeInstitutionalFacility(name: string): boolean {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return false;
	if (FACILITY_BUILTWORK_EXCLUDE_RE.test(s) && !MEDICAL_HOSPITAL_RE.test(s)) return false;
	if (MEDICAL_HOSPITAL_RE.test(s) && !/\bhospitality\b/i.test(s)) return true;
	if (CORRECTIONAL_YOUTH_FACILITY_RE.test(s)) return true;
	return false;
}

/** Classify facility_type for medical_hospital:* metadata (routing only). */
export function classifyFacilityType(name: string): FacilityType | null {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s || !looksLikeInstitutionalFacility(s)) return null;
	if (
		/\b(?:orphanage|children'?s\s+home|historic\s+asylum|lunatic\s+asylum|state\s+hospital)\b/i.test(s) &&
		/\b(?:historic|former|closed|demolished|19\d{2}|18\d{2})\b/i.test(s)
	) {
		return 'historic_asylum_orphanage';
	}
	if (/\b(?:orphanage|children'?s\s+home|boys?\s+town|girls?\s+(?:and\s+)?boys?\s+town|youth\s+(?:home|ranch)|residential\s+(?:treatment|youth|care))\b/i.test(s)) {
		return 'youth_home_boys_town';
	}
	if (/\b(?:juvenile|youth\s+detention|detention\s+home)\b/i.test(s)) return 'juvenile_detention';
	if (/\b(?:county\s+jail|city\s+jail|parish\s+jail)\b/i.test(s)) return 'county_jail';
	if (
		/\b(?:state\s+prison|federal\s+prison|federal\s+correctional|correctional\s+(?:facility|institution|center|centre)|penitentiary|reformatory)\b/i.test(
			s,
		)
	) {
		return 'adult_prison';
	}
	if (
		/\b(?:psychiatric|neuropsychiatric|behavioral\s+health\s+hospital|inpatient\s+psychiatric|ipf)\b/i.test(s)
	) {
		return 'psychiatric_hospital';
	}
	if (
		/\b(?:mental\s+health|behavioral\s+health|residential\s+treatment|psychiatric\s+(?:center|centre|institute|clinic|facility)|asylum|sanitarium|sanatorium)\b/i.test(
			s,
		)
	) {
		return 'mental_health_residential';
	}
	if (/\b(?:asylum|orphanage)\b/i.test(s)) return 'historic_asylum_orphanage';
	if (MEDICAL_HOSPITAL_RE.test(s)) return 'general_hospital';
	return null;
}

/** Heuristic ownership_class from name cues (CMS POS / DOC / BOP still authoritative). */
export function classifyFacilityOwnershipClass(name: string): FacilityOwnershipClass {
	const s = String(name || '');
	if (/\b(?:va\b|veterans\s+affairs|federal\s+(?:prison|correctional|medical)|bureau\s+of\s+prisons|\bbop\b|fci\b|usp\b)\b/i.test(s)) {
		return 'federal';
	}
	if (/\b(?:county\s+(?:jail|hospital|medical)|parish\s+jail)\b/i.test(s)) return 'county';
	if (/\b(?:city\s+(?:jail|hospital)|municipal)\b/i.test(s)) return 'municipal';
	if (
		/\b(?:state\s+(?:prison|hospital|penitentiary|correctional)|department\s+of\s+corrections|\btdcj\b|\bdoc\b)\b/i.test(
			s,
		)
	) {
		return 'state';
	}
	if (
		/\b(?:baptist|methodist|presbyterian|catholic|adventist|jewish|lutheran|episcopal|saint\s+|st\.\s+)\b/i.test(s) &&
		/\b(?:hospital|medical|clinic|health|home|boys?\s+town)\b/i.test(s)
	) {
		return 'religious_affiliated';
	}
	if (
		/\b(?:\bhca\b|tenet|community\s+health\s+systems|universal\s+health|corecivic|geo\s+group)\b/i.test(s)
	) {
		return 'for_profit';
	}
	if (/\b(?:foundation|non[- ]?profit|charity|boys?\s+town)\b/i.test(s)) return 'nonprofit';
	return 'unknown';
}

/** Refuse firm:* mint for physical facilities — reclassify to medical_hospital. */
export function shouldRefuseFirmForInstitutionalFacility(name: string): boolean {
	return looksLikeInstitutionalFacility(name);
}

/**
 * Refuse structure:* mint for institutional facilities (hospital/prison/jail/youth home).
 * Keep NID dams / bridges that mention a prison campus as structure.
 */
export function shouldRefuseStructureForInstitutionalFacility(name: string): boolean {
	return looksLikeInstitutionalFacility(name);
}

/** CMS CCN: 6 alphanumeric characters (hospital / IPF). */
export function normalizeCmsCcn(raw: string | null | undefined): string | null {
	const s = String(raw || '')
		.trim()
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, '');
	if (s.length !== 6) return null;
	return s;
}

/** NPPES NPI: exactly 10 digits. */
export function normalizeNpi(raw: string | null | undefined): string | null {
	const digits = String(raw || '').replace(/\D/g, '');
	if (digits.length !== 10) return null;
	return digits;
}

export type AgencyType =
	| 'executive_dept'
	| 'regulatory_authority'
	| 'legislature_council'
	| 'judiciary_court'
	| 'military_branch_command'
	| 'public_health_agency'
	| 'food_agriculture_agency'
	| 'local_special_district'
	| 'intergovernmental_body';

export type AgencyJurisdictionLevel =
	| 'supranational'
	| 'federal'
	| 'state_province'
	| 'county'
	| 'municipal'
	| 'tribal_sovereign';

/** Physical installations / assets — not government:* statutory bodies. */
const PHYSICAL_GOV_ASSET_RE =
	/\b(?:fort\s+[a-z]|camp\s+[a-z]|air\s+force\s+base|\bafb\b|naval\s+(?:base|station|air\s+station)|marine\s+corps\s+base|army\s+depot|naval\s+shipyard|arsenal|proving\s+ground|missile\s+range|quarantine\s+station|va\s+medical\s+center|veterans\s+(?:affairs\s+)?medical\s+center|coast\s+guard\s+station)\b/i;

/** Defense primes / contractors — firm:*, never government:*. */
const DEFENSE_CONTRACTOR_RE =
	/\b(?:lockheed\s+martin|raytheon|rtx\b|boeing|northrop\s+grumman|general\s+dynamics|l3harris|bae\s+systems|leidos|caci|saic\b|huntington\s+ingalls|textron|mcdonnell\s+douglas|pratt\s*&\s*whitney|collins\s+aerospace|booz\s+allen|palantir|anduril|space\s*x|spacex)\b/i;

/**
 * Statutory government / public-authority body (cabinet dept, regulator, military
 * branch/command, public-health/food agency, special district, IGO).
 * Excludes physical bases/labs/hospitals and named defense contractors.
 */
export function looksLikeGovernmentAgency(name: string): boolean {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return false;
	if (looksLikePhysicalGovAsset(s)) return false;
	if (looksLikeDefenseContractor(s)) return false;
	if (looksLikeInstitutionalFacility(s) && !/\b(?:department|agency|administration|commission|authority|bureau|ministry|corps|command|guard)\b/i.test(s)) {
		// VA Medical Center etc. — facility lane, not agency
		return false;
	}
	if (US_GOVERNMENT_RE.test(s) || FOREIGN_GOV_RE.test(s)) return true;
	// IGOs / public-health authorities often also match nonprofit cues — keep them government.
	if (
		/\b(?:world\s+health\s+organization|\bwho\b|efsa\b|european\s+food\s+safety|codex\s+alimentarius|world\s+bank|\bimf\b|oecd\b|united\s+nations|\bun\b|nato\b|african\s+union)\b/i.test(
			s,
		)
	) {
		return true;
	}
	if (
		/\b(?:legislative\s+assembly|national\s+assembly|house\s+of\s+(?:commons|lords|representatives)|provincial\s+parliament)\b/i.test(
			s,
		)
	) {
		return true;
	}
	if (
		/\b(?:port\s+authority|turnpike\s+(?:authority|commission)|public\s+utility\s+commission|water\s+(?:district|authority|commission)|appraisal\s+district|housing\s+authority|transit\s+authority|power\s+(?:authority|pool)|regional\s+transmission|independent\s+system\s+operator|\biso\b|central\s+bank|federal\s+reserve|self[- ]regulatory|financial\s+industry\s+regulatory)\b/i.test(
			s,
		)
	) {
		return true;
	}
	return false;
}

/** Forts, AFBs, arsenals, quarantine stations, VA campuses — structure/facility, not agency. */
export function looksLikePhysicalGovAsset(name: string): boolean {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return false;
	// "Department of the Army" is an agency; "Fort Bragg" is an asset.
	if (/\b(?:department|agency|administration|ministry|bureau|commission|authority|corps\s+of\s+engineers)\b/i.test(s) && !PHYSICAL_GOV_ASSET_RE.test(s)) {
		return false;
	}
	return PHYSICAL_GOV_ASSET_RE.test(s);
}

export function looksLikeDefenseContractor(name: string): boolean {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return false;
	if (DEFENSE_CONTRACTOR_RE.test(s)) return true;
	// Generic contractor cue + corp suffix without statutory agency words
	if (
		/\b(?:defense|aerospace|weapons|munitions)\b/i.test(s) &&
		/\b(?:llc|inc\.?|corp\.?|ltd\.?|plc|gmbh|company|systems|solutions|technologies)\b/i.test(s) &&
		!/\b(?:department|agency|administration|ministry|bureau|commission|authority|command|corps)\b/i.test(s)
	) {
		return true;
	}
	return false;
}

/** Classify agency_type for government:* metadata. */
export function classifyAgencyType(name: string): AgencyType | null {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s || looksLikePhysicalGovAsset(s) || looksLikeDefenseContractor(s)) return null;
	if (
		/\b(?:supreme\s+court|court\s+of\s+appeals|district\s+court|circuit\s+court|tribunal|judiciary)\b/i.test(s)
	) {
		return 'judiciary_court';
	}
	if (
		/\b(?:senate|congress|house\s+of\s+representatives|parliament|national\s+assembly|legislative\s+assembly|city\s+council|county\s+commission)\b/i.test(
			s,
		)
	) {
		return 'legislature_council';
	}
	if (
		/\b(?:army|navy|air\s+force|space\s+force|marines|marine\s+corps|coast\s+guard|national\s+guard|spacecom|northcom|centcom|indopacom|eucom|africom|southcom|cybercom|socom|command|fleet|division|brigade|battalion|regiment|wing\b|squadron)\b/i.test(
			s,
		) &&
		!looksLikePhysicalGovAsset(s)
	) {
		return 'military_branch_command';
	}
	if (
		/\b(?:cdc|centers\s+for\s+disease|nih\b|national\s+institutes\s+of\s+health|fda\b|food\s+and\s+drug|cms\b|centers\s+for\s+medicare|public\s+health|department\s+of\s+health|health\s+and\s+human\s+services|\bhhs\b|who\b|world\s+health)\b/i.test(
			s,
		)
	) {
		return 'public_health_agency';
	}
	if (
		/\b(?:usda|department\s+of\s+agriculture|fsis|aphis|nrcs|food\s+safety|agriculture|efsa|codex)\b/i.test(s)
	) {
		return 'food_agriculture_agency';
	}
	if (
		/\b(?:commission|authority|board\s+of|regulatory|securities\s+and\s+exchange|\bsec\b|fcc\b|ftc\b|cftc|epa\b|environmental\s+protection|utility\s+commission|finra|self[- ]regulatory)\b/i.test(
			s,
		)
	) {
		return 'regulatory_authority';
	}
	if (
		/\b(?:united\s+nations|\bun\b|european\s+union|\beu\b|nato\b|who\b|world\s+bank|imf\b|oecd|intergovernmental|african\s+union)\b/i.test(
			s,
		)
	) {
		return 'intergovernmental_body';
	}
	if (
		/\b(?:water\s+district|appraisal\s+district|housing\s+authority|port\s+authority|turnpike|transit\s+authority|school\s+board|municipal\s+utility|special\s+district)\b/i.test(
			s,
		)
	) {
		return 'local_special_district';
	}
	if (/\b(?:department|ministry|cabinet|executive\s+office|white\s+house|governor'?s?\s+office)\b/i.test(s)) {
		return 'executive_dept';
	}
	if (looksLikeGovernmentAgency(s)) return 'executive_dept';
	return null;
}

export function classifyAgencyJurisdictionLevel(name: string): AgencyJurisdictionLevel {
	const s = String(name || '');
	if (
		/\b(?:united\s+nations|\bun\b|european\s+union|\beu\b|nato\b|world\s+health\s+organization|\bwho\b|world\s+bank|\bimf\b|oecd|african\s+union|supranational|efsa\b|codex)\b/i.test(
			s,
		)
	) {
		return 'supranational';
	}
	if (/\b(?:tribal|nation\s+of\s+the|indian\s+nation|pueblo\s+of|band\s+of\s+[a-z]+)\b/i.test(s)) {
		return 'tribal_sovereign';
	}
	if (
		/\b(?:u\.?s\.?|united\s+states|federal\s+(?:bureau|agency|commission|administration|reserve|department)|department\s+of\s+(?:defense|justice|state|treasury|energy|interior|agriculture|commerce|labor|transportation|education|veterans|homeland)|white\s+house|congress|senate|pentagon|\bdod\b|\bdhs\b|\bdoj\b|\bepa\b|\bfda\b|\bcdc\b|\bsec\b|\bnasa\b)\b/i.test(
			s,
		)
	) {
		return 'federal';
	}
	if (/\b(?:county|parish)\b/i.test(s)) return 'county';
	if (/\b(?:city\s+of|municipal|town\s+of|village\s+of|borough)\b/i.test(s)) return 'municipal';
	if (
		/\b(?:state\s+of|commonwealth\s+of|province|provincial|department\s+of\s+(?:texas|oklahoma|california)|texas\s+(?:department|commission|agency)|oklahoma\s+(?:department|commission)|government\s+of|legislative\s+assembly\s+of|(?:ontario|quebec|alberta|manitoba|saskatchewan|british\s+columbia|nova\s+scotia|new\s+brunswick|newfoundland|prince\s+edward)\b)\b/i.test(
			s,
		)
	) {
		return 'state_province';
	}
	if (US_GOVERNMENT_RE.test(s) && !/\b(?:state|county|city|municipal)\b/i.test(s)) return 'federal';
	if (FOREIGN_GOV_RE.test(s) || /\b(?:legislative\s+assembly|ministry\s+of|government\s+of)\b/i.test(s)) {
		return 'state_province';
	}
	return 'federal';
}

/** Refuse government:* mint for physical assets — reclassify to structure/facility. */
export function shouldRefuseGovernmentForPhysicalAsset(name: string): boolean {
	return looksLikePhysicalGovAsset(name) || (looksLikeInstitutionalFacility(name) && !looksLikeGovernmentAgency(name));
}

/** Refuse government:* mint for defense contractors — reclassify to firm. */
export function shouldRefuseGovernmentForContractor(name: string): boolean {
	return looksLikeDefenseContractor(name);
}

/** FIPS: 2-digit state, 5-digit county, or 7+ place — digits only. */
export function normalizeFipsCode(raw: string | null | undefined): string | null {
	const digits = String(raw || '').replace(/\D/g, '');
	if (![2, 5, 7, 10].includes(digits.length)) return null;
	return digits;
}

/** SAM.gov UEI: 12 alphanumeric. */
export function normalizeSamUei(raw: string | null | undefined): string | null {
	const s = String(raw || '')
		.trim()
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, '');
	if (s.length !== 12) return null;
	return s;
}

/** CAGE code: 5 alphanumeric. */
export function normalizeCageCode(raw: string | null | undefined): string | null {
	const s = String(raw || '')
		.trim()
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, '');
	if (s.length !== 5) return null;
	return s;
}

/** ISO 3166-1 alpha-2 or 3166-2 (e.g. US, US-TX). */
export function normalizeIso3166(raw: string | null | undefined): string | null {
	const s = String(raw || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, '');
	if (/^[A-Z]{2}$/.test(s)) return s;
	if (/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(s)) return s;
	return null;
}

const EDUCATION_RE =
	/\b(universit[a-z]*|universidade|universidad|université|college|polytechnic|politecnico|mit\b|caltech|eth\s+zurich|itmo|sorbonne|stanford|harvard|oxford|cambridge|princeton|yale|columbia\s+univ|berkeley|nyu\b|ucla\b|ut\s+dallas|nazarbayev|novosibirsk\s+state|moscow\s+institute\s+of\s+physics|technion|imperial\s+college|tsinghua|peking\s+univ|kyoto\s+univ|tokyo\s+institute\s+of\s+technology|faculty\s+of|school\s+district|independent\s+school|public\s+schools|board\s+of\s+education|high\s+school|middle\s+school|elementary\s+school|prep(?:aratory)?\s+school|law\s+school|business\s+school|medical\s+school|divinity\s+school|graduate\s+school|school\s+of\b|conservatory|seminary|educational\s+(?:trust|foundation|institute|board|system|services|group)|education\s+(?:board|district|network|system|group)|academy\s+of\s+(?!sciences|medicine)|k-?12|charter\s+school|montessori|lyceum|gymnasium|edtech|teaching\s+institute|instituto\s+superior|karolinska|virginia\s+tech|parochial\s+school|divinity\s+school)\b/i;

const US_GOVERNMENT_RE =
	/\b(u\.?s\.?\s+(?:department|dept|army|navy|air\s+force|marines|coast\s+guard|customs|border|marshals|secret\s+service|treasury|justice|state|defense|health|geological|government|federal|senate|congress|house\s+of\s+representatives)|united\s+states\s+(?:department|government|army|navy|air\s+force|secret\s+service|senate|congress)|federal\s+(?:bureau|reserve|trade|communications|aviation|emergency|agency|commission|administration|government)|white\s+house|\bcdc\b|centers\s+for\s+disease\s+control|\bhhs\b|health\s+and\s+human\s+services|\bdod\b|department\s+of\s+defense|\bdhs\b|homeland\s+security|\bice\b|immigration\s+and\s+customs|\bdea\b|drug\s+enforcement|\bcbp\b|customs\s+and\s+border|\bfbi\b|\batf\b|\busss\b|\bdoj\b|\bfda\b|food\s+and\s+drug\s+administration|\bnih\b|national\s+institutes\s+of\s+health|\bniaid\b|\bfema\b|\bnoaa\b|national\s+oceanic|\busgs\b|\bsec\b|securities\s+and\s+exchange\s+commission|\bnasa\b|\bdarpa\b|\bbarda\b|\bnorthcom\b|national\s+guard|\bngb\b|pentagon|war\.gov|central\s+intelligence\s+agency|\bcia\b|\bnsa\b|veterans\s+affairs|internal\s+revenue\s+service|\birs\b|environmental\s+protection\s+agency|\bepa\b|operation\s+warp\s+speed|texas\s+water\s+development\s+board|\btwdb\b|city\s+of\s+(?:atlanta|dallas|austin|houston|oklahoma\s+city|tulsa|durant|new\s+york|chicago|los\s+angeles|san\s+francisco|seattle|boston|miami|denver|phoenix)|state\s+of\s+(?:alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new\s+hampshire|new\s+jersey|new\s+mexico|new\s+york|north\s+carolina|north\s+dakota|ohio|oklahoma|oregon|pennsylvania|rhode\s+island|south\s+carolina|south\s+dakota|tennessee|texas|utah|vermont|virginia|washington|west\s+virginia|wisconsin|wyoming)|(?:texas|oklahoma|california|new\s+york|florida|illinois|virginia|ohio|georgia|michigan|pennsylvania|north\s+carolina|arizona|colorado|washington|massachusetts|minnesota|missouri|tennessee|indiana|maryland|wisconsin|oregon|nevada|kansas|arkansas|louisiana|alabama|utah|iowa|kentucky|new\s+mexico)\s+(?:department|dept|commission|board|agency|legislature|senate|house|supreme\s+court|attorney\s+general|treasurer|comptroller|governor|state\s+police|highway\s+patrol|health\s+department|water\s+board)|state\s+(?:department\s+of|commission|board\s+of|legislature|senate|assembly|treasurer|comptroller|attorney\s+general|health\s+department|governor|agency|authority)|county\s+(?:clerk|commissioner|sheriff|assessor|treasurer|court|board|government))\b/i;

const FOREIGN_GOV_RE =
	/\b(ministry\s+of|government\s+of|department\s+of|bureau\s+of|agency|administration|commission|state\s+committee|municipal|city\s+of\s+|parliament|national\s+assembly|embassy|consulate|central\s+bank|bank\s+of\s+england|european\s+commission|european\s+parliament)\b/i;

// Congregations (church/parish/…) route to education — not nonprofit. Keep charity/foundation/NGO cues here.
const NONPROFIT_RE =
	/\b(foundation|non[- ]?profit|ngo|charity|charitable|trust|society|association|institute|institution|academy|consortium|alliance|coalition|council|forum|world\s+health\s+organization|\bwho\b|united\s+nations|\bun\b|unesco|unicef|iaea|red\s+cross|bill\s*&\s*melinda|rockefeller\s+foundation|gates\s+foundation|open\s+society|brookings|rand\s+corporation|cern|infn|joint\s+institute|ras\b|russian\s+academy|isde|world\s+economic\s+forum|wef|mission|relief|civic|museum|observatory|laboratory|laboratori|center\s+for|centre\s+for|501\s*\(\s*c\s*\)|form\s+990|private\s+foundation|public\s+charity|trade\s+association|chamber\s+of\s+commerce|fraternal)\b/i;

const FIRM_RE =
	/\b(llc|l\.l\.c\.|inc\.?|corp\.?|corporation|ltd\.?|limited|plc|gmbh|s\.a\.|co\.|company|capital|ventures|partners|holdings|bank|financial|securities|advisors|advisers|investments|management|pharma|pharmaceuticals|therapeutics|biotech|biosciences|labs|systems|solutions|technologies|consulting|energy|oil|gas|realty|properties|restaurants|games|enterprises|industries|manufacturing|logistics|airlines|telecom|media|studios|group)\b/i;

/**
 * True for broker/holding/investment-style names that only *mention* a university brand
 * (e.g. "Stanford Investment Group, Inc.", "Cambridge Securities", "MIT Holdings LLC").
 * Real schools and educational institutes return false.
 */
export function isCommercialFirmName(name: string): boolean {
	const n = String(name || '').trim();
	if (!n) return false;
	// Clear educational institutions — even with LLC (e.g. CNL Educational Institute, LLC).
	if (
		/\b(educational?\s+(?:institute|institution|group|services|system|board|trust|foundation)|education\s+group|school\s+district|board\s+of\s+education|university\s+corporation\s+for|historically\s+black\s+college|law\s+school|business\s+school|medical\s+school|divinity\s+school|graduate\s+school)\b/i.test(
			n,
		)
	) {
		return false;
	}
	const hasSchoolWord =
		/\b(universit(?:y|ies)|colleges?|schools?|academ(?:y|ies)|seminar(?:y|ies)|conservator(?:y|ies)|polytechnics?)\b/i.test(
			n,
		);
	const hasFinancial =
		/\b(securities|investments?|capital\s+markets|equities|financial|holdings?|advisors?|advisers?|broker(?:age)?|wealth|retirement|trading|asset\s+management|partners?|college\s+planning|university\s+sales|university\s+equities)\b/i.test(
			n,
		);
	const hasCorpSuffix =
		/\b(llc|l\.l\.c\.?|inc\.?|incorporated|corp\.?|corporation|ltd\.?|limited|plc|lp|llp|pllc|gmbh|co\.)\b/i.test(
			n,
		);
	// "Harvard Securities, Inc." / "University Equities Corporation" → firm
	if (hasFinancial && (hasCorpSuffix || hasSchoolWord || /\b(group|company)\b/i.test(n))) {
		return true;
	}
	// "MIT Holdings, LLC" / "Tsinghua Holdings Co. Ltd" with no school-word as the entity type
	if (hasCorpSuffix && hasFinancial) return true;
	if (hasCorpSuffix && !hasSchoolWord) return true;
	// Brand-only university tokens + Group/Holdings (not an actual school entity).
	if (
		/\b(harvard|yale|stanford|princeton|oxford|cambridge|berkeley|mit|tsinghua|columbia|nyu|ucla)\b/i.test(
			n,
		) &&
		!/\b(universit(?:y|ies)|colleges?|schools?|academ(?:y|ies)|institutes?|seminar(?:y|ies)|educational?)\b/i.test(
			n,
		) &&
		/\b(group|holdings?|inc\.?|llc|corp\.?|ltd\.?|company|partners?|securities|capital|enterprise)\b/i.test(
			n,
		)
	) {
		return true;
	}
	return false;
}

/**
 * Heuristically classify an organization name into:
 * medical_hospital | education | government | nonprofit | firm.
 * Government covers domestic and foreign ministries, embassies, and intl bodies.
 */
export function classifyOrgType(
	name: string,
	hint?: string | null,
): Exclude<ActorProfileType, 'person'> {
	const rawHint = String(hint || '').toLowerCase().trim();
	// Commercial brokers / holdings that only borrow a university brand → firm first.
	if (isCommercialFirmName(name)) return 'firm';

	if (
		rawHint === 'medical_hospital' ||
		rawHint === 'medical_mental_hospital' ||
		rawHint === 'hospital' ||
		rawHint === 'medical' ||
		rawHint === 'facility' ||
		rawHint === 'prison' ||
		rawHint === 'jail' ||
		rawHint === 'detention' ||
		rawHint === 'psychiatric' ||
		rawHint === 'boys_town' ||
		rawHint === 'youth_home'
	) {
		return 'medical_hospital';
	}
	if (
		rawHint === 'education' ||
		rawHint === 'university' ||
		rawHint === 'academic' ||
		rawHint === 'school' ||
		rawHint === 'church' ||
		rawHint === 'parish' ||
		rawHint === 'diocese' ||
		rawHint === 'congregation'
	) {
		return 'education';
	}
	if (
		rawHint === 'government' ||
		rawHint === 'gov' ||
		rawHint === 'federal_gov' ||
		rawHint === 'state_gov' ||
		rawHint === 'federal' ||
		rawHint === 'state' ||
		rawHint === 'foreign' ||
		rawHint === 'foreign_gov' ||
		rawHint === 'agency' ||
		rawHint === 'quasi_gov'
	) {
		// Physical bases / contractor brands must not inherit government from a soft hint.
		if (looksLikeDefenseContractor(name)) return 'firm';
		if (looksLikePhysicalGovAsset(name)) return 'structure';
		return 'government';
	}
	if (rawHint === 'nonprofit' || rawHint === 'non-profit' || rawHint === 'ngo' || rawHint === 'foundation') {
		return 'nonprofit';
	}
	if (rawHint === 'firm' || rawHint === 'company' || rawHint === 'business') return 'firm';

	const hay = `${name} ${rawHint}`;
	// 1. Institutional facilities (hospitals / psych / jails / prisons / youth homes)
	//    — never dams/bridges that merely mention a prison campus.
	if (looksLikeInstitutionalFacility(name) && !/\bhospitality\b/i.test(hay)) return 'medical_hospital';
	// 1b. Fraternal lodges → nonprofit (never education / firm)
	if (looksLikeFraternalLodgeNotSchool(name)) return 'nonprofit';
	// 1c. Congregations / dioceses / houses of worship → education (not nonprofit Form-990 lane)
	if (looksLikeChurchCongregation(name)) return 'education';
	// 1d. Faith-affiliated operating charities (Church World Service, * Church Aid)
	if (
		/\b(?:church\s+world\s+service|world\s+service|church\s+aid|mennonite\s+church\s+aid)\b/i.test(name) ||
		(/\bchurch\b/i.test(name) &&
			/\b(?:aid|relief|services?|foundation|hospital|clinic)\b/i.test(name) &&
			!looksLikeChurchCongregation(name))
	) {
		return 'nonprofit';
	}
	// 2. Education (universities, colleges, schools, districts, boards) — not commercial brands
	if (EDUCATION_RE.test(hay) && !isCommercialFirmName(name)) return 'education';
	// 2b. Defense primes / contractors → firm (never government)
	if (looksLikeDefenseContractor(name)) return 'firm';
	// 2c. Physical bases / arsenals / quarantine stations → structure (not agency)
	if (looksLikePhysicalGovAsset(name)) return 'structure';
	// 3. Government (domestic + foreign ministries / embassies / intl bodies / quasi-gov)
	if (looksLikeGovernmentAgency(name) || US_GOVERNMENT_RE.test(hay)) return 'government';
	if (FOREIGN_GOV_RE.test(hay) && !/\b(co\.?\s*ltd|llc|inc\.?|corp\.?|plc|gmbh)\b/i.test(hay)) {
		return 'government';
	}
	// 4. Commercial firms vs nonprofits
	if (FIRM_RE.test(hay) && !/\b(foundation|society|association|non[- ]?profit|charity|museum|fraternal|lodge)\b/i.test(hay)) {
		return 'firm';
	}
	if (NONPROFIT_RE.test(hay)) return 'nonprofit';
	return 'firm';
}

const US_STATE_ABBR: Record<string, string> = {
	alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
	colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA',
	hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
	kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
	massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO',
	montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
	'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
	oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
	'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
	virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
	'district of columbia': 'DC',
	'd.c.': 'DC',
	'd.c': 'DC',
	'dc.': 'DC',
	'washington dc': 'DC',
	'washington d.c.': 'DC',
	'washington d.c': 'DC',
};

export function normalizeUsState(input?: string | null): string | null {
	const raw = String(input || '').trim();
	if (!raw) return null;
	if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
	// Dotted / spaced postal style: "S.C.", "N. Y.", "D.C."
	const dotted = raw.replace(/\./g, '').replace(/\s+/g, '');
	if (/^[A-Za-z]{2}$/.test(dotted)) return dotted.toUpperCase();
	const mapped = US_STATE_ABBR[raw.toLowerCase()];
	return mapped || raw.toUpperCase().slice(0, 24);
}

const VALID_US_STATES = new Set(Object.values(US_STATE_ABBR));

/**
 * City names that collide with their own state's name but are real municipalities.
 * ("New York, NY" stays a city; "California, CA" / "Texas, TX" do not.)
 * Cross-state place names (Delaware OH, Washington PA, Indiana PA, Wyoming MI) are kept
 * because their name maps to a *different* state code than the address state.
 */
const CITY_NAME_OK_WHEN_SAME_AS_STATE: ReadonlySet<string> = new Set(['new york']);

/**
 * True when a "city" token is actually a US state/region code (or the address's
 * own state name collapsed into the city field). Prevents `us:ca:city:ca` /
 * `us:tx:city:texas`. Short real places that are not state codes stay valid.
 */
export function cityTokenLooksLikeStateCode(
	city?: string | null,
	state?: string | null,
): boolean {
	const raw = String(city || '').trim();
	if (!raw) return true;
	const low = raw.toLowerCase();
	const stateNorm = state ? normalizeUsState(state) : null;

	// Bare 2-letter postal code as city is never a real city label for geo keys
	// (rejects city=CA/TX/NY/DC; keeps Ada/Rye/Lee which are not state codes).
	if (/^[A-Za-z]{2}$/.test(raw)) {
		const mapped = normalizeUsState(raw);
		return Boolean(mapped && VALID_US_STATES.has(mapped));
	}

	const nameAsState = US_STATE_ABBR[low];
	if (!nameAsState) return false;

	// "New York, NY" — city name equals state name but is a real city
	if (CITY_NAME_OK_WHEN_SAME_AS_STATE.has(low)) {
		if (!stateNorm || stateNorm === nameAsState) return false;
	}

	// Collapse only when the city token names *this* address's state
	// ("California"+CA, "Texas"+TX, "Oklahoma"+OK). Cross-state towns stay.
	if (stateNorm && nameAsState === stateNorm) return true;

	// No state context + city is a canonical state name → treat as poisoned
	if (!stateNorm) return true;

	return false;
}

/**
 * Detect collapsed state-as-city geo keys: `us:ca:city:ca`, `us:ny:city:ny`, `us:dc:city:dc`, …
 * Also flags empty / 1-char city segments.
 */
export function isMalformedCityGeoKey(geoKey?: string | null): boolean {
	const gk = String(geoKey || '').trim().toLowerCase();
	if (!gk) return false;
	const m =
		gk.match(/^us:([a-z]{2}):city:([a-z0-9-]+)$/) ||
		gk.match(/^([a-z]{2}):city:([a-z0-9-]+)$/);
	if (!m) {
		// Generic city:xx where xx is a US state code
		const bare = gk.match(/^city:([a-z0-9-]+)$/);
		if (bare) {
			const token = bare[1].replace(/-/g, ' ');
			return cityTokenLooksLikeStateCode(token, null) || bare[1].length <= 1;
		}
		return false;
	}
	const state = m[1];
	const city = m[2];
	if (!city || city.length <= 1) return true;
	if (city === state) return true;
	if (cityTokenLooksLikeStateCode(city.replace(/-/g, ' '), state.toUpperCase())) return true;
	return false;
}

/**
 * Build a deterministic normalized geo key for fast geographic overlap joins.
 * Examples: `us:ok:county:bryan`, `us:tx:city:dallas`, `country:russia`, `raw:wuhan-china`
 * Never emits state codes in the `:city:` slot (falls back to `us:st` / country).
 */
export function normalizeGeoKey(input: {
	raw?: string | null;
	city?: string | null;
	county?: string | null;
	state?: string | null;
	country?: string | null;
}): string {
	const state = normalizeUsState(input.state);
	const countryRaw = String(input.country || '').trim();
	const country =
		countryRaw && /^(us|usa|united states|united states of america)$/i.test(countryRaw)
			? 'us'
			: countryRaw
				? slugifyPart(countryRaw, 32)
				: state && VALID_US_STATES.has(state)
					? 'us'
					: '';

	const county = input.county ? slugifyPart(String(input.county).replace(/\s+county$/i, ''), 32) : '';
	const cityRaw = String(input.city || '').trim();
	const cityOk = cityRaw && !cityTokenLooksLikeStateCode(cityRaw, state);
	const city = cityOk ? slugifyPart(cityRaw, 32) : '';

	if (country === 'us' && state) {
		if (county) return `us:${state.toLowerCase()}:county:${county}`;
		if (city) return `us:${state.toLowerCase()}:city:${city}`;
		return `us:${state.toLowerCase()}`;
	}
	if (country) {
		if (city) return `${country}:city:${city}`;
		return `country:${country}`;
	}
	if (city) return `city:${city}`;
	if (county) return `county:${county}`;
	return `raw:${slugifyPart(input.raw || 'unknown', 48)}`;
}

function toTitleCaseSegment(seg: string): string {
	const s = seg.trim();
	if (!s) return '';
	// Only re-case ALL CAPS or all lowercase segments; preserve mixed case like "McLean" or "LaSalle"
	const isAllUpper = s === s.toUpperCase() && /[A-Z]/.test(s) && s.length > 2;
	const isAllLower = s === s.toLowerCase() && /[a-z]/.test(s);
	if (!isAllUpper && !isAllLower) return s;
	const keepUpper = new Set([
		'NW',
		'NE',
		'SW',
		'SE',
		'PO',
		'WTC',
		'AFB',
		'NAS',
		'JRB',
		'US',
		'UK',
		'DC',
		'NYC',
		// Texas / US highway designators (avoid "Fm 236" / "Ih 35")
		'FM',
		'IH',
		'SH',
		'RR',
		'CR',
		'US',
		'TX',
		'OK',
		// Australian states / territories
		'NSW',
		'VIC',
		'QLD',
		'SA',
		'WA',
		'ACT',
		'NT',
		'TAS',
	]);
	const keepLower = new Set(['of', 'the', 'and', 'de', 'la', 'del', 'in', 'on', 'at']);
	return s
		.toLowerCase()
		.split(/(\s+|-)/)
		.map((part, idx) => {
			if (!part || /^[\s-]+$/.test(part)) return part;
			const up = part.toUpperCase();
			if (keepUpper.has(up)) return up;
			if (idx > 0 && keepLower.has(part)) return part;
			return part[0].toUpperCase() + part.slice(1);
		})
		.join('');
}

/** Collapse OCR/pipeline twins like "Baxtershire Drive Drive" → "Baxtershire Drive". */
const DUPLICATE_STREET_SUFFIX_RE =
	/\b(Street|St\.?|Avenue|Ave\.?|Boulevard|Blvd\.?|Drive|Dr\.?|Road|Rd\.?|Lane|Ln\.?|Court|Ct\.?|Place|Pl\.?|Highway|Hwy\.?|Parkway|Pkwy\.?|Circle|Cir\.?|Trail|Trl\.?|Way|Terrace|Ter\.?)\s+\1\b/gi;

export function collapseDuplicateStreetSuffix(raw: string | null | undefined): string {
	let s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return '';
	for (let i = 0; i < 4; i++) {
		const next = s.replace(DUPLICATE_STREET_SUFFIX_RE, '$1').replace(/\s+/g, ' ').trim();
		if (next === s) break;
		s = next;
	}
	return s;
}

/** Prefer the longer cleaned form when two raws are the same building. */
export function preferLongerAddressRaw(
	a: string | null | undefined,
	b: string | null | undefined,
): string {
	const ca = collapseDuplicateStreetSuffix(a);
	const cb = collapseDuplicateStreetSuffix(b);
	if (!ca) return cb;
	if (!cb) return ca;
	if (ca.length !== cb.length) return ca.length >= cb.length ? ca : cb;
	// Prefer spelled-out street type over abbreviation when lengths tie after collapse.
	const aScore = /\b(?:Street|Avenue|Boulevard|Drive|Road|Lane|Court|Place|Highway|Parkway)\b/i.test(ca)
		? 1
		: 0;
	const bScore = /\b(?:Street|Avenue|Boulevard|Drive|Road|Lane|Court|Place|Highway|Parkway)\b/i.test(cb)
		? 1
		: 0;
	return aScore >= bScore ? ca : cb;
}

/**
 * Clean and standardize an address / location string into a consistent naming convention:
 * - US street/neighborhood: "<Detail>, <City>, <ST>" (e.g. "30 Park Place, New York, NY")
 * - US city: "<City>, <ST>" (e.g. "New York, NY", "Washington, DC", "Dallas, TX")
 * - US county: "<Name> County, <ST>" (e.g. "Bryan County, OK")
 * - International: clean comma spacing ("Montreal, Quebec, Canada", "Frankfurt, Germany")
 */
export function normalizeLocationRecord(input: {
	raw?: string | null;
	city?: string | null;
	county?: string | null;
	state?: string | null;
	country?: string | null;
}): {
	raw: string;
	city: string | null;
	county: string | null;
	state: string | null;
	country: string | null;
	geoKey: string;
} {
	const rawClean = collapseDuplicateStreetSuffix(
		String(input.raw || '')
			.replace(/\s+,/g, ',')
			.replace(/,\s*,+/g, ',')
			.replace(/\s+/g, ' ')
			.replace(/^[,;\s-]+|[,;\s-]+$/g, '')
			.trim(),
	);

	let city = input.city ? toTitleCaseSegment(String(input.city)) : null;
	let county = input.county ? toTitleCaseSegment(String(input.county)) : null;
	let state = input.state ? normalizeUsState(input.state) : null;
	let country = input.country ? String(input.country).trim() : null;

	// Structured city accidentally set to the state code (common IRS/IPEDS ingest bug).
	if (city && cityTokenLooksLikeStateCode(city, state)) {
		city = null;
	}

	if (rawClean) {
		// Split by commas and normalize parts
		const parts = rawClean
			.split(',')
			.map((p) => p.trim())
			.filter(Boolean);

		// Strip trailing ", U.S." / ", USA" / ", United States" when we have US state/city context
		let trailingIsUs = false;
		if (parts.length >= 2 && /^(?:u\.?s\.?a?\.?|united states(?: of america)?)$/i.test(parts[parts.length - 1])) {
			trailingIsUs = true;
			parts.pop();
			country = 'US';
		}

		// Fold ", CA, 93407" → ", CA 93407" so state+ZIP detection works
		if (parts.length >= 2 && /^\d{5}(?:-\d{4})?$/.test(parts[parts.length - 1])) {
			const prev = parts[parts.length - 2];
			const prevState = normalizeUsState(prev);
			if (
				prevState &&
				VALID_US_STATES.has(prevState) &&
				/^[A-Za-z.\s]+$/.test(prev) &&
				prev.replace(/\./g, '').trim().length <= 24
			) {
				const zip = parts.pop()!;
				parts[parts.length - 1] = `${prevState} ${zip}`;
			}
		}

		// Normalize "D.C." / "D.C. 20001" tokens to "DC" / "DC 20001" anywhere in the parts list.
		for (let i = 0; i < parts.length; i++) {
			const dcZip = parts[i].match(/^d\.?\s*c\.?(?:\s+(\d{5}(?:-\d{4})?))?$/i);
			if (dcZip) {
				parts[i] = dcZip[1] ? `DC ${dcZip[1]}` : 'DC';
			}
		}

		// Handle "Washington, D.C." (any adjacent pair — not only at the start).
		for (let i = 0; i < parts.length - 1; i++) {
			if (/^washington$/i.test(parts[i]) && /^(?:d\.?\s*c\.?|DC)(?:\s+\d{5}(?:-\d{4})?)?$/i.test(parts[i + 1])) {
				city = city || 'Washington';
				state = 'DC';
				country = 'US';
				const zipM = parts[i + 1].match(/\b(\d{5}(?:-\d{4})?)\b/);
				parts.splice(i, 2, 'Washington', zipM ? `DC ${zipM[1]}` : 'DC');
				break;
			}
		}

		// "Suite 308 Washington" + "DC" → peel city out of a trailing Washington in the prior part (keep Washington as its own segment).
		for (let i = 0; i < parts.length - 1; i++) {
			if (/^(?:d\.?\s*c\.?|DC)(?:\s+\d{5}(?:-\d{4})?)?$/i.test(parts[i + 1])) {
				const wash = parts[i].match(/^(.+\b)(washington)\s*$/i);
				if (wash) {
					const leading = String(wash[1] || '').trim().replace(/[,\s]+$/g, '');
					if (leading) {
						parts.splice(i, 1, leading, 'Washington');
						city = city || 'Washington';
						state = 'DC';
						country = 'US';
						break;
					}
				}
			}
		}

		// Handle standalone "New York City" (with or without trailing US / NY)
		for (let i = 0; i < parts.length; i++) {
			if (/^new york city$/i.test(parts[i])) {
				parts[i] = 'New York';
				if (!state && (trailingIsUs || i === parts.length - 1)) {
					state = 'NY';
					country = 'US';
				}
			}
		}

		// If "New York" ended up without state after stripping ", U.S.", add ", NY" BEFORE state abbreviation check
		if (parts.length === 1 && parts[0].toLowerCase() === 'new york' && (state === 'NY' || trailingIsUs)) {
			parts.push('NY');
			state = 'NY';
			country = 'US';
		}

		// Check if last part is a US state (only when parts.length >= 2, so standalone city/state isn't collapsed to bare 2-letter code)
		const lastPart = parts.length >= 2 ? parts[parts.length - 1] : '';
		const stateZipM = lastPart.match(/^([A-Za-z.\s]+?)(?:\s+(\d{5}(?:-\d{4})?))?$/);
		if (stateZipM) {
			const maybeState = stateZipM[1].trim();
			const zip = stateZipM[2] || '';
			const mapped =
				normalizeUsState(maybeState) &&
				VALID_US_STATES.has(String(normalizeUsState(maybeState)))
					? String(normalizeUsState(maybeState))
					: maybeState.length === 2 && VALID_US_STATES.has(maybeState.toUpperCase())
						? maybeState.toUpperCase()
						: US_STATE_ABBR[maybeState.toLowerCase()] || null;
			if (mapped) {
				state = mapped;
				country = 'US';
				parts[parts.length - 1] = zip ? `${mapped} ${zip}` : mapped;
			}
		}
		// Prevent duplicate "New York, New York, NY" -> "New York, NY"
		if (parts.length >= 2 && parts[parts.length - 1] === 'NY' && parts[parts.length - 2].toLowerCase() === 'new york') {
			if (parts.length >= 3 && parts[parts.length - 3].toLowerCase() === 'new york') {
				parts.splice(parts.length - 3, 1);
			}
		}

		// Title-case non-state segments cleanly
		for (let i = 0; i < parts.length; i++) {
			const p = parts[i];
			if (/^[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/.test(p)) continue;
			parts[i] = toTitleCaseSegment(p);
		}

		// Infer city / county from normalized parts when missing OR when structured city was a state code
		if (state && VALID_US_STATES.has(state)) {
			country = 'US';
			const beforeState = parts.length >= 2 ? parts[parts.length - 2] : '';
			const countyM = beforeState.match(/^(.+?)\s+County$/i);
			if (countyM) {
				county = county || countyM[1].trim();
			} else if (
				beforeState &&
				!/^\d/.test(beforeState) &&
				!/^(?:suite|ste\.?|floor|fl\.?|apt\.?|unit|room|rm\.?)\b/i.test(beforeState) &&
				!cityTokenLooksLikeStateCode(beforeState, state)
			) {
				// Prefer address-derived city over a bad structured city (already cleared above)
				if (!city) city = beforeState;
			}
		}
		// DC shorthand: if we know DC but city still empty, prefer Washington.
		if (!city && state === 'DC') city = 'Washington';

		if (city && /^new york city$/i.test(city)) city = 'New York';
		if (city && cityTokenLooksLikeStateCode(city, state)) city = null;

		const formattedRaw = parts.join(', ');
		const geoKey = normalizeGeoKey({ raw: formattedRaw, city, county, state, country });
		return {
			raw: formattedRaw || rawClean,
			city,
			county,
			state,
			country,
			geoKey,
		};
	}

	// Fallback if only structured fields were provided
	if (city && /^new york city$/i.test(city)) city = 'New York';
	if (city && cityTokenLooksLikeStateCode(city, state)) city = null;
	const fallbackParts: string[] = [];
	if (county) fallbackParts.push(`${county} County`);
	else if (city) fallbackParts.push(city);
	if (state) fallbackParts.push(state);
	else if (country) fallbackParts.push(country);
	const formatted = fallbackParts.join(', ') || 'Unknown';
	return {
		raw: formatted,
		city,
		county,
		state,
		country: country || (state && VALID_US_STATES.has(state) ? 'US' : null),
		geoKey: normalizeGeoKey({ raw: formatted, city, county, state, country }),
	};
}

const GENERIC_COUNTRY_ONLY_RE =
	/^(?:u\.?s\.?a?\.?|united states(?: of america)?|america|unknown|n\/a|none)$/i;

const BARE_COUNTRY_NAME_RE =
	/^(?:netherlands|australia|germany|france|canada|united kingdom|uk|england|japan|china|india|israel|switzerland|sweden|norway|denmark|finland|belgium|spain|italy|brazil|mexico|singapore|south korea|korea|ireland|austria|new zealand)$/i;

/**
 * Build the richest display address possible from structured location fields.
 * Prefers a street-bearing `raw` when present; otherwise composes city / county /
 * state / country (omitting redundant "US" when a US state is already shown).
 */
export function formatFullAddress(loc: {
	raw?: string | null;
	city?: string | null;
	county?: string | null;
	state?: string | null;
	country?: string | null;
}): string | null {
	const norm = normalizeLocationRecord({
		raw: loc.raw,
		city: loc.city,
		county: loc.county,
		state: loc.state,
		country: loc.country,
	});
	const raw = String(norm.raw || '').trim();
	const city = norm.city;
	const county = norm.county;
	const state = norm.state;
	let country = norm.country;
	if (country && /^(?:u\.?s\.?a?\.?|united states(?: of america)?)$/i.test(country)) {
		country = 'US';
	}

	const rawParts = raw
		? raw
				.split(',')
				.map((p) => p.trim())
				.filter(Boolean)
		: [];
	const hasStreet = rawParts.some((p) => /^\d/.test(p) || /\d{5}(?:-\d{4})?/.test(p));
	const rawIsBareCountry =
		rawParts.length === 1 &&
		(BARE_COUNTRY_NAME_RE.test(rawParts[0]) || GENERIC_COUNTRY_ONLY_RE.test(rawParts[0]));
	const rawLooksComplete =
		Boolean(raw) &&
		!rawIsBareCountry &&
		(hasStreet || rawParts.length >= 2 || (Boolean(city) && Boolean(state)));

	if (rawLooksComplete && !rawIsBareCountry) {
		// Ensure country is present for non-US addresses when we know it
		if (
			country &&
			country !== 'US' &&
			!raw.toLowerCase().includes(country.toLowerCase()) &&
			!BARE_COUNTRY_NAME_RE.test(raw)
		) {
			return `${raw}, ${country}`;
		}
		return raw;
	}

	const parts: string[] = [];
	if (hasStreet && rawParts[0] && /^\d/.test(rawParts[0])) {
		parts.push(rawParts[0]);
	}
	if (city && !parts.some((p) => p.toLowerCase() === city.toLowerCase())) {
		parts.push(city);
	} else if (county) {
		const countyLabel = /county$/i.test(county) ? county : `${county} County`;
		if (!parts.some((p) => p.toLowerCase() === countyLabel.toLowerCase())) {
			parts.push(countyLabel);
		}
	}
	if (state && !parts.some((p) => p.toUpperCase() === state.toUpperCase())) {
		parts.push(state);
	}
	if (country && country !== 'US') {
		if (!parts.some((p) => p.toLowerCase() === country!.toLowerCase())) {
			parts.push(country);
		}
	} else if (country === 'US' && !state && parts.length > 0) {
		parts.push('US');
	}

	const built = parts.join(', ').trim();
	return built || (raw && !GENERIC_COUNTRY_ONLY_RE.test(raw) ? raw : null);
}

/** Score a location for "best display address" (confirmed residence/HQ + street preferred). */
export function scoreLocationCompleteness(loc: {
	raw?: string | null;
	city?: string | null;
	county?: string | null;
	state?: string | null;
	country?: string | null;
	role?: string | null;
	confirmed?: boolean | null;
}): number {
	const label = formatFullAddress(loc) || '';
	if (!label) return -1;
	const streety = /\d/.test(label) ? 1000 : 0;
	const commaParts = label.split(',').length;
	const confirmed = Boolean(loc.confirmed);
	// Unconfirmed residence must never win the primary/header address.
	const roleBoost =
		loc.role === 'hq'
			? confirmed
				? 900
				: 500
			: loc.role === 'residence'
				? confirmed
					? 950
					: -10_000
				: loc.role === 'former_hq' || loc.role === 'former'
					? -5_000
					: loc.role === 'registered_agent' || loc.role === 'mailing'
						? -8_000
						: loc.role === 'birthplace'
							? 150
							: loc.role === 'branch'
								? 100
								: 0;
	const confirmedBoost = confirmed ? 2000 : 0;
	const structured =
		(loc.city ? 40 : 0) + (loc.state ? 40 : 0) + (loc.county ? 20 : 0) + (loc.country ? 10 : 0);
	return confirmedBoost + streety + roleBoost + commaParts * 25 + structured + label.length;
}

/**
 * Compact person-list location: "City, ST" for US; "City, ST, CC" / "City, CC" when abroad.
 * Omits street, ZIP, county, and USA. Returns null when there is no city (or city+state).
 */
const PERSON_SUFFIX_RE = /^(?:jr\.?|sr\.?|ii|iii|iv|v)$/i;
const ORG_COMMA_SUFFIX_RE =
	/\b(?:inc\.?|incorporated|llc|l\.l\.c\.?|ltd\.?|limited|corp\.?|corporation|lp|l\.p\.?|llp|l\.l\.p\.?|pc|p\.c\.?|plc|p\.l\.c\.?|n\.a\.?|co\.?|company|association|trust|bank|holdings|partners|group|foundation|authority)\b/i;

function titleCasePersonToken(tok: string): string {
	if (!tok) return '';
	if (/^(?:ii|iii|iv|v)$/i.test(tok)) return tok.toUpperCase();
	if (/^(?:jr|sr)\.?$/i.test(tok)) return `${tok[0]!.toUpperCase()}${tok[1]!.toLowerCase()}.`;
	if (/^[A-Za-z]\.?$/.test(tok)) return tok.toUpperCase();
	// Handle hyphenated names (e.g. "BOERNER-BARRS" -> "Boerner-Barrs")
	if (tok.includes('-')) {
		return tok
			.split('-')
			.map((p) => titleCasePersonToken(p))
			.join('-');
	}
	if (/^mc[a-z]{2,}$/i.test(tok)) {
		return `Mc${tok[2]!.toUpperCase()}${tok.slice(3).toLowerCase()}`;
	}
	return `${tok[0]!.toUpperCase()}${tok.slice(1).toLowerCase()}`;
}

/**
 * Strip mail-forward / CAD "C/o" (care-of) noise from person display names.
 * "Carl Gregory C/o" / "C/o Carl Gregory" / "C/omike Kingery" → bare personal name.
 */
export function stripCareOfFromPersonName(raw: string | null | undefined): string {
	let s = String(raw || '')
		.replace(/\u00a0/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	// Leading: "C/o Jane Doe", "C/O Jane", "Care of Jane", "% Jane", glued "C/omike"
	s = s.replace(/^(?:c\s*\/\s*o|c\s*\/|%\s*|care\s+of)\s*/i, '');
	s = s.replace(/^c\/o(?=[A-Za-z])/i, '');
	// Trailing: "Jane Doe C/o", "Jane Doe care of"
	s = s.replace(/\s+(?:c\s*\/\s*o|care\s+of)\s*$/i, '');
	// Residual mid-string " C/o "
	s = s.replace(/\s+c\s*\/\s*o\b/gi, ' ');
	return s.replace(/\s+/g, ' ').trim();
}

/** True when an alias is CAD/mail "C/O …" roll noise (not a person AKA for fuzzy match / SearXNG). */
export function isCareOfOrRollHeaderAlias(
	alias: string | null | undefined,
	aliasKind?: string | null,
): boolean {
	const kind = String(aliasKind || '')
		.trim()
		.toLowerCase();
	if (kind === 'source_roll_header' || kind === 'recorder_variant') return true;
	const s = String(alias || '')
		.replace(/\u00a0/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return false;
	return /^(?:c\s*\/\s*o|care\s+of)\b/i.test(s) || /\b(?:c\s*\/\s*o|care\s+of)\s*$/i.test(s);
}

/**
 * Strip C/O, ETUX/ETAL, GIS/parcel tokens before building SearXNG person queries.
 * "C/O AGNES JONES FISHBURN" / "BRAY GEORGE ETUX" → clean personal name tokens.
 */
export function stripRollNoiseFromPersonSearchName(raw: string | null | undefined): string {
	let s = stripCareOfFromPersonName(raw);
	if (!s) return '';
	s = s.replace(
		/\b(?:ETUX|ET\s*\.?\s*UX\.?|ETAL|ET\s*\.?\s*AL\.?|ETVIR|ET\s*\.?\s*VIR\.?|HRS|HEIRS|EST(?:ATE)?(?:\s+OF)?|L\s*\/\s*E)\b/gi,
		' ',
	);
	s = s.replace(/\b(?:tn-impact-gislink|dcad-acct|tad-acct|gislink|parcel(?:id)?|mapid)[:#]?\s*[A-Z0-9_\-.]+/gi, ' ');
	s = s.replace(/\b[0-9]{3,}[A-Z]?_[A-Z]_[0-9]{3,}\b/g, ' '); // IMPACT map keys like 056050F_A_00300
	s = s.replace(/\s*[&+/]+\s*/g, ' ');
	return s.replace(/\s+/g, ' ').trim();
}

/**
 * Convert recorder/directory "LASTNAME, FIRSTNAME [MIDDLE] [SUFFIX]" person names
 * into clean "Firstname [Middle] Lastname [Suffix]" order (e.g. "COGAN, ALFRED W" →
 * "Alfred W Cogan", "JAMES SR, CHARLES WILSON" → "Charles Wilson James Sr.").
 * Leaves non-inverted names and corporate names untouched.
 */
export function formatPersonNameFirstLast(raw: string): string {
	const cleaned = stripCareOfFromPersonName(
		String(raw || '')
			.replace(/[\[\]]+/g, '')
			.replace(/\s+/g, ' ')
			.trim(),
	);
	if (!cleaned || !cleaned.includes(',')) return cleaned;
	if (ORG_COMMA_SUFFIX_RE.test(cleaned)) return cleaned;
	const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean);
	if (parts.length !== 2) return cleaned;
	const leftTokens = parts[0]!.split(/\s+/).filter(Boolean);
	const rightTokens = parts[1]!.split(/\s+/).filter(Boolean);
	if (leftTokens.length === 0 || rightTokens.length === 0) return cleaned;
	// If right side is ONLY a generational suffix ("John Smith, Jr."), it is already First Last!
	if (rightTokens.length === 1 && PERSON_SUFFIX_RE.test(rightTokens[0]!)) {
		return `${parts[0]!} ${rightTokens[0]!}`.replace(/\s+/g, ' ').trim();
	}
	// Extract generational suffix from either side ("JAMES SR, CHARLES WILSON" or "JAMES, CHARLES WILSON SR")
	let suffix: string | null = null;
	if (leftTokens.length >= 2 && PERSON_SUFFIX_RE.test(leftTokens[leftTokens.length - 1]!)) {
		suffix = leftTokens.pop()!;
	} else if (rightTokens.length >= 2 && PERSON_SUFFIX_RE.test(rightTokens[rightTokens.length - 1]!)) {
		suffix = rightTokens.pop()!;
	}
	const reordered = [...rightTokens, ...leftTokens, ...(suffix ? [suffix] : [])];
	const isUniformCase = cleaned === cleaned.toUpperCase() || cleaned === cleaned.toLowerCase();
	const formatted = isUniformCase ? reordered.map(titleCasePersonToken).join(' ') : reordered.join(' ');
	return formatted.replace(/\s+/g, ' ').trim();
}

/**
 * Employment / board / legal-role titles that Wikipedia "key people" and scrapers
 * often append (or prepend) to a person string ("David Rainbolt, chairman";
 * "Nikita Prudnikov, UBO"). These belong on the employment/affiliation edge,
 * never in the person profile name or slug (never mint `person:*-ubo`).
 */
const PERSON_LEGAL_ROLE_TOKEN_RE =
	/^(?:ubo|beneficial\s+owner|ultimate\s+beneficial\s+owner|director|trustee|grantor|grantee)$/i;

/** Leading legal-role prefix: "UBO Nikita Prudnikov" / "Beneficial Owner Jane Doe". */
const PERSON_LEADING_ROLE_PREFIX_RE =
	/^(?:ubo|beneficial\s+owner|ultimate\s+beneficial\s+owner|trustee|grantor|grantee)\s*[:\-–—,]?\s+/i;

/** Full C-suite / officer title phrases (Wikipedia key-people often emits these alone). */
const PERSON_CHIEF_OFFICER_TITLE_RE =
	/^chief\s+(?:executive|operating|financial|commercial|investment|technology|information|marketing|creative|design|legal|people|human\s+resources|compliance|risk|data|product|revenue|strategy|growth|sustainability|administrative|medical|scientific)\s+officer$/i;

const PERSON_EMPLOYMENT_TITLE_RE =
	/^(?:(?:executive\s+)?chairman(?:\s+of\s+the\s+board)?|board\s+chair(?:man|woman|person)?|chair(?:woman|person)?|chief\s+executive\s+officer|chief\s+operating\s+officer|chief\s+financial\s+officer|chief\s+commercial\s+officer|chief\s+investment\s+officer|chief\s+technology\s+officer|chief\s+information\s+officer|chief\s+marketing\s+officer|chief\s+creative\s+officer|chief\s+design\s+officer|chief\s+legal\s+officer|ceo|president|vice\s+president|senior\s+vice\s+president|executive\s+vice\s+president|evp|svp|cfo|coo|cto|cio|cmo|clo|founder|co-founder|director|managing\s+director|interim\s+ceo|group\s+ceo|deputy\s+ceo(?:\s+and\s+cfo)?|chairman\s+and\s+chief\s+executive\s+officer|chief\s+executive\s+officer,?\s*chairman|evp\s+and\s+coo|ceo\s+president(?:\s+[\w\-]+(?:\s+[\w\-]+){0,6})?|vice\s+president(?:\s+[\w\-]+(?:\s+[\w\-]+){0,6})?|executive\s+vice\s+president(?:,\s*[\w\-]+(?:\s+[\w\-]+){0,6})?|ubo|beneficial\s+owner|ultimate\s+beneficial\s+owner|trustee|grantor|grantee)$/i;

const PERSON_NAME_TITLE_SPLIT_RE =
	/^(.+?)(?:\s*[,:]\s*|\s+[—–\-]\s+|\s+)((?:(?:executive\s+)?chairman(?:\s+of\s+the\s+board)?|board\s+chair(?:man|woman|person)?|chair(?:woman|person)?|chief\s+executive\s+officer|ceo|president|vice\s+president|senior\s+vice\s+president|executive\s+vice\s+president|evp|svp|cfo|coo|cto|founder|co-founder|director|managing\s+director|interim\s+ceo|group\s+ceo|deputy\s+ceo(?:\s+and\s+cfo)?|chairman\s+and\s+chief\s+executive\s+officer|chief\s+executive\s+officer,?\s*chairman|evp\s+and\s+coo|ubo|beneficial\s+owner|ultimate\s+beneficial\s+owner|trustee|grantor|grantee)(?:\s+[\w\-./]+(?:\s+[\w\-./]+){0,6})?)\s*$/i;

function titleCaseEmploymentTitle(title: string): string {
	const t = String(title || '').replace(/\s+/g, ' ').trim();
	if (!t) return t;
	const upper = t.toUpperCase();
	if (/^(CEO|CFO|COO|CTO|EVP|SVP)$/i.test(t)) return upper;
	if (/^EVP\s+AND\s+COO$/i.test(t)) return 'EVP and COO';
	return t
		.split(' ')
		.map((tok) => {
			if (/^(CEO|CFO|COO|CTO|EVP|SVP|AND)$/i.test(tok)) {
				return /^and$/i.test(tok) ? 'and' : tok.toUpperCase();
			}
			return `${tok[0]!.toUpperCase()}${tok.slice(1).toLowerCase()}`;
		})
		.join(' ');
}

/**
 * Split "David Rainbolt, chairman" / "Ayman Antoun CEO" / "Nikita Prudnikov, UBO"
 * into a clean person name plus an employment/legal-role title for the link
 * roleLabel. Title-only strings and role-token-only residue return name="" so
 * callers can skip creating a person stub (never mint `person:*-ubo`).
 */
export function splitPersonNameAndTitle(raw: string): { name: string; title: string | null } {
	let cleaned = stripCareOfFromPersonName(
		String(raw || '')
			.replace(/\([^)]*$/g, '') // truncated "(executive vice president…"
			.replace(/\([^)]*\)/g, '')
			.replace(/\s+/g, ' ')
			.trim()
			.replace(/[,\s:]+$/g, ''),
	);
	if (!cleaned) return { name: '', title: null };

	// Strip leading legal-role prefixes before other splits ("UBO Nikita Prudnikov").
	let leadingTitle: string | null = null;
	const lead = cleaned.match(PERSON_LEADING_ROLE_PREFIX_RE);
	if (lead) {
		leadingTitle = titleCaseEmploymentTitle(lead[0].replace(/[:\-–—,]+$/, '').trim());
		cleaned = cleaned.slice(lead[0].length).replace(/^[,\s:]+/, '').trim();
		if (!cleaned) return { name: '', title: leadingTitle };
	}

	if (
		PERSON_EMPLOYMENT_TITLE_RE.test(cleaned) ||
		PERSON_CHIEF_OFFICER_TITLE_RE.test(cleaned) ||
		PERSON_LEGAL_ROLE_TOKEN_RE.test(cleaned)
	) {
		return { name: '', title: titleCaseEmploymentTitle(cleaned) };
	}

	const m = cleaned.match(PERSON_NAME_TITLE_SPLIT_RE);
	if (!m) {
		if (leadingTitle) return { name: cleaned, title: leadingTitle };
		return { name: cleaned, title: null };
	}

	const name = String(m[1] || '')
		.replace(/[,\s:]+$/g, '')
		.trim();
	const titleRaw = String(m[2] || '').trim();
	if (!name || name.split(/\s+/).filter(Boolean).length < 2) {
		return { name: cleaned, title: leadingTitle };
	}
	const trailing = titleCaseEmploymentTitle(titleRaw);
	return { name, title: trailing || leadingTitle };
}

/** Internal route/slug strings — never show in Names / alias UI lists. */
const INTERNAL_PROFILE_SLUG_ALIAS_RE = /^(firm|person|location|structure|instrument):/i;

export function isInternalProfileSlugAlias(alias: string | null | undefined): boolean {
	return INTERNAL_PROFILE_SLUG_ALIAS_RE.test(String(alias || '').trim());
}

const FIRM_LEGAL_SUFFIX_DISPLAY: Record<string, string> = {
	INC: 'Inc.',
	'INC.': 'Inc.',
	INCORPORATED: 'Incorporated',
	LLC: 'LLC',
	'L.L.C.': 'L.L.C.',
	'L.L.C': 'L.L.C.',
	LTD: 'Ltd.',
	'LTD.': 'Ltd.',
	LIMITED: 'Limited',
	LP: 'LP',
	'L.P.': 'L.P.',
	'LLP': 'LLP',
	'L.L.P.': 'L.L.P.',
	PLC: 'PLC',
	'P.L.C.': 'P.L.C.',
	CORP: 'Corp.',
	'CORP.': 'Corp.',
	CORPORATION: 'Corporation',
	CO: 'Co.',
	'CO.': 'Co.',
	PC: 'PC',
	'P.C.': 'P.C.',
	PLLC: 'PLLC',
	NA: 'N.A.',
	'N.A.': 'N.A.',
	'N.A': 'N.A.',
};

/**
 * Title-case FINRA/CRD ALL-CAPS (or all-lowercase) display labels for people and firms.
 * Preserves mixed-case curated names. Brand fix: VFINANCE → vFinance.
 */
export function formatProfileDisplayName(raw: string | null | undefined): string {
	const cleaned = String(raw || '')
		.replace(/[\[\]]+/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned) return '';
	const letters = cleaned.replace(/[^A-Za-z]/g, '');
	const isAllUpper = letters.length > 2 && letters === letters.toUpperCase();
	const isAllLower = letters.length > 2 && letters === letters.toLowerCase();
	if (!isAllUpper && !isAllLower) return cleaned;

	const titlePart = (part: string): string => {
		if (!part || /^\s+$/.test(part)) return part;
		const comma = part.endsWith(',') ? ',' : '';
		const core = comma ? part.slice(0, -1) : part;
		const legal = FIRM_LEGAL_SUFFIX_DISPLAY[core.toUpperCase()];
		if (legal) return `${legal}${comma}`;
		if (PERSON_SUFFIX_RE.test(core)) return `${titleCasePersonToken(core)}${comma}`;
		return `${toTitleCaseSegment(core)}${comma}`;
	};

	if (/^vfinance\b/i.test(cleaned)) {
		const rest = cleaned.replace(/^vfinance\b/i, '');
		return `vFinance${rest.split(/(\s+)/).map(titlePart).join('')}`;
	}

	// Prefer person FIRST LAST reorder when comma-inverted ALL CAPS
	if (cleaned.includes(',') && !ORG_COMMA_SUFFIX_RE.test(cleaned)) {
		const person = formatPersonNameFirstLast(cleaned);
		if (person && person !== cleaned) return person;
	}

	return cleaned.split(/(\s+)/).map(titlePart).join('');
}

export function formatCompactCityStateLocation(
	loc: {
		raw?: string | null;
		city?: string | null;
		county?: string | null;
		state?: string | null;
		country?: string | null;
	},
	opts?: { countryAbbrev?: string | null },
): string | null {
	const norm = normalizeLocationRecord({
		raw: loc.raw,
		city: loc.city,
		county: loc.county,
		state: loc.state,
		country: loc.country,
	});
	const city = String(norm.city || '').trim() || null;
	const rawCounty = String(loc.county || norm.county || '').trim();
	const county = rawCounty
		? /\b(?:county|parish|borough)\b/i.test(rawCounty)
			? rawCounty
			: `${rawCounty} County`
		: null;
	const state = normalizeUsState(norm.state);
	const countryRaw = String(norm.country || '').trim();
	const isUsCountry =
		!countryRaw || /^(?:u\.?s\.?a?\.?|united states(?: of america)?)$/i.test(countryRaw);
	const inferredUs = Boolean(state && Object.values(US_STATE_ABBR).includes(state) && isUsCountry);
	const isUs = isUsCountry || inferredUs;

	let countryAbbrev = opts?.countryAbbrev != null ? String(opts.countryAbbrev).trim() : '';
	if (!countryAbbrev && !isUs && countryRaw) {
		if (/^[a-z]{2}$/i.test(countryRaw)) countryAbbrev = countryRaw.toUpperCase();
	}
	if (isUs || /^(us)$/i.test(countryAbbrev)) countryAbbrev = '';

	const locality = city || county;
	// Prefer city+state (or county+state when no city); allow locality-only abroad; skip bare US state with no city/county.
	if (!locality) return null;
	const parts: string[] = [locality];
	if (state) parts.push(state);
	if (countryAbbrev) parts.push(countryAbbrev.toUpperCase());
	return parts.length ? parts.join(', ') : null;
}

/** Pick the best location row and return a full display address string. */
export function pickBestFullAddress(
	locs: Array<{
		raw?: string | null;
		city?: string | null;
		county?: string | null;
		state?: string | null;
		country?: string | null;
		role?: string | null;
		confirmed?: boolean | null;
	}>,
): string | null {
	if (!locs.length) return null;
	const ranked = [...locs].sort(
		(a, b) => scoreLocationCompleteness(b) - scoreLocationCompleteness(a),
	);
	return formatFullAddress(ranked[0]);
}

/** Best location object for UI (includes role/confirmed for badges). */
export function pickBestLocation<
	T extends {
		raw?: string | null;
		city?: string | null;
		county?: string | null;
		state?: string | null;
		country?: string | null;
		role?: string | null;
		confirmed?: boolean | null;
	},
>(locs: T[]): T | null {
	if (!locs.length) return null;
	return [...locs].sort((a, b) => scoreLocationCompleteness(b) - scoreLocationCompleteness(a))[0] || null;
}

/**
 * Calendar / timeline date labels that must never become profile names
 * (Apply mention fan-out + create API + Ollama entity filter). Examples:
 * "Sep 1976", "Jul 2002", "September 1976", "4 July 1994", "1976-09", "1976",
 * "Pre-2016", "Mid-2016", "Post-2016", "Early 2017", "Late 2016", "H1 2016",
 * "Q3 2017", "2016–2017", "circa 2016".
 */
const CALENDAR_MONTH_TOKEN =
	'(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';

const YEAR_TOKEN = '(?:1[6-9]|20)\\d{2}';

export function looksLikeCalendarDateName(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name) return false;
	// Bare year
	if (new RegExp(`^${YEAR_TOKEN}$`).test(name)) return true;
	// ISO-ish YYYY / YYYY-MM / YYYY-MM-DD
	if (new RegExp(`^${YEAR_TOKEN}(?:[-/]\\d{1,2}){0,2}$`).test(name)) return true;
	// Year range as a name (2016-2017 / 2016–2017 / 2016/17)
	if (new RegExp(`^${YEAR_TOKEN}\\s*[–—/-]\\s*(?:${YEAR_TOKEN}|\\d{2})$`).test(name)) return true;
	// Pre-/Mid-/Post-/Early-/Late- YEAR (Pre-2016, Mid 2016, Late-2017)
	if (
		new RegExp(
			`^(?:Pre|Mid|Post|Early|Late|Prior|Before|After|Since|Until|Thru|Through)[- ]?${YEAR_TOKEN}s?$`,
			'i',
		).test(name)
	) {
		return true;
	}
	// H1/H2 / Q1–Q4 YEAR
	if (new RegExp(`^(?:H[12]|Q[1-4])\\s*[- ]?${YEAR_TOKEN}$`, 'i').test(name)) return true;
	// circa / c. / ca. YEAR
	if (new RegExp(`^(?:circa|c\\.?|ca\\.?)\\s*${YEAR_TOKEN}$`, 'i').test(name)) return true;
	// Mon YYYY / Month YYYY (Sep 1976, July 2002)
	if (new RegExp(`^${CALENDAR_MONTH_TOKEN}\\.?\\s+${YEAR_TOKEN}$`, 'i').test(name)) return true;
	// Mon D, YYYY / Month D, YYYY
	if (
		new RegExp(
			`^${CALENDAR_MONTH_TOKEN}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+${YEAR_TOKEN}$`,
			'i',
		).test(name)
	) {
		return true;
	}
	// D Mon YYYY / D Month YYYY (4 July 1994)
	if (
		new RegExp(
			`^\\d{1,2}(?:st|nd|rd|th)?\\s+${CALENDAR_MONTH_TOKEN}\\.?\\s+${YEAR_TOKEN}$`,
			'i',
		).test(name)
	) {
		return true;
	}
	// MM/YYYY or MM-YYYY
	if (new RegExp(`^(0?[1-9]|1[0-2])[-/]${YEAR_TOKEN}$`).test(name)) return true;
	return false;
}

/**
 * Very short non-entity strings that must never mint firm/person stubs from
 * Apply mention fan-out or Ollama entity extraction (temporal crumbs, chips).
 */
export function looksLikeTooShortOrNonEntityMentionName(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name) return true;
	if (looksLikePhoneNumberName(name)) return true;
	if (looksLikeCalendarDateName(name)) return true;
	// 1–2 char tokens / punctuation-only
	if (name.replace(/[^a-z0-9]/gi, '').length < 3) return true;
	// Pure ordinal / numeric chips ("1st", "2nd", "#3")
	if (/^#?\d{1,4}(?:st|nd|rd|th)?$/i.test(name)) return true;
	return false;
}

/** Leading particles that mark a truncated deed/OCR firm fragment when followed by a state. */
const LEADING_PREPOSITION_PARTICLE_RE = /^(?:of|the|and|for|in|by|at|to)\b/i;

const LEGAL_SUFFIX_NAME_TOKENS = new Set([
	'inc',
	'llc',
	'l.l.c',
	'corp',
	'corporation',
	'co',
	'company',
	'ltd',
	'lp',
	'llp',
	'pllc',
	'pc',
	'p.c',
	'na',
	'n.a',
]);

const US_STATE_NAME_SET = new Set(
	Object.keys(US_STATE_ABBR).filter((k) => k.length > 2 && !k.includes('.')),
);

/**
 * Truncated deed co-party fragments like "OF, OKLAHOMA INC" / "AND, TEXAS LLC" /
 * "THE, BANK OF" — leading preposition/article + U.S. state (or bare "bank of") +
 * optional corporate suffix. Never mint these as firm: stubs.
 */
export function looksLikePrepositionStateFragmentName(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name) return false;
	if (!LEADING_PREPOSITION_PARTICLE_RE.test(name)) return false;
	const norm = normalizeText(name);
	if (!norm || !LEADING_PREPOSITION_PARTICLE_RE.test(norm)) return false;
	const toks = norm.split(/\s+/).filter(Boolean);
	if (toks.length < 2 || toks.length > 5) return false;
	const rest = toks.slice(1).filter((t) => !LEGAL_SUFFIX_NAME_TOKENS.has(t.replace(/\./g, '')));
	if (rest.length === 0) return true;
	// of oklahoma / of oklahoma inc → rest ["oklahoma"]
	if (rest.length === 1 && (US_STATE_NAME_SET.has(rest[0]!) || rest[0] === 'bank')) return true;
	// of new york / the new mexico → multi-word state
	if (rest.length === 2 && US_STATE_NAME_SET.has(`${rest[0]} ${rest[1]}`)) return true;
	// the bank of / of bank → truncated bank fragment
	if (rest.length <= 2 && rest[0] === 'bank') return true;
	// of oklahoma city — still a geo fragment, not a distinctive brand
	if (
		rest.length === 2 &&
		US_STATE_NAME_SET.has(rest[0]!) &&
		(rest[1] === 'city' || rest[1] === 'county' || rest[1] === 'state')
	) {
		return true;
	}
	return false;
}

/**
 * Bare function words / legal suffixes that must never become profiles
 * (e.g. apply-mention fan-out bolding "not" → firm:not).
 */
const BARE_FUNCTION_WORD_NAME_SET = new Set([
	'a',
	'an',
	'the',
	'and',
	'or',
	'of',
	'to',
	'for',
	'from',
	'with',
	'by',
	'as',
	'at',
	'in',
	'on',
	'up',
	'not',
	'nor',
	'but',
	'if',
	'no',
	'yes',
	'all',
	'any',
	'own',
	'per',
	'via',
	'etc',
	'inc',
	'llc',
	'ltd',
	'corp',
	'co',
	'plc',
	'lp',
	'llp',
]);

export function looksLikeBareFunctionWordName(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
	if (!name) return false;
	if (BARE_FUNCTION_WORD_NAME_SET.has(name)) return true;
	const toks = name.split(/\s+/).filter(Boolean);
	if (toks.length === 0) return false;
	if (toks.length === 1 && BARE_FUNCTION_WORD_NAME_SET.has(toks[0]!)) return true;
	return toks.every((t) => BARE_FUNCTION_WORD_NAME_SET.has(t));
}

/**
 * Raw registry / license ID strings are identifiers, not firm names
 * (e.g. "NMLS ID 3274", "CRD #7350", "EIN 12-3456789", "CIK 0001821160", "LEI 5493…").
 * Never promote these to standalone profiles when they already resolve to an OpCo.
 */
const REGISTRY_ID_ONLY_NAME_RE =
	/^(?:(?:nmls|nmlsr|crd|finra\s*crd|sec\s*cik|cik|ein|irs\s*ein|lei|rssd|fdic(?:\s*cert(?:ificate)?)?|occ|aba|cvr|org\.?\s*nr\.?|company\s*number)\s*(?:id|no\.?|number|#)?\s*[:#-]?\s*)?[A-Z]?\d[\d-]{2,24}[A-Z]?$/i;

export function looksLikeRegistryIdOnlyName(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name || name.length > 64) return false;
	const compact = name.replace(/[,\s]+/g, ' ').trim();
	if (REGISTRY_ID_ONLY_NAME_RE.test(compact)) return true;
	// Digits-only / EIN-shaped with optional scheme prefix already stripped above
	const digitsish = compact.replace(/^(?:ein|irs\s*ein|cik|sec\s*cik|crd|nmls)\s*[:#-]?\s*/i, '');
	if (/^\d{2}-\d{7}$/.test(digitsish)) return true; // US EIN
	if (/^0*\d{6,10}$/.test(digitsish) && /^(?:cik|sec\s*cik|crd|nmls)/i.test(compact)) return true;
	// Slug-shaped: firm:nmls-id-3274 / firm:crd-7350 / firm:ein-12-3456789
	if (
		/^(?:firm|person|structure):(?:nmls|nmlsr|crd|cik|ein|lei|rssd|fdic)(?:-id)?-[\d-]{3,24}$/i.test(
			compact,
		)
	) {
		return true;
	}
	return false;
}

/**
 * Phone numbers / tel URIs are contact identifiers, never profile names
 * (e.g. Apply bold "(817) 460-8175" → firm:817-460-8175).
 * Keep phones on the owning person/firm as soft metadata or source_id phone:+E164.
 * Does not reject vanity brands like "1-800-NO-LOADS" that contain letters.
 */
export function looksLikePhoneNumberName(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name || name.length > 48) return false;

	// Slug-shaped: firm:817-460-8175 / person:1-817-460-8175 / firm:8174608175
	const slugBody = name.replace(/^(?:firm|person|structure|nonprofit|education|government|region):/i, '');
	if (/^(?:1[-.]?)?\d{3}[-.]?\d{3}[-.]?\d{4}$/.test(slugBody)) return true;
	if (/^\d{10,11}$/.test(slugBody.replace(/\D/g, '')) && !/[a-z]/i.test(slugBody)) {
		const d = slugBody.replace(/\D/g, '');
		if (d.length === 10 || (d.length === 11 && d.startsWith('1'))) return true;
	}

	// Display: (817) 460-8175 / 817-460-8175 / +1 817 460 8175 / tel:+18174608175
	const stripped = name
		.replace(/^(?:tel:|phone:|fax:|mobile:|cell:)\s*/i, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (/[a-z]/i.test(stripped.replace(/ext\.?|extension|x\d+/gi, ''))) return false;
	const digits = stripped.replace(/\D/g, '');
	if (!(digits.length === 10 || (digits.length === 11 && digits.startsWith('1')))) return false;
	// Require phone-like punctuation or tel: prefix so bare "1234567890" IDs still need other guards
	if (
		/^\+?1?[\s.-]*\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}(?:\s*(?:ext\.?|extension|x)\s*\d+)?$/i.test(
			stripped,
		) ||
		/^(?:tel|phone|fax|mobile|cell):/i.test(name)
	) {
		return true;
	}
	return false;
}

/**
 * Currency / market-cap / AUM amount tokens are valuations, not firm names
 * (e.g. "$1.4B", "~$4.4B", "1.4 billion", "USD 500M", slug `firm:1-4b`).
 * Never mint Apply/Ollama stubs from bold valuation chips — keep them on
 * entity_valuations / summary prose. Does not reject real tickers like "3M"
 * (no currency, no decimal+suffix).
 */
export function looksLikeMoneyOrMetricAmountName(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name || name.length > 48) return false;

	// Slug-shaped money stubs: firm:1-4b / firm:4-4b / person:1-4b
	if (/^(?:firm|person|structure):\d+(?:-\d+)?[kmbt]?$/i.test(name.replace(/\s+/g, ''))) {
		return true;
	}

	const hasCurrency = /[$€£¥]/.test(name);
	const withoutCurrency = name.replace(/[$€£¥~≈∼]/g, '').replace(/\s+/g, ' ').trim();
	const isoPrefixed = /^(?:usd|eur|gbp|jpy|cny|aud|cad|hkd|sgd)\b/i.test(withoutCurrency);
	const body = withoutCurrency.replace(/^(?:usd|eur|gbp|jpy|cny|aud|cad|hkd|sgd)\s*/i, '').trim();

	// "$1.4B" / "€500M" / "USD 1.4 billion" / "~$4.4B Acquisition" short chips
	if (hasCurrency || isoPrefixed) {
		if (
			/^\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*(?:[KMBT]|bn|mm|b|m|t|k)?\b/i.test(body) ||
			/^\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*(?:thousand|million|billion|trillion)\b/i.test(body)
		) {
			const rest = body
				.replace(
					/^\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*(?:[KMBT]|bn|mm|b|m|t|k|thousand|million|billion|trillion)\b\.?/i,
					'',
				)
				.trim();
			if (
				!rest ||
				/^(?:approx\.?|about|acquisition|deal|valuation|market\s*cap|aum|enterprise\s*value)$/i.test(
					rest,
				)
			) {
				return true;
			}
			if (
				rest.length <= 18 &&
				!/[a-z]{3,}/i.test(rest.replace(/\b(?:acquisition|deal|valuation)\b/i, ''))
			) {
				return true;
			}
		}
	}

	// Bare "1.4B" / "4.4B" / "1.4 billion" (decimal or spelled unit — avoids "3M")
	if (/^\d+\.\d+\s*[KMBTbnm]\b\.?$/i.test(name)) return true;
	if (/^\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*(?:thousand|million|billion|trillion)\b\.?$/i.test(name)) {
		return true;
	}

	return false;
}

/**
 * Person create / display min-name rule:
 * - First + Last (substantial given name + surname), OR
 * - Two initials + Last (e.g. "C. D. Myers", "T. R. Roane")
 * Single-letter initials count as tokens. Bare surname or one-initial+Last fails.
 */
export function personDisplayNameMeetsMinRule(raw: string | null | undefined): boolean {
	const name = String(raw || '')
		.replace(/^(?:mr|mrs|ms|miss|dr|prof|judge|justice|chief\s+justice|associate\s+justice|sen|rep|gov|gen|lt\s*gen|maj\s*gen|brig\s*gen|col|lt\s*col|maj|capt|lt|sgt|rev|hon|sir|lord|lady)\.?\s+/i, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name) return false;

	const isInitial = (t: string) => /^[A-Za-z]\.?$/.test(t);
	const tokens = name
		.replace(/[^\w\s.\-']/g, ' ')
		.split(/\s+/)
		.filter(Boolean)
		.filter((t) => !/^(?:jr|sr|ii|iii|iv|v)\.?$/i.test(t));
	if (tokens.length < 2) return false;

	const nonInitials = tokens.filter((t) => !isInitial(t));
	const initials = tokens.filter(isInitial);
	const substantial = nonInitials.filter((t) => t.replace(/[^a-z]/gi, '').length >= 2);
	if (substantial.length < 1) return false;
	// First+Last (or more given names)
	if (substantial.length >= 2) return true;
	// Exactly one substantial surname + ≥2 initials (C. D. Myers)
	if (initials.length >= 2 && substantial.length >= 1) return true;
	return false;
}


/** Stopwords / geo tokens that do not identify a distinctive firm for OCR cross-match. */
const OCR_WEAK_GEO_STOPWORDS = new Set([
	'of',
	'the',
	'and',
	'for',
	'in',
	'by',
	'at',
	'to',
	'a',
	'an',
	'state',
	'city',
	'county',
	'bank',
	'nation',
	'band',
	'tribe',
	'district',
	'united',
	'states',
	...US_STATE_NAME_SET,
]);

/**
 * True when a firm name, after stripping legal suffixes, is only stopwords +
 * geographic tokens (e.g. "of oklahoma", "state of texas"). Such needles must
 * not attach unrelated court/OCR dockets via substring match.
 */
export function isWeakGeographicOcrMatchName(raw: string | null | undefined): boolean {
	const cleaned = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned) return true;
	if (looksLikePrepositionStateFragmentName(cleaned)) return true;
	const stripped = stripLegalSuffixes(cleaned) || cleaned;
	const norm = normalizeText(stripped);
	if (!norm) return true;
	if (GENERIC_PLACE_PHRASE_RE.test(norm)) return true;
	const toks = norm.split(/\s+/).filter(Boolean);
	const distinctive = toks.filter((t) => !OCR_WEAK_GEO_STOPWORDS.has(t) && t.length > 1);
	return distinctive.length < 1;
}

const GENERIC_PLACE_PHRASE_RE =
	/^(?:of|state of|city of|county of|bank of|nation of|band of)\s+[a-z]+(?:\s+[a-z]+)?$/i;

/**
 * Academic degree abbreviations that must never mint education:/firm: stubs
 * when scraped from Wikipedia infobox `education` / `alma mater` fields
 * (e.g. "University of New South Wales (BCom)" wrongly spawned education:bcom).
 */
export const DEGREE_ONLY_RE =
	/^(B\.?A\.?S\.?|B\.?A\.?|B\.?S\.?|B\.?Sc\.?|B\.?Com\.?|B\.?B\.?A\.?|B\.?Eng\.?|B\.?E\.?|L\.?L\.?B\.?|LL\.?B\.?|M\.?A\.?|M\.?S\.?|M\.?Sc\.?|M\.?B\.?A\.?|M\.?Com\.?|M\.?Eng\.?|M\.?Ed\.?|M\.?E\.?|ME|M\.?P\.?A\.?|M\.?P\.?P\.?|MPAP|L\.?L\.?M\.?|LL\.?M\.?|J\.?D\.?|M\.?D\.?|Ph\.?D\.?|D\.?Phil\.?|Ed\.?D\.?|C\.?P\.?A\.?)$/i;

/** Expanded / spelled-out degree phrases that are also not institutions. */
const DEGREE_PHRASE_RE =
	/^(bachelor(?:'s)?(?:\s+of\s+(?:arts|science|applied\s+science|commerce|business(?:\s+administration)?|engineering|laws?))?|master(?:'s)?(?:\s+of\s+(?:arts|science|commerce|business(?:\s+administration)?|education|engineering|public\s+administration|public\s+policy|public\s+affairs(?:\s+and\s+policy)?|laws?))?|doctor(?:ate)?(?:\s+of\s+(?:philosophy|medicine|laws?|education))?|juris\s+doctor|doctor\s+of\s+philosophy)$/i;

const DEGREE_LABELS: Record<string, string> = {
	ba: 'Bachelor of Arts (B.A.)',
	'b.a': 'Bachelor of Arts (B.A.)',
	'b.a.': 'Bachelor of Arts (B.A.)',
	bas: 'Bachelor of Applied Science (B.A.S.)',
	'b.a.s': 'Bachelor of Applied Science (B.A.S.)',
	'b.a.s.': 'Bachelor of Applied Science (B.A.S.)',
	bs: 'Bachelor of Science (B.S.)',
	'b.s': 'Bachelor of Science (B.S.)',
	'b.s.': 'Bachelor of Science (B.S.)',
	bsc: 'Bachelor of Science (B.Sc.)',
	'b.sc': 'Bachelor of Science (B.Sc.)',
	'b.sc.': 'Bachelor of Science (B.Sc.)',
	bcom: 'Bachelor of Commerce (BCom)',
	'b.com': 'Bachelor of Commerce (BCom)',
	'b.com.': 'Bachelor of Commerce (BCom)',
	bba: 'Bachelor of Business Administration (BBA)',
	'b.b.a': 'Bachelor of Business Administration (BBA)',
	'b.b.a.': 'Bachelor of Business Administration (BBA)',
	beng: 'Bachelor of Engineering (B.Eng)',
	'b.eng': 'Bachelor of Engineering (B.Eng)',
	'b.eng.': 'Bachelor of Engineering (B.Eng)',
	llb: 'Bachelor of Laws (LL.B.)',
	'll.b': 'Bachelor of Laws (LL.B.)',
	'll.b.': 'Bachelor of Laws (LL.B.)',
	ma: 'Master of Arts (M.A.)',
	'm.a': 'Master of Arts (M.A.)',
	'm.a.': 'Master of Arts (M.A.)',
	ms: 'Master of Science (M.S.)',
	'm.s': 'Master of Science (M.S.)',
	'm.s.': 'Master of Science (M.S.)',
	msc: 'Master of Science (M.Sc.)',
	'm.sc': 'Master of Science (M.Sc.)',
	'm.sc.': 'Master of Science (M.Sc.)',
	mba: 'Master of Business Administration (MBA)',
	'm.b.a': 'Master of Business Administration (MBA)',
	'm.b.a.': 'Master of Business Administration (MBA)',
	mcom: 'Master of Commerce (MCom)',
	'm.com': 'Master of Commerce (MCom)',
	'm.com.': 'Master of Commerce (MCom)',
	meng: 'Master of Engineering (M.Eng.)',
	'm.eng': 'Master of Engineering (M.Eng.)',
	'm.eng.': 'Master of Engineering (M.Eng.)',
	me: 'Master of Engineering (M.E.)',
	'm.e': 'Master of Engineering (M.E.)',
	'm.e.': 'Master of Engineering (M.E.)',
	med: 'Master of Education (M.Ed.)',
	'm.ed': 'Master of Education (M.Ed.)',
	'm.ed.': 'Master of Education (M.Ed.)',
	mpa: 'Master of Public Administration (MPA)',
	'm.p.a': 'Master of Public Administration (MPA)',
	'm.p.a.': 'Master of Public Administration (MPA)',
	mpp: 'Master of Public Policy (MPP)',
	'm.p.p': 'Master of Public Policy (MPP)',
	'm.p.p.': 'Master of Public Policy (MPP)',
	mpap: 'Master of Public Administration and Policy (MPAP)',
	llm: 'Master of Laws (LL.M.)',
	'll.m': 'Master of Laws (LL.M.)',
	'll.m.': 'Master of Laws (LL.M.)',
	jd: 'Juris Doctor (J.D.)',
	'j.d': 'Juris Doctor (J.D.)',
	'j.d.': 'Juris Doctor (J.D.)',
	md: 'Doctor of Medicine (M.D.)',
	'm.d': 'Doctor of Medicine (M.D.)',
	'm.d.': 'Doctor of Medicine (M.D.)',
	phd: 'Doctor of Philosophy (Ph.D.)',
	'ph.d': 'Doctor of Philosophy (Ph.D.)',
	'ph.d.': 'Doctor of Philosophy (Ph.D.)',
	dphil: 'Doctor of Philosophy (D.Phil.)',
	'd.phil': 'Doctor of Philosophy (D.Phil.)',
	'd.phil.': 'Doctor of Philosophy (D.Phil.)',
	edd: 'Doctor of Education (Ed.D.)',
	'ed.d': 'Doctor of Education (Ed.D.)',
	'ed.d.': 'Doctor of Education (Ed.D.)',
	cpa: 'Certified Public Accountant (CPA)',
	'c.p.a': 'Certified Public Accountant (CPA)',
	'c.p.a.': 'Certified Public Accountant (CPA)',
};

function degreeLookupKey(raw: string): string {
	return String(raw || '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '')
		.replace(/\./g, '');
}

/** Strip quarantine / stub parentheticals before degree-token tests. */
function stripDegreeStubNoise(name: string): string {
	return String(name || '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\s*\((?:quarantined[^)]*|degree(?:\s+only)?(?:\s+stub)?[^)]*|stub[^)]*)\)\s*$/i, '')
		.trim();
}

/** True when `name` is only an academic degree token/phrase, not an institution. */
export function isAcademicDegreeOnlyToken(name: string): boolean {
	const s = stripDegreeStubNoise(name);
	if (!s) return true;
	if (DEGREE_ONLY_RE.test(s)) return true;
	if (DEGREE_PHRASE_RE.test(s)) return true;
	// Dotted forms like "L.L.M" / "M.E." collapse to llm / me via degreeLookupKey.
	if (DEGREE_LABELS[degreeLookupKey(s)]) return true;
	return false;
}

/**
 * Infobox / OCR phrases that encode a credential sentence, not an institution
 * (e.g. "Earned J.D. from University of Oklahoma").
 */
export function isEducationCredentialPhraseStub(name: string): boolean {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return false;
	if (/^(?:earned|received|completed|holds|obtained|was\s+awarded|graduated)\b/i.test(s)) return true;
	if (
		/\b(?:j\.?d\.?|ph\.?d\.?|m\.?b\.?a\.?|m\.?e\.?|m\.?s\.?|b\.?s\.?|b\.?a\.?|ll\.?m\.?|l\.?l\.?m\.?)\b/i.test(s) &&
		/\bfrom\b/i.test(s) &&
		/\b(?:university|college|school|institute|academy)\b/i.test(s)
	) {
		return true;
	}
	return false;
}

/** Masonic / fraternal lodges must not live under education:* (they are nonprofit). */
export function looksLikeFraternalLodgeNotSchool(name: string): boolean {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!/\blodge\b/i.test(s)) return false;
	return /\b(?:a\.?\s*f\.?\s*&?\s*a\.?\s*m\.?|f\.?\s*&?\s*a\.?\s*m\.?|masonic|eastern\s+star|o\.?\s*e\.?\s*s\.?|order\s+of\s+the\s+eastern\s+star)\b/i.test(
		s,
	);
}

/**
 * Congregations / dioceses / houses of worship belong under education:*
 * (filing_regime church_508c1a) — NOT nonprofit Form 990 lane.
 * Faith-affiliated operating charities (Church World Service, * Church Aid) stay nonprofit.
 */
export function looksLikeChurchCongregation(name: string): boolean {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return false;
	// Fraternal / civic lodges that use "Temple" as city or lodge-hall language — stay nonprofit.
	if (
		/\b(?:a\.?\s*f\.?\s*&?\s*a\.?\s*m\.?|masonic|scottish\s+rite|eastern\s+star|elks|odd\s+fellows|moose\s+lodge|shriners?)\b/i.test(
			s,
		) ||
		/\blodge\s+no\.?\s*\d+/i.test(s)
	) {
		return false;
	}
	// Operating charities / hospitals / schools / museums that merely include "Church"/"Temple".
	if (
		/\b(?:church|parish|diocese|synagogue|mosque|temple|cathedral)\b.+\b(?:aid|relief|service|services|foundation|hospital|clinic|charity|world\s+service|development|college|university|academy|school|museum|genealogy)\b/i.test(
			s,
		)
	) {
		return false;
	}
	if (
		/\b(?:aid|relief|service|services|foundation|hospital|world\s+service|college|university|museum|genealogy)\b.+\b(?:church|parish|diocese|temple)\b/i.test(
			s,
		)
	) {
		return false;
	}
	// City-of-Temple TX parenthetical — not a synagogue (e.g. "… Center (Temple)").
	if (/\([^)]*\btemple\b[^)]*\)/i.test(s) && !/\b(?:emanu|beth|israel|shalom|judea|synagogue)\b/i.test(s)) {
		return false;
	}
	// Church/state advocacy — not a house of worship (e.g. Americans United for Separation of Church and State).
	if (/\bseparation\s+of\s+church\s+and\s+state\b/i.test(s) || /\bamericans\s+united\b/i.test(s)) {
		return false;
	}
	if (/\b(?:church|parish|diocese|synagogue|mosque|cathedral|basilica|congregation)\b/i.test(s)) {
		return true;
	}
	// Synagogue / house-of-worship "Temple X" (not lodge, not city parenthetical).
	if (/\btemple\b/i.test(s)) {
		return true;
	}
	// Denominational labels without school/hospital/foundation/mission cues.
	if (
		/\b(?:baptist|methodist|presbyterian|lutheran|episcopal|catholic|orthodox|mennonite|brethren|pentecostal|latter[- ]day\s+saints|\blds\b|unitarian|congregational|moravian|nazarene|adventist)\b/i.test(
			s,
		) &&
		!/\b(?:university|college|school|hospital|clinic|foundation|association|league|aid|relief|service|services|mission|board|charity|medical|outreach|broadcasting|federation|fellowship|project|network|fund)\b/i.test(
			s,
		)
	) {
		return true;
	}
	return false;
}

/** Refuse nonprofit:* mint for congregations — reclassify to education. */
export function shouldRefuseNonprofitForChurch(name: string): boolean {
	return looksLikeChurchCongregation(name);
}

/** Normalize IRS EIN to XX-XXXXXXX when 9 digits are present; otherwise null. */
export function normalizeIrsEin(raw: string | null | undefined): string | null {
	const digits = String(raw || '').replace(/\D/g, '');
	if (digits.length !== 9) return null;
	return `${digits.slice(0, 2)}-${digits.slice(2)}`;
}

/**
 * TEOS / ProPublica name-search normalization: strip leading "The" and trailing
 * bare "Foundation" for query variants while preserving the legal name separately.
 */
export function normalizeNonprofitSearchName(raw: string): string {
	return String(raw || '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^the\s+/i, '')
		.replace(/\s+foundation\.?$/i, '')
		.trim();
}

/** IRS EO BMF / ProPublica subsection code → 501(c)(N) label. */
export function irsSubsectionLabel(code: string | number | null | undefined): string | null {
	const n = String(code ?? '').replace(/\D/g, '');
	if (!n) return null;
	const num = String(Number(n));
	if (!num || num === 'NaN') return null;
	return `501(c)(${num})`;
}

/**
 * EO BMF FOUNDATION code → public_charity vs private_foundation (routing only).
 * 02–04 / 09–14-ish private; 10/15/16 common public-charity buckets.
 */
export function irsFoundationKind(code: string | number | null | undefined): 'public_charity' | 'private_foundation' | 'unknown' {
	const n = String(code ?? '').replace(/\D/g, '');
	if (!n) return 'unknown';
	const v = Number(n);
	if ([2, 3, 4, 9, 11, 12, 13, 14].includes(v)) return 'private_foundation';
	if ([10, 15, 16, 17, 21, 22].includes(v)) return 'public_charity';
	return 'unknown';
}

/** NTEE major-group letter A–Z only — never hard-filter on granular sub-codes. */
export function nteeMajorLetter(ntee: string | null | undefined): string | null {
	const m = String(ntee || '')
		.trim()
		.toUpperCase()
		.match(/^([A-Z])/);
	return m ? m[1] : null;
}

/**
 * Map IRS EO BMF STATUS → profile archive flag + taxExemptStatus metadata.
 * Auto-revocation is usually surfaced via ProPublica `revocation`; BMF STATUS 01 = active exemption.
 */
export function mapIrsEoBmfStatus(code: string | null | undefined): {
	profileStatus: 'active' | 'archived';
	taxExemptStatus: 'active' | 'revoked' | 'inactive' | 'unknown';
} {
	const c = String(code || '').trim();
	if (c === '01') return { profileStatus: 'active', taxExemptStatus: 'active' };
	if (!c) return { profileStatus: 'active', taxExemptStatus: 'unknown' };
	// Non-01 BMF rows are kept as archived profile but not deleted — preserve historical edges.
	return { profileStatus: 'archived', taxExemptStatus: 'inactive' };
}

/** Bare academic fields / majors without an institution — not education:* nodes. */
const FIELD_OF_STUDY_ONLY_RE =
	/^(?:(?:mechanical|electrical|civil|chemical|computer|software|petroleum|industrial|biomedical|aerospace|nuclear|environmental)\s+engineering|biology|chemistry|physics|mathematics|history|english|economics|finance|accounting|nursing|psychology|sociology|anthropology|political\s+science|computer\s+science|business\s+administration|public\s+administration|public\s+policy)$/i;

export function isFieldOfStudyOnlyToken(name: string): boolean {
	const s = stripDegreeStubNoise(name);
	return FIELD_OF_STUDY_ONLY_RE.test(s);
}

/** Refuse education:* mint for degrees, credential phrases, bare majors, or fraternal lodges. */
export function shouldRefuseEducationInstitutionMint(name: string): boolean {
	return (
		isAcademicDegreeOnlyToken(name) ||
		isEducationCredentialPhraseStub(name) ||
		isFieldOfStudyOnlyToken(name) ||
		looksLikeFraternalLodgeNotSchool(name)
	);
}

/** Pretty label for a degree abbreviation, e.g. BCom → "Bachelor of Commerce (BCom)". */
export function formatAcademicDegreeLabel(raw: string): string {
	const s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	const mapped = DEGREE_LABELS[degreeLookupKey(s)];
	if (mapped) return mapped;
	if (DEGREE_PHRASE_RE.test(s)) {
		return s.replace(/\b\w/g, (c) => c.toUpperCase());
	}
	return s;
}

/**
 * Pull parenthetical degree tokens from an education infobox item
 * ("University of New South Wales (BCom)" → ["BCom"]).
 */
export function extractParentheticalDegrees(raw: string): string[] {
	const out: string[] = [];
	const re = /\(([^)]+)\)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(String(raw || '')))) {
		for (const part of String(m[1] || '').split(/[,;/|]+/)) {
			const tok = part.trim();
			if (tok && isAcademicDegreeOnlyToken(tok)) out.push(tok);
		}
	}
	return out;
}

/** Strip parenthetical degree suffixes; leave other parentheticals to the caller. */
export function stripParentheticalDegrees(raw: string): string {
	return String(raw || '')
		.replace(/\(([^)]+)\)/g, (_whole, inner: string) => {
			const parts = String(inner || '')
				.split(/[,;/|]+/)
				.map((p) => p.trim())
				.filter(Boolean);
			if (parts.length && parts.every((p) => isAcademicDegreeOnlyToken(p))) return ' ';
			return _whole;
		})
		.replace(/\s+/g, ' ')
		.trim();
}

/** Literal null/empty address artifacts (e.g. auto-profile-pipeline raw `"Null"`). */
export function isJunkLocationRaw(raw?: string | null): boolean {
	const t = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!t) return true;
	return /^(?:null|none|n\/?a|nil|undefined|unknown|-|—|–|\.+)$/i.test(t);
}

export function isTooGenericLocation(loc: {
	raw?: string | null;
	city?: string | null;
	county?: string | null;
	state?: string | null;
}): boolean {
	if (isJunkLocationRaw(loc.raw)) return true;
	if (loc.city || loc.county || loc.state) return false;
	const raw = String(loc.raw || '').replace(/\s+/g, ' ').trim();
	if (!raw) return true;
	return GENERIC_COUNTRY_ONLY_RE.test(raw);
}

const LOCATION_ROLE_PRIORITY: Record<string, number> = {
	hq: 7,
	residence: 6,
	birthplace: 5,
	branch: 4,
	event_site: 3,
	jurisdiction: 2,
	corridor: 2,
	associated: 1,
};

/**
 * Collapse key for near-identical street addresses that differ only by trailing
 * country name/ISO, punctuation, or whitespace (e.g. Shelbourne…D04 A4E0 vs
 * Shelbourne…D04 A4E0, Ireland). Used by addLocation and header display dedupe.
 */
const TRAILING_COUNTRY_TOKEN_RE =
	/(?:,\s*)?\b(?:united states(?: of america)?|u\.?s\.?a?\.?|republic of ireland|ireland|united kingdom|great britain|england|scotland|wales|northern ireland|canada|australia|germany|france|japan|china|hong kong|singapore|switzerland|luxembourg|netherlands|belgium|spain|italy|sweden|norway|denmark|finland|austria|new zealand|ie|gb|uk|us|usa|ca|au|de|fr|jp|cn|hk|sg|ch|lu|nl|be|es|it|se|no|dk|fi|at|nz)\b\s*/gi;

export function nearAddressCollapseKey(raw: string | null | undefined): string {
	let s = String(raw || '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	for (let i = 0; i < 4; i++) {
		const next = s
			.replace(TRAILING_COUNTRY_TOKEN_RE, ' ')
			.replace(/[,\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (next === s) break;
		s = next;
	}
	return normalizeText(s);
}

const STREET_TYPE_ABBR: Record<string, string> = {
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
	yards: 'yards',
};

/**
 * Building-level collapse key: house# + street line (before first comma), suite-stripped.
 * Collapses "50 Hudson Yards, NY" into "50 Hudson Yards, New York, NY 10001" when
 * state/city are compatible. Empty when no digit (city-only rows).
 */
export function nearAddressBuildingKey(raw: string | null | undefined): string {
	const full = collapseDuplicateStreetSuffix(raw);
	if (!full || !/\d/.test(full)) return '';
	let street = (full.split(',')[0] || full)
		.replace(
			/\b(?:suite|ste\.?|unit|apt\.?|apartment|floor|fl\.?|room|rm\.?|bldg\.?|building|#)\s*[#.]?\s*[a-z0-9-]+\b/gi,
			' ',
		)
		.replace(/[.,#]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
	const toks = street
		.split(' ')
		.filter(Boolean)
		.map((tok) => STREET_TYPE_ABBR[tok] || tok);
	// Drop consecutive duplicate street-type tokens (drive drive → dr).
	const collapsed: string[] = [];
	for (const tok of toks) {
		const prev = collapsed[collapsed.length - 1];
		if (prev && prev === tok && STREET_TYPE_ABBR[tok]) continue;
		collapsed.push(tok);
	}
	street = collapsed.join(' ');
	return normalizeText(street);
}

/** True when two address raws share house#+street and do not conflict on state/city. */
export function addressesShareBuilding(
	aRaw: string | null | undefined,
	bRaw: string | null | undefined,
	aMeta?: { city?: string | null; state?: string | null },
	bMeta?: { city?: string | null; state?: string | null },
): boolean {
	const ak = nearAddressBuildingKey(aRaw);
	const bk = nearAddressBuildingKey(bRaw);
	if (!ak || !bk || ak !== bk) return false;
	const stateOf = (raw: string, meta?: { state?: string | null }) => {
		const fromMeta = String(meta?.state || '').trim().toLowerCase();
		if (fromMeta) return fromMeta;
		const m = String(raw || '').match(/\b([A-Z]{2})\b(?:\s+\d{5})?\s*$/i);
		return m ? m[1].toLowerCase() : '';
	};
	const cityOf = (raw: string, meta?: { city?: string | null }) => {
		const fromMeta = String(meta?.city || '').trim().toLowerCase();
		if (fromMeta) return fromMeta;
		const parts = String(raw || '')
			.split(',')
			.map((p) => p.trim())
			.filter(Boolean);
		if (parts.length >= 3) return parts[1].toLowerCase();
		return '';
	};
	const aState = stateOf(String(aRaw || ''), aMeta);
	const bState = stateOf(String(bRaw || ''), bMeta);
	if (aState && bState && aState !== bState) return false;
	const aCity = cityOf(String(aRaw || ''), aMeta);
	const bCity = cityOf(String(bRaw || ''), bMeta);
	if (aCity && bCity && normalizeText(aCity) !== normalizeText(bCity)) return false;
	return true;
}

/**
 * Deduplicate locations consistently:
 * 1. Normalize every address via `normalizeLocationRecord`.
 * 2. Merge exact duplicates (keeping highest-priority role).
 * 3. Drop generic city-only rows (e.g. "New York, NY" or "Brooklyn, NY") when a more specific
 *    street/neighborhood address in the exact same city/state (e.g. "30 Park Place, New York, NY"
 *    or "Bedford-Stuyvesant, Brooklyn, NY") is already present.
 */
export function deduplicateLocations<
	T extends {
		raw: string;
		city: string | null;
		county: string | null;
		state: string | null;
		country: string | null;
		geoKey: string;
		role: string;
	},
>(locations: T[]): T[] {
	// Step 1 & 2: Normalize and dedupe exact normalized address string (dropping bare generic country-only rows like "USA")
	const byExact = new Map<string, T>();
	for (const loc of locations) {
		const norm = normalizeLocationRecord(loc);
		if (isTooGenericLocation(norm)) continue;
		const normalizedLoc: T = {
			...loc,
			raw: norm.raw,
			city: norm.city,
			county: norm.county,
			state: norm.state,
			country: norm.country,
			geoKey: norm.geoKey,
		};
		const key = normalizeText(norm.raw);
		if (!key) continue;
		const existing = byExact.get(key);
		if (!existing) {
			byExact.set(key, normalizedLoc);
		} else {
			const exPri = LOCATION_ROLE_PRIORITY[existing.role] || 0;
			const newPri = LOCATION_ROLE_PRIORITY[normalizedLoc.role] || 0;
			if (newPri > exPri) {
				byExact.set(key, normalizedLoc);
			}
		}
	}

	const unique = [...byExact.values()];

	// Step 2b: Collapse same building (house# + street) when one row is a thin truncation
	// e.g. "50 Hudson Yards, NY" vs "50 Hudson Yards, New York, NY 10001".
	const byBuilding = new Map<string, T>();
	const noBuilding: T[] = [];
	for (const loc of unique) {
		const bKey = nearAddressBuildingKey(loc.raw);
		if (!bKey) {
			noBuilding.push(loc);
			continue;
		}
		// Bucket by building + role so hq vs branch of same street can coexist if intentional
		const bucket = `${loc.role || ''}|${bKey}`;
		const existing = byBuilding.get(bucket);
		if (!existing) {
			byBuilding.set(bucket, loc);
			continue;
		}
		if (
			!addressesShareBuilding(
				existing.raw,
				loc.raw,
				{ city: existing.city, state: existing.state },
				{ city: loc.city, state: loc.state },
			)
		) {
			// State/city conflict — keep both under distinct keys
			noBuilding.push(loc);
			continue;
		}
		const exScore = scoreLocationCompleteness(existing);
		const newScore = scoreLocationCompleteness(loc);
		const exPri = LOCATION_ROLE_PRIORITY[existing.role] || 0;
		const newPri = LOCATION_ROLE_PRIORITY[loc.role] || 0;
		if (newScore > exScore || (newScore === exScore && newPri > exPri) || (newScore === exScore && loc.raw.length > existing.raw.length)) {
			byBuilding.set(bucket, loc);
		}
	}
	const afterBuilding = [...byBuilding.values(), ...noBuilding];

	// Step 3: Identify city/state buckets that already have a specific street/neighborhood address (3+ comma parts)
	const specificGeoKeys = new Set<string>();
	for (const loc of afterBuilding) {
		const commaParts = loc.raw.split(',').map((p) => p.trim()).filter(Boolean);
		if (commaParts.length >= 3 && loc.geoKey && !loc.geoKey.startsWith('raw:')) {
			specificGeoKeys.add(loc.geoKey);
		}
	}

	const pruned = afterBuilding.filter((loc) => {
		const commaParts = loc.raw.split(',').map((p) => p.trim()).filter(Boolean);
		// Drop generic "City, ST" (2 parts) when we already have "<Street/Neighborhood>, City, ST" in the same geoKey
		if (commaParts.length <= 2 && specificGeoKeys.has(loc.geoKey)) {
			return false;
		}
		return true;
	});

	// Sort: digit street first, then hq/residence role, then longer raw, then alpha
	pruned.sort((a, b) => {
		const scoreDiff = scoreLocationCompleteness(b) - scoreLocationCompleteness(a);
		if (scoreDiff !== 0) return scoreDiff;
		return a.raw.localeCompare(b.raw);
	});

	return pruned;
}

/**
 * Parse a loose US "City, ST 12345" address string into structured parts.
 */
export function parseAddressParts(raw: string): {
	city: string | null;
	county: string | null;
	state: string | null;
	country: string | null;
} {
	const norm = normalizeLocationRecord({ raw });
	return {
		city: norm.city,
		county: norm.county,
		state: norm.state,
		country: norm.country,
	};
}

/**
 * Normalize ISO-ish dates into YYYY-MM-DD, YYYY-MM, or YYYY + precision.
 */
export function normalizeIsoDate(raw?: string | null): {
	date: string | null;
	precision: 'day' | 'month' | 'year' | 'unknown';
} {
	const s = String(raw || '').trim();
	if (!s) return { date: null, precision: 'unknown' };

	const MONTH_NAME_TO_INDEX: Record<string, string> = {
		jan: '01',
		january: '01',
		feb: '02',
		february: '02',
		mar: '03',
		march: '03',
		apr: '04',
		april: '04',
		may: '05',
		jun: '06',
		june: '06',
		jul: '07',
		july: '07',
		aug: '08',
		august: '08',
		sep: '09',
		sept: '09',
		september: '09',
		oct: '10',
		october: '10',
		nov: '11',
		november: '11',
		dec: '12',
		december: '12',
	};

	// Prefer ISO YYYY-MM-DD first so "1906-06-05" is not misread as US order.
	const dayMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (dayMatch) return { date: `${dayMatch[1]}-${dayMatch[2]}-${dayMatch[3]}`, precision: 'day' };

	const isoEmbedded = s.match(/(\d{4})-(\d{2})-(\d{2})/);
	if (isoEmbedded && !/^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(s) && !/^[A-Za-z]/.test(s)) {
		return { date: `${isoEmbedded[1]}-${isoEmbedded[2]}-${isoEmbedded[3]}`, precision: 'day' };
	}

	// Long display form: November 26, 2026 / Nov 26, 2026
	const longDay = s.match(
		/^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),?\s+(\d{4})$/i,
	);
	if (longDay) {
		const mm = MONTH_NAME_TO_INDEX[longDay[1].toLowerCase().replace(/\.$/, '')];
		const dd = Number(longDay[2]);
		if (mm && dd >= 1 && dd <= 31) {
			return { date: `${longDay[3]}-${mm}-${String(dd).padStart(2, '0')}`, precision: 'day' };
		}
	}

	// Month + year: November 2026 / Nov 2026
	const longMonth = s.match(
		/^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{4})$/i,
	);
	if (longMonth) {
		const mm = MONTH_NAME_TO_INDEX[longMonth[1].toLowerCase().replace(/\.$/, '')];
		if (mm) return { date: `${longMonth[2]}-${mm}`, precision: 'month' };
	}

	const slashMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	if (slashMatch) {
		const mm = slashMatch[1].padStart(2, '0');
		const dd = slashMatch[2].padStart(2, '0');
		return { date: `${slashMatch[3]}-${mm}-${dd}`, precision: 'day' };
	}

	// Preferred typed form MM-DD-YYYY (e.g. 11-26-2026)
	const usDashMatch = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
	if (usDashMatch) {
		const mm = Number(usDashMatch[1]);
		const dd = Number(usDashMatch[2]);
		if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
			return {
				date: `${usDashMatch[3]}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
				precision: 'day',
			};
		}
	}

	// Compact MMDDYYYY (e.g. 11262026 → 2026-11-26)
	const compact = s.match(/^(\d{2})(\d{2})(\d{4})$/);
	if (compact) {
		const mm = Number(compact[1]);
		const dd = Number(compact[2]);
		const yyyy = Number(compact[3]);
		if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 && yyyy >= 1600 && yyyy <= 2100) {
			return {
				date: `${compact[3]}-${compact[1]}-${compact[2]}`,
				precision: 'day',
			};
		}
	}

	const monthMatch = s.match(/^(\d{4})-(\d{2})$/);
	if (monthMatch) {
		const mm = Number(monthMatch[2]);
		if (mm >= 1 && mm <= 12) return { date: `${monthMatch[1]}-${monthMatch[2]}`, precision: 'month' };
	}

	// Bare BCE / astronomical year: -2400, -002200 (must beat embedded-CE matcher so
	// "-2400" is not misread as future year 2400 and refused on historic_event cards).
	const bceYearMatch = s.match(/^-(\d{1,4})$/);
	if (bceYearMatch) {
		const y = Number(bceYearMatch[1]);
		if (y >= 1 && y <= 9999) {
			return { date: `-${String(y).padStart(4, '0')}`, precision: 'year' };
		}
	}

	// Bare CE year 1–9999 (historic_event cards often use year-only; day detail lives in timeline).
	const yearMatch = s.match(/^(\d{1,4})$/);
	if (yearMatch) {
		const y = Number(yearMatch[1]);
		if (y >= 1 && y <= 9999) {
			return { date: String(y).padStart(4, '0'), precision: 'year' };
		}
	}

	// Embedded 3–4 digit CE year in free text (prefer 4-digit when present).
	const yearEmbedded4 = s.match(/\b([1-9]\d{3})\b/);
	if (yearEmbedded4) {
		const y = Number(yearEmbedded4[1]);
		if (y >= 1 && y <= 9999) return { date: String(y).padStart(4, '0'), precision: 'year' };
	}
	const yearEmbedded3 = s.match(/\b([1-9]\d{2})\b/);
	if (yearEmbedded3 && !/\d{4}/.test(s)) {
		const y = Number(yearEmbedded3[1]);
		if (y >= 100 && y <= 999) return { date: String(y).padStart(4, '0'), precision: 'year' };
	}

	return { date: null, precision: 'unknown' };
}

/** Default calendar TZ for "today" comparisons (server may run UTC; profiles use local research day). */
export const PROFILE_CALENDAR_TZ = 'America/Chicago';

/**
 * Local calendar date as YYYY-MM-DD in the given IANA time zone.
 * Avoids UTC-midnight flipping the day relative to Central.
 */
export function localCalendarDateIso(
	timeZone: string = PROFILE_CALENDAR_TZ,
	at: Date = new Date(),
): string {
	try {
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
		}).formatToParts(at);
		const y = parts.find((p) => p.type === 'year')?.value;
		const m = parts.find((p) => p.type === 'month')?.value;
		const d = parts.find((p) => p.type === 'day')?.value;
		if (y && m && d) return `${y}-${m}-${d}`;
	} catch {
		/* fall through */
	}
	const y = at.getFullYear();
	const m = String(at.getMonth() + 1).padStart(2, '0');
	const d = String(at.getDate()).padStart(2, '0');
	return `${y}-${m}-${d}`;
}

/**
 * True when the ISO-ish date is strictly after the local calendar today.
 * Year-only `2027` is after today in 2026; year-only `2026` is not (year still in progress).
 * Month-only `2026-12` is not after today on 2026-12-09; `2027-01` is.
 */
export function isIsoDateAfterLocalToday(
	raw: string | null | undefined,
	timeZone: string = PROFILE_CALENDAR_TZ,
	at: Date = new Date(),
): boolean {
	const { date, precision } = normalizeIsoDate(raw);
	if (!date) return false;
	const today = localCalendarDateIso(timeZone, at);
	if (precision === 'year') {
		return Number(date) > Number(today.slice(0, 4));
	}
	if (precision === 'month') {
		return date > today.slice(0, 7);
	}
	return date > today;
}

/**
 * True when the ISO-ish date is at least `years` calendar years before local today
 * (America/Chicago by default). Year-only uses Jan 1; month-only uses the 1st.
 * Used to treat older historic_event cards as chronologies that may split dates.
 */
export function isIsoDateAtLeastYearsBeforeToday(
	raw: string | null | undefined,
	years: number = 1,
	timeZone: string = PROFILE_CALENDAR_TZ,
	at: Date = new Date(),
): boolean {
	const { date, precision } = normalizeIsoDate(raw);
	if (!date || !(years > 0)) return false;
	const today = localCalendarDateIso(timeZone, at);
	const [ty, tm, td] = today.split('-').map((x) => Number(x));
	if (!ty || !tm || !td) return false;
	const cutoff = `${ty - years}-${String(tm).padStart(2, '0')}-${String(td).padStart(2, '0')}`;
	const eventDay =
		precision === 'year' ? `${date}-01-01`
		: precision === 'month' ? `${date}-01`
		: date;
	return eventDay <= cutoff;
}

/**
 * Keep a sourced startDate only when it is not ahead of local today; otherwise null.
 */
export function clampStartDateNotAfterToday(
	raw: string | null | undefined,
	timeZone: string = PROFILE_CALENDAR_TZ,
	at: Date = new Date(),
): string | null {
	const { date } = normalizeIsoDate(raw);
	if (!date) return null;
	if (isIsoDateAfterLocalToday(date, timeZone, at)) return null;
	return date;
}

/**
 * Active/pinned orgs must not carry endDate equal to startDate (treats a living
 * firm as one-day/defunct). Returns null endDate in that case; otherwise the
 * normalized endDate. Used by enrich + updateProfileFields so Ollama/wiki
 * hydrates cannot re-pin start=end on open companies (e.g. Verizon 2000-06-30).
 */
export function sanitizeActiveOrgEndDate(input: {
	profileType?: string | null;
	status?: string | null;
	startDate?: string | null;
	endDate?: string | null;
}): string | null {
	const endRaw = input.endDate != null ? String(input.endDate).trim() : '';
	if (!endRaw) return null;
	const end = normalizeIsoDate(endRaw).date || endRaw;
	const type = String(input.profileType || '').trim();
	const status = String(input.status || '').trim();
	const orgLike = type === 'firm' || type === 'government' || type === 'structure';
	const openStatus = !status || status === 'active' || status === 'pinned';
	if (!orgLike || !openStatus) return end;
	const startRaw = input.startDate != null ? String(input.startDate).trim() : '';
	if (!startRaw) return end;
	const start = normalizeIsoDate(startRaw).date || startRaw;
	if (start === end) return null;
	// Also reject year-only equality when start is a fuller ISO of the same year
	// (e.g. start 2000-06-30 vs end 2000) — still looks like a mistaken defunct stamp.
	const startY = start.slice(0, 4);
	const endY = end.slice(0, 4);
	if (/^\d{4}$/.test(end) && startY === endY && start.length > 4) return null;
	if (/^\d{4}$/.test(start) && startY === endY && end.length > 4) return null;
	return end;
}

/**
 * Convert an ISO-ish date (YYYY-MM-DD / YYYY-MM / YYYY) to epoch days for gap math.
 */
export function dateToEpochDays(dateStr: string | null | undefined): number | null {
	if (!dateStr) return null;
	const s = String(dateStr).trim();
	let iso = s;
	if (/^\d{4}$/.test(s)) iso = `${s}-06-15`;
	else if (/^\d{4}-\d{2}$/.test(s)) iso = `${s}-15`;
	else if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
	const ms = Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
	if (!Number.isFinite(ms)) return null;
	return Math.floor(ms / 86_400_000);
}

/**
 * Build safe FTS5 OR query tokens from arbitrary text.
 */
/** Digits of an IRS EIN. Hyphens and spaces do not make two EINs different. */
export function irsEinDigits(value: string | null | undefined): string {
	const digits = String(value || '').replace(/\D/g, '');
	return digits.length >= 9 ? digits : '';
}

/**
 * True when both sides have at least one IRS EIN and none of those EINs match.
 * A shared Wikidata ID (or other soft identifier) is not a stronger indicator
 * in that case. An empty side is not a conflict.
 */
export function irsEinSetsConflict(
	left: Iterable<string> | null | undefined,
	right: Iterable<string> | null | undefined,
): boolean {
	const a = new Set<string>();
	for (const value of left || []) {
		const digits = irsEinDigits(value);
		if (digits) a.add(digits);
	}
	if (!a.size) return false;
	let sawRight = false;
	for (const value of right || []) {
		const digits = irsEinDigits(value);
		if (!digits) continue;
		sawRight = true;
		if (a.has(digits)) return false;
	}
	return sawRight;
}

export function formatIrsEin(value: string | null | undefined): string {
	const digits = irsEinDigits(value) || String(value || '').replace(/\D/g, '');
	if (digits.length === 9) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
	return String(value || '').trim();
}

const FTS_STOPWORDS = new Set(["in", "of", "the", "and", "for", "to", "at", "by", "on", "or", "an", "as", "is", "de", "la", "le", "el"]);

/**
 * Parse profiles search strings that pin a FINRA/SEC CRD, e.g.
 * `Timothy Duane Wilcox :: CRD# 2396536`, `CRD# 2396536`, `CRD 2396536`, or bare `2396536`.
 * When present, listProfiles exact-matches across all finra_crd identifiers + metadata.finraCrd.
 */
export type ProfilesSearchCrdHint = {
	crd: string;
	/** True when the query used an explicit CRD# / `:: CRD#` form (not bare digits alone). */
	explicit: boolean;
	/** Name text before `::` when using `Name :: CRD# N` form. */
	namePart: string | null;
};

export function extractFinraCrdFromSearchQuery(query: string): ProfilesSearchCrdHint | null {
	const raw = String(query || '').trim();
	if (!raw) return null;

	// Prefer `Name :: CRD# 1234567` / `Name :: 1234567` / `Name :: CRD 1234567`
	const dblColon = raw.match(/^(.*?)\s*::\s*(?:CRD\s*[#:]?\s*)?(\d{1,10})\s*$/i);
	if (dblColon?.[2]) {
		const namePart = String(dblColon[1] || '').trim();
		return { crd: dblColon[2], explicit: true, namePart: namePart || null };
	}

	// `CRD# 1234567` / `CRD #1234567` / `CRD: 1234567` anywhere in the string
	const labeled = raw.match(/(?:^|[^\dA-Za-z])CRD\s*[#:]?\s*(\d{1,10})(?!\d)/i);
	if (labeled?.[1]) {
		return { crd: labeled[1], explicit: true, namePart: null };
	}

	// Bare CRD digits only
	if (/^\d{1,10}$/.test(raw)) {
		return { crd: raw, explicit: false, namePart: null };
	}

	return null;
}

export function buildStrictFtsQuery(query: string): string {
	const rawTokens = String(query || "")
		.replace(/["'*^(){}[\]:]/g, " ")
		.split(/[^a-zA-Z0-9-]+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 2);
	const filtered = rawTokens.filter((t) => !FTS_STOPWORDS.has(t.toLowerCase()));
	const tokens = filtered.length > 0 ? filtered : rawTokens;
	const unique = [...new Set(tokens)].slice(0, 8);
	if (!unique.length) return "";
	return unique.map((t) => `"${t}"`).join(" AND ");
}

/**
 * Local FTS5 proximity — mirrors Google AROUND(X) for profiles search.
 * Node sqlite (3.54.x) rejects infix `NEAR/N`; use function form `NEAR("a" "b", N)`.
 * Use to trim hits where tokens co-occur far apart in long name/summary blobs.
 */
export function buildProximityFtsQuery(
	query: string,
	distance = 4,
): string {
	const rawTokens = String(query || '')
		.replace(/["'*^(){}[\]:]/g, ' ')
		.split(/[^a-zA-Z0-9-]+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 2);
	const filtered = rawTokens.filter((t) => !FTS_STOPWORDS.has(t.toLowerCase()));
	const tokens = [...new Set(filtered.length > 0 ? filtered : rawTokens)].slice(0, 6);
	if (tokens.length < 2) return tokens.length === 1 ? `"${tokens[0]}"` : '';
	const x = Math.max(1, Math.min(20, Math.floor(Number(distance) || 4)));
	// Function-form NEAR: NEAR("a" "b" "c", 4) — infix NEAR/4 is a syntax error on Node sqlite.
	return `NEAR(${tokens.map((t) => `"${t}"`).join(' ')}, ${x})`;
}

export function buildSafeFtsQuery(query: string): string {
	const rawTokens = String(query || '')
		.replace(/["'*^(){}[\]:]/g, ' ')
		.split(/[^a-zA-Z0-9-]+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 2);
	const unique = [...new Set(rawTokens)].slice(0, 10);
	if (!unique.length) return '';
	return unique.map((t) => `"${t}"`).join(' OR ');
}
