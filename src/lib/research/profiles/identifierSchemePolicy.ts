/**
 * Identifier scheme ↔ profile-type policy.
 *
 * Keeps registry IDs in the right bucket so person cards cannot pick up firm
 * filer keys (sec_cik, ticker, …) and narrative/geo cards cannot pick up
 * broker/tax registries that belong on actors.
 */
import type { IdentifierScheme, ProfileType } from '@/lib/research/profiles/types';

const PERSON: ProfileType = 'person';
const FIRM: ProfileType = 'firm';
const NONPROFIT: ProfileType = 'nonprofit';
const EDUCATION: ProfileType = 'education';
const MEDICAL: ProfileType = 'medical_hospital';
const GOVERNMENT: ProfileType = 'government';
const REGION: ProfileType = 'region';
const STRUCTURE: ProfileType = 'structure';
const HISTORIC: ProfileType = 'historic_event';

/** Org / institution actors that may hold tax / SOS / ROR-style IDs. */
const ORG_ACTORS: readonly ProfileType[] = [FIRM, NONPROFIT, EDUCATION, MEDICAL, GOVERNMENT];

/** Org actors + municipalities (region) that may hold an EIN. */
const EIN_TYPES: readonly ProfileType[] = [...ORG_ACTORS, REGION];

/** Market / SEC filer keys — firm only. */
const FIRM_MARKET: readonly ProfileType[] = [FIRM];

/** Research org identifiers. */
const ROR_TYPES: readonly ProfileType[] = [EDUCATION, NONPROFIT, FIRM, MEDICAL];

/** Universal locators — any profile type. */
const UNIVERSAL: readonly ProfileType[] = [
	PERSON,
	FIRM,
	NONPROFIT,
	EDUCATION,
	MEDICAL,
	GOVERNMENT,
	REGION,
	STRUCTURE,
	HISTORIC,
];

/**
 * Canonical allowed profile types per IdentifierScheme.
 * Schemes omitted here are treated as unknown and rejected.
 */
export const IDENTIFIER_SCHEME_ALLOWED_TYPES: Record<IdentifierScheme, readonly ProfileType[]> = {
	// Universal
	url: UNIVERSAL,
	wikidata: UNIVERSAL,
	source_id: UNIVERSAL,
	dossier_slug: UNIVERSAL,

	// Person identity / credentials
	orcid: [PERSON],
	isni: [PERSON],
	viaf: [PERSON],
	us_ssn: [PERSON],
	us_itin: [PERSON],
	national_id: [PERSON],
	us_passport: [PERSON],
	driver_license: [PERSON],

	// Person or org (national tax / healthcare)
	national_tin: [PERSON, FIRM, NONPROFIT, EDUCATION, MEDICAL],
	npi: [PERSON, MEDICAL, FIRM],

	// FINRA — individual CRD on person, org CRD on firm only (never cross-type)
	finra_crd: [PERSON, FIRM],

	// SEC / market — firm filer identity only
	sec_cik: FIRM_MARKET,
	parent_sec_cik: FIRM_MARKET,
	ticker: FIRM_MARKET,
	cusip: FIRM_MARKET,

	// Tax / SOS — orgs (+ municipal EIN on region)
	irs_ein: EIN_TYPES,
	tx_sos_file: ORG_ACTORS,
	ok_sos_file: ORG_ACTORS,
	ok_funeral_est: [FIRM, NONPROFIT, STRUCTURE],
	tx_funeral_est: [FIRM, NONPROFIT, STRUCTURE],
	google_place_id: [FIRM, NONPROFIT, STRUCTURE, REGION, GOVERNMENT, MEDICAL],
	tx_taxpayer: ORG_ACTORS,
	ror: ROR_TYPES,

	// Events / geophysical
	usgs_event: [HISTORIC, REGION],
	spc_om: [HISTORIC, REGION],

	// Land / filing instrument refs (parties on deeds)
	okcr_instrument: [PERSON, FIRM, NONPROFIT, REGION, GOVERNMENT],

	// Military installation / unit registries (typed — do not overload source_id)
	/** Physical installation / real-property site (RPAD / DoD site). */
	dod_site_id: [STRUCTURE, REGION, GOVERNMENT],
	/** Logistics / supply routing activity address (DoDAAD). */
	dodaac: [GOVERNMENT],
	/** Unit Identification Code — unit nodes; may rotate independently of the base. */
	uic: [GOVERNMENT],
	/** Defense Medical Information System facility ID. */
	dmis_id: [MEDICAL, GOVERNMENT],

	// Institutional facility registries (medical_hospital lane)
	cms_ccn: [MEDICAL],
	samhsa_id: [MEDICAL],
	hifld_id: [MEDICAL, STRUCTURE, GOVERNMENT],
	state_doc_id: [MEDICAL, GOVERNMENT],
	ojjdp_id: [MEDICAL, GOVERNMENT],
	state_license_id: [MEDICAL, NONPROFIT, GOVERNMENT],
	nrhp_id: [MEDICAL, STRUCTURE, EDUCATION, REGION, GOVERNMENT],

	// Government / public-authority registries
	agency_code: [GOVERNMENT],
	fips_code: [GOVERNMENT, REGION],
	iso_3166: [GOVERNMENT, REGION],
	sam_uei: [GOVERNMENT, FIRM, NONPROFIT, EDUCATION, MEDICAL],
	cage_code: [GOVERNMENT, FIRM],
};

