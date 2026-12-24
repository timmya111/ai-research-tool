/**
 * CAD owner-string pre-classification: decide whether a tax-roll owner string is an organization before any
 * `LAST FIRST` → `First Last` person inversion runs. Plain TS (no path aliases) so `scripts/*.mjs` can import it
 * directly under Node type stripping.
 *
 * Organization strings keep their roll word order (title-cased) and must never get a `person:` slug.
 *
 * Tax-roll multi-owner suffixes (ETUX / ETAL / HEIRS / EST) force **person** unless a corp/trust suffix is
 * also present — never default those ALL-CAPS roll strings to `firm:*`.
 */

export type CadOwnerOrgType = 'government' | 'nonprofit' | 'firm';

export type CadOwnerEntityType = 'government' | 'nonprofit' | 'firm' | 'person' | 'unknown';

/** Confidentiality placeholders (Tex. Tax Code §25.025/§25.026) are neither people nor orgs. */
const WITHHELD_RE = /^(?:OWNER )?(?:NAME )?WITHHELD\b|\bCONFIDENTIAL OWNER\b|\b25 025\b/;

const NONPROFIT_FIRST_RE = /\b(?:FARM BUREAU|CHAMBER OF COMMERCE|VOLUNTEER FIRE)\b/;

const GOVERNMENT_RE =
	/\b(?:CITY OF|TOWN OF|VILLAGE OF|COUNTY OF|STATE OF|SECRETARY OF|COUNTY|ISD|I S D|INDEPENDENT SCHOOL|SCHOOL DIST(?:RICT)?|WATER (?:DIST(?:RICT)?|SUPPLY)|MUD\s*\d*|MUNICIPAL|(?:SPECIAL )?UTILITY DIST(?:RICT)?|HOUSING AUTHORITY|UNITED STATES|U S POSTAL|POSTAL SERVICE|TXDOT|DEPT OF|DEPARTMENT OF)\b/;

const NONPROFIT_RE =
	/\b(?:CHURCH|BAPTIST|METHODIST|CATHOLIC|LUTHERAN|PRESBYTERIAN|EPISCOPAL|PENTECOSTAL|ASSEMBLY OF GOD|MINISTR(?:Y|IES)|DIOCESE|CONGREGATION|MOSQUE|SYNAGOGUE|FOUNDATION|ASSOCIATION|ASSN|SOCIETY|MASONIC LODGE|LODGE NO|CLUB|CEMETERY|HOMEOWNERS|OWNERS ASSOC|HOA INC|VFW|AMERICAN LEGION|SPJST|KJT)\b/;

const FIRM_RE =
	/\b(?:LLC|L L C|INC|INCORPORATED|CORP|CORPORATION|COMPANY|LTD|LIMITED|L P|LP|LLP|PLLC|P L L C|PC|PARTNERS|PARTNERSHIP|JOINT VENTURE|CO-?OP|COOPERATIVE|HOLDINGS?|ENTERPRISES?|VENTURES?|PROPERT(?:Y|IES)|PPTIES|REALTY|INVESTMENTS?|INV GROUP|CAPITAL|GROUP|DEVELOPMENT|DEVELOPERS|BUILDERS|HOMES|APARTMENTS|BANK|BANCSHARES|MORTGAGE|FINANCIAL|INSURANCE|AUTO|AUTOMOTIVE|BODY (?:SHOP|REPAIR|WORKS)|REPAIR|SHOP|GARAGE|MOTORS?|SERVICES?|SUPPLY|CONSTRUCTION|CONTRACTORS?|ELECTRIC|PLUMBING|ROOFING|FARMS?|RANCH(?:ES)?|DAIRY|COTTON GIN|FEED|LUMBER|HARDWARE|STORE|MARKET|GROCERY|RESTAURANT|CAFE|MOTEL|HOTEL|STORAGE|TRUCKING|TRANSPORT|CLINIC|OIL|GAS|ENERGY|PETROLEUM|MINERALS|RAILROAD|RAILWAY|RR CO|BROS|TRUST|REVOCABLE|LIVING TR|FAMILY TR)\b|\s(?:TR|CO)\s*$/;

/**
 * Explicit corporate / fiduciary suffixes that keep a multi-owner roll string as firm/org
 * even when ETUX/ETAL is present (e.g. `BEST HOME DEALS LLC & ETALS`).
 */
