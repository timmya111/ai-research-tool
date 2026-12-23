/**
 * CAD owner-string pre-classification: decide whether a tax-roll owner string is an organization before any
 * `LAST FIRST` → `First Last` person inversion runs. Plain TS (no path aliases) so `scripts/*.mjs` can import it
 * directly under Node type stripping.
 *
 * Organization strings keep their roll word order (title-cased) and must never get a `person:` slug.
 */

export type CadOwnerOrgType = 'government' | 'nonprofit' | 'firm';

/** Confidentiality placeholders (Tex. Tax Code §25.025/§25.026) are neither people nor orgs. */
const WITHHELD_RE = /^(?:OWNER )?(?:NAME )?WITHHELD\b|\bCONFIDENTIAL OWNER\b|\b25 025\b/;

const NONPROFIT_FIRST_RE = /\b(?:FARM BUREAU|CHAMBER OF COMMERCE|VOLUNTEER FIRE)\b/;

const GOVERNMENT_RE =
	/\b(?:CITY OF|TOWN OF|VILLAGE OF|COUNTY OF|STATE OF|SECRETARY OF|COUNTY|ISD|I S D|INDEPENDENT SCHOOL|SCHOOL DIST(?:RICT)?|WATER (?:DIST(?:RICT)?|SUPPLY)|MUD\s*\d*|MUNICIPAL|(?:SPECIAL )?UTILITY DIST(?:RICT)?|HOUSING AUTHORITY|UNITED STATES|U S POSTAL|POSTAL SERVICE|TXDOT|DEPT OF|DEPARTMENT OF)\b/;

const NONPROFIT_RE =
	/\b(?:CHURCH|BAPTIST|METHODIST|CATHOLIC|LUTHERAN|PRESBYTERIAN|EPISCOPAL|PENTECOSTAL|ASSEMBLY OF GOD|MINISTR(?:Y|IES)|DIOCESE|CONGREGATION|MOSQUE|SYNAGOGUE|FOUNDATION|ASSOCIATION|ASSN|SOCIETY|MASONIC LODGE|LODGE NO|CLUB|CEMETERY|HOMEOWNERS|OWNERS ASSOC|HOA INC|VFW|AMERICAN LEGION|SPJST|KJT)\b/;

const FIRM_RE =
	/\b(?:LLC|L L C|INC|INCORPORATED|CORP|CORPORATION|COMPANY|LTD|LIMITED|L P|LP|LLP|PLLC|P L L C|PC|PARTNERS|PARTNERSHIP|JOINT VENTURE|CO-?OP|COOPERATIVE|HOLDINGS?|ENTERPRISES?|VENTURES?|PROPERT(?:Y|IES)|PPTIES|REALTY|INVESTMENTS?|INV GROUP|CAPITAL|GROUP|DEVELOPMENT|DEVELOPERS|BUILDERS|HOMES|APARTMENTS|BANK|BANCSHARES|MORTGAGE|FINANCIAL|INSURANCE|AUTO|AUTOMOTIVE|BODY (?:SHOP|REPAIR|WORKS)|REPAIR|SHOP|GARAGE|MOTORS?|SERVICES?|SUPPLY|CONSTRUCTION|CONTRACTORS?|ELECTRIC|PLUMBING|ROOFING|FARMS?|RANCH(?:ES)?|DAIRY|COTTON GIN|FEED|LUMBER|HARDWARE|STORE|MARKET|GROCERY|RESTAURANT|CAFE|MOTEL|HOTEL|STORAGE|TRUCKING|TRANSPORT|CLINIC|OIL|GAS|ENERGY|PETROLEUM|MINERALS|RAILROAD|RAILWAY|RR CO|BROS|TRUST|REVOCABLE|LIVING TR|FAMILY TR)\b|\s(?:TR|CO)\s*$/;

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