/** Alias / legacy scheme names → canonical IdentifierScheme. */
export const IDENTIFIER_SCHEME_ALIASES: Record<string, IdentifierScheme> = {
	ein: 'irs_ein',
	cik: 'sec_cik',
	crd: 'finra_crd',
	parent_cik: 'parent_sec_cik',
	parentcik: 'parent_sec_cik',
	// Mainland China USCC taxonomy aliases → live source_id (value must be cn-uscc:{18})
	cn_uscc: 'source_id',
	uscc: 'source_id',
	usci: 'source_id',
	texas_sos: 'tx_sos_file',
	texas_sos_file: 'tx_sos_file',
	texas_taxpayer: 'tx_taxpayer',
	tx_sos: 'tx_sos_file',
	// Military / DoD registries
	rpad: 'dod_site_id',
	rpad_id: 'dod_site_id',
	dod_rpad: 'dod_site_id',
	real_property_site_id: 'dod_site_id',
	dod_activity_address_code: 'dodaac',
	unit_identification_code: 'uic',
	dmis: 'dmis_id',
	dmis_facility_id: 'dmis_id',
	ccn: 'cms_ccn',
	cms_certification_number: 'cms_ccn',
	medicare_ccn: 'cms_ccn',
	samhsa: 'samhsa_id',
	hifld: 'hifld_id',
	hifld_facility_id: 'hifld_id',
	facilityid: 'hifld_id',
	bop_code: 'state_doc_id',
	tdcj_unit: 'state_doc_id',
	ok_doc_id: 'state_doc_id',
	doc_facility_id: 'state_doc_id',
	ojjdp: 'ojjdp_id',
	jrfc_id: 'ojjdp_id',
	cjrp_id: 'ojjdp_id',
	tjjd_id: 'ojjdp_id',
	oja_id: 'ojjdp_id',
	childcare_license: 'state_license_id',
	state_childcare_id: 'state_license_id',
	nrhp: 'nrhp_id',
	nris: 'nrhp_id',
	fr_agency_id: 'agency_code',
	federal_register_agency: 'agency_code',
	usaspending_agency: 'agency_code',
	cfda: 'agency_code',
	assistance_listing: 'agency_code',
	fips: 'fips_code',
	iso3166: 'iso_3166',
	iso_code: 'iso_3166',
	uei: 'sam_uei',
	sam_gov_uei: 'sam_uei',
	cage: 'cage_code',
};

export type ResolveIdentifierSchemeResult =
	| {
			ok: true;
			scheme: IdentifierScheme;
			/** Present when an alias or bucket remap was applied. */
			remappedFrom?: string;
	  }
	| {
			ok: false;
			error: string;
			scheme: string;
			profileType: ProfileType;
			allowedTypes?: readonly ProfileType[];
	  };

function normalizeSchemeToken(raw: string): string {
	return String(raw || '')
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, '_');
}