/** Corp/fiduciary suffixes only — not surname-lead words like CHURCH (handled via cadOwnerOrgType + SURNAME_LEAD). */
export const CAD_OWNER_CORP_SUFFIX_RE =
	/\b(?:LLC|L\.?L\.?C\.?|INC|INCORPORATED|CORP|CORPORATION|CO\b|LP|L\.?P\.?|LLP|LTD|LIMITED|TRUST|TRST|TRS|TRSTEE|TRUSTEE|BANK|HOLDINGS?|PROPERT(?:Y|IES)|PPTIES|PARTNERS|PARTNERSHIP|ASSOCIATES|CREDIT UNION|FMLY\s*TR(?:ST|UST)?|FAMILY\s*TRUST|REVOCABLE|LIVING\s*TR(?:UST|ST)?)\b/i;

/** Tax-roll multi-owner / estate abbreviations — person markers, NOT firm markers. */
export const CAD_OWNER_TAX_ROLL_MULTI_RE =
	/\b(?:ETUX|ET\s*\.?\s*UX\.?|ETAL|ET\s*\.?\s*AL\.?|ET\s*\.?\s*VIR\.?|HEIRS|HRS|EST(?:ATE)?(?:\s+OF)?|L\s*\/\s*E)\b/i;

/** Tennessee IMPACT / CAMA "L/E" = Life Estate (never a middle initial). */
export const CAD_OWNER_LIFE_ESTATE_RE = /\bL\s*\/\s*E\b/i;

/** Words that are also surnames; in roll order (`CHURCH THOMAS & SADIE`, `BANK MICHAEL C`) they lead the string. */
const SURNAME_LEAD_RE =
	/^(?:CHURCH|BANK|MARKET|STORE|GARAGE|SHOP|CLUB|RANCH|FARMS?|GAS|OIL|FEED|CAFE|HOMES|SOCIETY|SUPPLY|TRUST|MOTOR|LUMBER) (?!OF\b|ON\b|AT\b|IN\b|NA\b|N A\b)/;