/**
 * Resolve a requested scheme for a profile type.
 * Applies alias remaps, then enforces the allowed-type table.
 */
export function resolveIdentifierSchemeForProfileType(
	profileType: ProfileType | string,
	requestedScheme: string,
): ResolveIdentifierSchemeResult {
	const type = String(profileType || '').trim() as ProfileType;
	const raw = normalizeSchemeToken(requestedScheme);
	if (!raw) {
		return { ok: false, error: 'Identifier scheme is required', scheme: '', profileType: type };
	}

	let scheme: IdentifierScheme | undefined = IDENTIFIER_SCHEME_ALIASES[raw];
	let remappedFrom: string | undefined;
	if (scheme) {
		remappedFrom = raw;
	} else if (raw in IDENTIFIER_SCHEME_ALLOWED_TYPES) {
		scheme = raw as IdentifierScheme;
	}

	if (!scheme) {
		return {
			ok: false,
			error: `Unknown identifier scheme "${requestedScheme}"`,
			scheme: raw,
			profileType: type,
		};
	}

	const allowed = IDENTIFIER_SCHEME_ALLOWED_TYPES[scheme];
	if (!allowed || !allowed.includes(type)) {
		const hint =
			scheme === 'sec_cik' && type === 'person'
				? ' SEC CIK is a firm filer ID. Use parent_sec_cik only on firm subsidiaries, or link the person to the firm via employment/ownership — never store sec_cik on a person.'
				: scheme === 'ticker' && type === 'person'
					? ' Tickers belong on firm profiles.'
					: scheme === 'irs_ein' && type === 'person'
						? ' EIN is an organization tax ID — use firm/nonprofit/education/…, not person.'
						: scheme === 'finra_crd' && type !== 'person' && type !== 'firm'
							? ' FINRA CRD belongs only on person or firm profiles.'
							: '';
		return {
			ok: false,
			error: `Scheme "${scheme}" is not allowed on profile type "${type}". Allowed types: ${(allowed || []).join(', ') || '(none)'}.${hint}`,
			scheme,
			profileType: type,
			allowedTypes: allowed,
			...(remappedFrom ? {} : {}),
		};
	}

	return remappedFrom ? { ok: true, scheme, remappedFrom } : { ok: true, scheme };
}

/** Schemes the UI may offer when adding an identifier to this profile type. */
export function editableIdentifierSchemesForProfileType(
	profileType: ProfileType | string,
): IdentifierScheme[] {
	const type = String(profileType || '').trim() as ProfileType;
	const out: IdentifierScheme[] = [];
	for (const [scheme, allowed] of Object.entries(IDENTIFIER_SCHEME_ALLOWED_TYPES) as Array<
		[IdentifierScheme, readonly ProfileType[]]
	>) {
		if (allowed.includes(type)) out.push(scheme);
	}
	// Stable, human-friendly order for the picker
	const order: IdentifierScheme[] = [
		'finra_crd',
		'sec_cik',
		'parent_sec_cik',
		'ticker',
		'irs_ein',
		'cusip',
		'ror',
		'orcid',
		'isni',
		'viaf',
		'npi',
		'cms_ccn',
		'samhsa_id',
		'hifld_id',
		'state_doc_id',
		'ojjdp_id',
		'state_license_id',
		'nrhp_id',
		'us_ssn',
		'us_itin',
		'national_tin',
		'national_id',
		'us_passport',
		'driver_license',
		'tx_sos_file',
		'tx_taxpayer',
		'ok_sos_file',
		'wikidata',
		'url',
		'usgs_event',
		'spc_om',
		'dod_site_id',
		'dodaac',
		'uic',
		'dmis_id',
		'agency_code',
		'fips_code',
		'iso_3166',
		'sam_uei',
		'cage_code',
		'okcr_instrument',
		'dossier_slug',
		'source_id',
	];
	out.sort((a, b) => {
		const ia = order.indexOf(a);
		const ib = order.indexOf(b);
		return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
	});
	return out;
}

export function identifierSchemeAllowedOnProfileType(
	profileType: ProfileType | string,
	scheme: string,
): boolean {
	return resolveIdentifierSchemeForProfileType(profileType, scheme).ok;
}