/** Same words as the trailing surname of a co-owner: `RILEY JOSEPH RUSSELL JR AND KODII CHURCH`. */
const SURNAME_TAIL_RE = /\b(?:JR|SR|II|III|AND|&) [A-Z' ]*\b(?:CHURCH|BANK|STORE|GARAGE)$/;

/** `HOA` is also a Vietnamese given name; count it only after subdivision wording. */
const HOA_RE =
	/\b(?:OF|AT|MEADOWS?|CREEK|ESTATES?|LAKES?|PARK|VILLAGES?|RANCH|HILLS?|OAKS|TRAILS?|POINTE?|PLACE|FARMS|CROSSING|LANDING|HEIGHTS|GROVE|WOODS|RIDGE|SPRINGS?|GLEN|GARDENS|PRESERVE|COMMONS|SQUARE|MANOR|ADDITION|SUBDIVISION|PHASE)\b.*\bHOA\b|\bHOA (?:INC|PHASE|NO)\b/;

function classifyUpper(upper: string): CadOwnerOrgType | null {
	if (NONPROFIT_FIRST_RE.test(upper)) return 'nonprofit';
	if (GOVERNMENT_RE.test(upper)) return 'government';
	if (NONPROFIT_RE.test(upper) || HOA_RE.test(upper)) return 'nonprofit';
	if (FIRM_RE.test(upper)) return 'firm';
	return null;
}

/** Organization kind for a raw CAD owner string, or null when it reads like a human name (or is withheld). */
export function cadOwnerOrgType(raw: string | null | undefined): CadOwnerOrgType | null {
	const upper = String(raw || '')
		.toUpperCase()
		.replace(/[.,#]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!upper || WITHHELD_RE.test(upper)) return null;
	const type = classifyUpper(upper);
	if (!type) return null;
	if (SURNAME_LEAD_RE.test(upper)) return classifyUpper(upper.replace(/^\S+ /, ''));
	if (SURNAME_TAIL_RE.test(upper)) return classifyUpper(upper.replace(/ \S+$/, ''));
	return type;
}

export function cadOwnerIsOrg(raw: string | null | undefined): boolean {
	return cadOwnerOrgType(raw) !== null;
}

export function cadOwnerHasCorpSuffix(raw: string | null | undefined): boolean {
	return CAD_OWNER_CORP_SUFFIX_RE.test(String(raw || ''));
}

export function cadOwnerIsTaxRollMultiOwner(raw: string | null | undefined): boolean {
	return CAD_OWNER_TAX_ROLL_MULTI_RE.test(String(raw || ''));
}

/**
 * Pre-LLM entity type for a tax-roll / CAMA owner string.
 * ETUX/ETAL/HEIRS/EST → person unless a corp/trust suffix (or org classifier) wins.
 */
export function cadOwnerTaxRollEntityType(raw: string | null | undefined): CadOwnerEntityType {
	const s = String(raw || '').trim();
	if (!s || WITHHELD_RE.test(s.toUpperCase())) return 'unknown';
	const org = cadOwnerOrgType(s);
	if (org) return org;
	if (cadOwnerHasCorpSuffix(s)) return 'firm';
	if (cadOwnerIsTaxRollMultiOwner(s)) return 'person';
	return 'person';
}

export type TaxRollStripFlags = {
	etux: boolean;
	etal: boolean;
	heirs: boolean;
	estate: boolean;
	/** TN IMPACT / CAMA L/E (Life Estate) — remainder/ETAL structure, not a middle initial. */
	lifeEstate: boolean;
	trailingAmp: boolean;
};

/** Strip multi-owner / estate suffixes; preserve flags for soft CO_OWNER_WITH fencing. */
export function stripTaxRollMultiOwnerSuffixes(raw: string | null | undefined): {
	stripped: string;
	flags: TaxRollStripFlags;
} {
	const flags: TaxRollStripFlags = {
		etux: false,
		etal: false,
		heirs: false,
		estate: false,
		lifeEstate: false,
		trailingAmp: false,
	};
	let s = String(raw || '')
		.replace(/,/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (/\bET\s*\.?\s*UX\.?\b|\bETUX\b/i.test(s)) flags.etux = true;
	if (/\bET\s*\.?\s*AL\.?\b|\bETAL\b/i.test(s)) flags.etal = true;
	if (/\bHEIRS\b|\bHRS\b/i.test(s)) flags.heirs = true;
	if (CAD_OWNER_LIFE_ESTATE_RE.test(s)) {
		flags.lifeEstate = true;
		flags.estate = true;
	}
	if (/\bEST(?:ATE)?(?:\s+OF)?\b/i.test(s)) flags.estate = true;
	if (/\s+&\s*$/.test(s) || /\(\s*&\s*\)/.test(s)) flags.trailingAmp = true;

	s = s
		.replace(/\bET\s*\.?\s*UX\.?\b/gi, ' ')
		.replace(/\bETUX\b/gi, ' ')
		.replace(/\bET\s*\.?\s*VIR\.?\b/gi, ' ')
		.replace(/\bET\s*\.?\s*AL\.?\b/gi, ' ')
		.replace(/\bETAL\b/gi, ' ')
		.replace(/\bHEIRS\b/gi, ' ')
		.replace(/\bHRS\b/gi, ' ')
		// TN IMPACT Life Estate marker — strip before person inversion (never treat as middle initial)
		.replace(/\bL\s*\/\s*E\b/gi, ' ')
		.replace(/\bESTATE\s+OF\b/gi, ' ')
		.replace(/\bEST\s+OF\b/gi, ' ')
		.replace(/\bEST\b/gi, ' ')
		.replace(/\(\s*&\s*\)/g, ' ')
		.replace(/\s*&\s*/g, ' ')
		.replace(/\+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	return { stripped: s, flags };
}

function titleCaseToken(w: string): string {
	if (/^(?:JR|SR|II|III|IV|MD|DDS|PHD)$/i.test(w)) return w.toUpperCase();
	if (!w) return w;
	return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

/**
 * Primary person display from a tax-roll owner string.
 * @param lastFirst IMPACT / TN Comptroller style (`BRAY GEORGE` → `George Bray`). Set false when already First Last.
 */
export function primaryPersonDisplayFromTaxRoll(
	raw: string | null | undefined,
	opts: { lastFirst?: boolean } = {},
): string {
	const lastFirst = opts.lastFirst !== false;
	const { stripped, flags } = stripTaxRollMultiOwnerSuffixes(raw);
	const tokens = stripped.split(/\s+/).filter(Boolean);
	if (!tokens.length) return '';

	let display: string;
	if (lastFirst && tokens.length >= 2) {
		const surname = tokens[0];
		const givens = tokens.slice(1);
		display = [...givens, surname].map(titleCaseToken).join(' ');
	} else {
		display = tokens.map(titleCaseToken).join(' ');
	}
	if (flags.estate && !/^Estate of\b/i.test(display)) {
		display = `Estate of ${display}`;
	}
	return display;
}

/** Title-case an organization owner string without inverting word order. */
export function titleCaseCadOrg(raw: string): string {
	return String(raw || '')
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.map((w, i) =>
			i > 0 && /^(of|and|the|at|in|for|on|by)$/.test(w)
				? w
				: /^(llc|lp|llp|pllc|pc|inc|ltd|corp|co|tr|jv|isd|usa|hoa|vfw|mud|spjst|kjt|rr)$/i.test(w)
					? w.toUpperCase()
					: w.charAt(0).toUpperCase() + w.slice(1),
		)
		.join(' ');
}

/**
 * Deterministic pre-check before any Ollama name repair.
 * Flags truncated / roll-marker / below-minimum person strings.
 *
 * Minimum person rule: (First + Last) OR (2 Initials + Last) after stripping
 * ETUX/ETAL/HEIRS and trailing `&`. Corp/trust tokens short-circuit as firm.
 */
export type CadOwnerNameCompleteness = {
	isFirm: boolean;
	complete: boolean;
	cleaned: string;
	/** Tokens left after roll-marker strip (empty when firm short-circuit). */
	tokens: string[];
	flags: TaxRollStripFlags;
};

const NAME_REPAIR_CORP_RX =
	/\b(LLC|L\.L\.C|INC|CORP|CO|LP|LLP|LTD|TRUST|TR|ESTATE|EST|BANK|CHURCH|CITY|COUNTY|ISD|HOLDINGS|PARTNERS|PROPERTIES)\b/i;

export function needsNameRepair(raw: string): CadOwnerNameCompleteness {
	const cleaned = String(raw || '')
		.trim()
		.replace(/\s+/g, ' ');
	const emptyFlags: TaxRollStripFlags = {
		etux: false,
		etal: false,
		heirs: false,
		estate: false,
		trailingAmp: false,
	};
	if (!cleaned) {
		return { isFirm: false, complete: false, cleaned: '', tokens: [], flags: emptyFlags };
	}

	// Corp / org short-circuit — keep roll order; never send to person min-rule.
	// Surname-lead CHURCH/BANK still go through tax-roll entity type (CHURCH THOMAS → person).
	const entity = cadOwnerTaxRollEntityType(cleaned);
	if (entity === 'firm' || entity === 'government' || entity === 'nonprofit') {
		return {
			isFirm: true,
			complete: true,
			cleaned,
			tokens: cleaned.split(/\s+/).filter(Boolean),
			flags: emptyFlags,
		};
	}
	// Explicit corp token when entity type stayed person (rare) — still treat as firm-complete.
	if (NAME_REPAIR_CORP_RX.test(cleaned) && cadOwnerHasCorpSuffix(cleaned)) {
		return {
			isFirm: true,
			complete: true,
			cleaned,
			tokens: cleaned.split(/\s+/).filter(Boolean),
			flags: emptyFlags,
		};
	}

	const { stripped, flags } = stripTaxRollMultiOwnerSuffixes(cleaned);
	const strippedClean = stripped
		.replace(/[^\w\s.\-']/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const tokens = strippedClean.split(/\s+/).filter(Boolean);
	if (tokens.length < 2) {
		return { isFirm: false, complete: false, cleaned, tokens, flags };
	}

	const isInitial = (t: string) => /^[A-Za-z]\.?$/.test(t);
	const nonInitials = tokens.filter((t) => !isInitial(t));
	const initials = tokens.filter(isInitial);
	const hasFirstAndLast = nonInitials.length >= 2;
	const hasTwoInitialsAndLast = initials.length >= 2 && nonInitials.length >= 1;

	return {
		isFirm: false,
		complete: hasFirstAndLast || hasTwoInitialsAndLast,
		cleaned,
		tokens,
		flags,
	};
}

/** True when Ollama structured repair should run (incomplete primary and/or secondary panel lines). */
export function shouldInvokeCadOwnerOllamaRepair(
	precheck: CadOwnerNameCompleteness,
	secondary?: {
		owner_line_2?: string | null;
		owner_line_3?: string | null;
		deed_grantee?: string | null;
	},
): boolean {
	if (precheck.isFirm) return false;
	const hasSecondary = [secondary?.owner_line_2, secondary?.owner_line_3, secondary?.deed_grantee].some(
		(v) => String(v || '').trim().length >= 2,
	);
	return !precheck.complete || hasSecondary;
}
