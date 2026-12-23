/**
 * Bounded per-profile deed co-party adjustments for Research & Fill:
 * - Parse Grantor/Grantee (etc.) from the firm's land_records + knowledge deed text
 * - Exact-match existing profiles (name / safe aliases)
 * - Create thin firm/person stubs for frequent unmatched parties (priority firms only)
 * - Link business_tie with deed-pair dedupe (same spirit as Frost/Bryan firm_deed work)
 */
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import {
	BNY_MELLON_TRUST_COMPANY_NA_CANONICAL,
	stripTrusteeCapacitySuffix,
} from '@/lib/research/profiles/bnyMellonTrustDeedCanon';
import { pinTimelineEntryToSummary } from '@/lib/research/profiles/deedSummaryPins';
import {
	isOklahomaCountyMultiGrantorBoilerplate,
} from '@/lib/research/profiles/landDeedLinkGuards';
import {
	formatPersonNameFirstLast,
	looksLikePrepositionStateFragmentName,
	normalizeText,
} from '@/lib/research/profiles/normalize';
import { getKnowledgeSqlitePath } from '@/lib/research/profiles/paths';
import {
	getProfile,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';

const CORPUS = 'fill-all-deed-coparty';
const PARTY_LINE_RE =
	/^-\s*(Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\s*:\s*(.+)$/gim;
const INSTRUMENT_RE = /\b([A-Z]{1,5}\s+I-\d{4}-\d+|I-\d{4}-\d+)\b/g;

const GENERIC = new Set([
	'public',
	'usa',
	'u s a',
	'united states',
	'united states of america',
	'unknown',
	'none',
	'integrity',
	'state',
	'county',
	'city',
	'trust',
	'trust co',
	'trust company',
	'bank',
	'company',
	'co',
	'grantor',
	'grantee',
	'et al',
	'et ux',
	'et vir',
	'the public',
	'various',
	'self',
	'owner',
	'estate',
	'heirs',
]);

/**
 * Bare generic clerk tokens (≤2 non-suffix words) that must never fuzzy-match
 * onto real institutions (e.g. "TRUST CO." → First United Bank and Trust Company).
 */
const BARE_GENERIC_PARTY_RE =
	/^(?:trust\s+co\.?|trust\s+company|the\s+bank|a\s+bank|bank|company|co\.?|assoc\.?|association|et\s+al\.?|et\s+ux\.?|et\s+vir\.?)$/i;

/** Left/right head tokens that mark an OKCR comma-inverted corporate index entry. */
const CORP_HEAD_TOKENS = new Set([
	'BANK',
	'TRUST',
	'MORTGAGE',
	'SAVINGS',
	'CREDIT',
	'INSURANCE',
	'COMPANY',
	'CORPORATION',
	'ASSOCIATION',
	'NATIONAL',
	'FEDERAL',
	'FIRST',
	'STATE',
	'CITIZENS',
	'FARMERS',
	'AMERICAN',
	'UNITED',
	'CENTRAL',
	'SECURITY',
	'PEOPLES',
	'INDUSTRIAL',
	'COMMERCIAL',
	'COMMUNITY',
	'MERCHANTS',
	'UNION',
	'1ST',
	'2ND',
	'SECOND',
	'3RD',
	'THIRD',
]);

/**
 * Bare adjective+BANK names lacking city/charter specificity — do not mint as global firms.
 * Covers post-uninversion forms: "INDUSTRIAL BANK", "COMMERCIAL BANK", "1ST BANK", "BANK OF NATIONAL".
 * Ordinal/adjective forms (1ST/FIRST/2ND/SECOND/…) collide heavily across Oklahoma counties.
 */
const BARE_GENERIC_BANK_RE =
	/^(?:INDUSTRIAL|COMMERCIAL|NATIONAL|FEDERAL|FIRST|1ST|2ND|SECOND|3RD|THIRD|STATE|CITIZENS|FARMERS|PEOPLES|SECURITY|CENTRAL|UNION|COMMUNITY|MERCHANTS|AMERICAN)\s+(?:BANK|TRUST|SAVINGS|MORTGAGE|BANK OF)$/i;

/**
 * Un-inverts OKCR corporate index entries like:
 *   "BANK, INDUSTRIAL" → "INDUSTRIAL BANK"
 *   "COMMERCIAL, BANK" → "COMMERCIAL BANK"
 *   "NATIONAL, BANK OF" → "BANK OF NATIONAL" (then rejected as truncated generic)
 *   "1ST, BANK" / "TD, BANK" → "1ST BANK" / "TD BANK" (qualifier left, head right)
 */
export function normalizeInvertedCorporateIndex(raw: string): string {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s || !s.includes(',')) return s;
	const m = s.match(/^([^,]+),\s*(.+)$/);
	if (!m) return s;
	const left = m[1]!.trim();
	const right = m[2]!.trim();
	const leftU = left.toUpperCase();
	const rightU = right.toUpperCase();
	const leftFirst = leftU.split(/\s+/)[0] || '';
	const rightFirst = rightU.split(/\s+/)[0] || '';
	if (!(CORP_HEAD_TOKENS.has(leftFirst) || CORP_HEAD_TOKENS.has(rightFirst))) return s;

	// "QUALIFIER, BANK|TRUST|MORTGAGE|SAVINGS" → "QUALIFIER BANK" (1ST, BANK / TD, BANK / COMMERCIAL, BANK)
	if (/^(BANK|TRUST|MORTGAGE|SAVINGS)(?:\s+OF)?$/i.test(rightU)) {
		return `${left} ${right}`.replace(/\s+/g, ' ').trim();
	}
	// "BANK|NATIONAL|…, ADJECTIVE" → "ADJECTIVE BANK…" (BANK, INDUSTRIAL)
	return `${right} ${left}`.replace(/\s+/g, ' ').trim();
}

/** True when un-inverted name is still too generic to mint/match as a firm. */
export function isBareGenericBankName(name: string): boolean {
	// Accept raw OKCR forms ("1ST, BANK") as well as post-uninversion ("1ST BANK").
	const n = normalizeInvertedCorporateIndex(String(name || '').replace(/\s+/g, ' ').trim());
	if (!n) return true;
	if (BARE_GENERIC_BANK_RE.test(n)) return true;
	if (/^BANK OF\s+\w+$/i.test(n)) return true; // BANK OF NATIONAL
	if (/^(?:BANK|TRUST|MORTGAGE)\s+OF$/i.test(n)) return true;
	if (/^(?:BANK|TRUST|MORTGAGE)\s+OF\s*$/i.test(n)) return true;
	const norm = normalizeText(n);
	if (
		/^(industrial|commercial|national|federal|community|merchants|peoples|farmers|citizens|security|central|union|american|first|1st|2nd|second|3rd|third|state)\s+bank$/.test(
			norm,
		)
	) {
		return true;
	}
	if (/^bank of national$/.test(norm) || /^national bank of$/.test(norm)) return true;
	return false;
}

export type DeedCopartyLightReport = {
	deedsScanned: number;
	partiesFound: number;
	matched: number;
	created: number;
	linked: number;
	skipped: number;
};

/**
 * OKCR results-table party fields often end with "32 more…" / "3 more..." when
 * the index truncates the grantor/grantee list. Never treat that as a name.
 */
function stripOkcrMoreTruncation(raw: string): string {
	return String(raw || '')
		.replace(/\b\d+\s*more\s*[.…]*\s*/gi, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function isOkcrMoreTruncationParty(raw: string): boolean {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return true;
	// Whole field is only "32 more…" / "3 more..."
	if (/^\d+\s*more\s*[.…]*$/i.test(s)) return true;
	// After stripping the truncation marker, nothing usable remains
	if (!stripOkcrMoreTruncation(s)) return true;
	// Leading "32 more… JEROME" — truncation ate the real list; leftover fragment is unsafe
	if (/^\d+\s*more\s*[.…]/i.test(s)) return true;
	return false;
}

function isSafeParty(norm: string): boolean {
	if (!norm || norm.length < 3) return false;
	if (GENERIC.has(norm)) return false;
	if (BARE_GENERIC_PARTY_RE.test(norm)) return false;
	if (isBareGenericBankName(norm)) return false;
	if (looksLikePrepositionStateFragmentName(norm)) return false;
	if (/\b\d+\s*more\b/i.test(norm)) return false;
	if (/^\d+$/.test(norm)) return false;
	// Fragment tokens from bad LAST,FIRST / title splits ("of university", "ozarks the", "systems inc")
	if (/^(of|the|and|for|inc|llc|lp|corp|co|systems|registration|electronic|mortgage)\b/i.test(norm)) {
		if (norm.split(' ').length <= 2) return false;
	}
	const toks = norm.split(' ').filter(Boolean);
	if (toks.length === 1 && toks[0]!.length < 5) return false;
	// Bare two-token generics: "trust co", "the bank", "a company"
	if (toks.length <= 2 && BARE_GENERIC_PARTY_RE.test(toks.join(' '))) return false;
	return true;
}

/** Corporate / bank suffixes → firm stubs. */
const FIRM_SUFFIX_RE =
	/\b(llc|l\.l\.c\.?|inc\.?|corp\.?|corporation|company|co\.|bank|n\.?\s*a\.?|fsb|association|assn|partners|l\.?p\.?|llp|pllc|p\.?c\.?|ltd|holdings|realty|title|mortgage|servicing|credit\s+union|national\s+association|bancshares|capital|enterprises|group|properties|ventures)\b/i;

/**
 * Religious / school / civic / institutional keywords — never classify as person.
 * Expanded gate ahead of First-Middle-Last person heuristic (Westside Baptist Church
 * was previously minted as person: because it lacked LLC/Inc/Corp).
 */
const NON_PERSON_INSTITUTION_RE =
	/\b(CHURCH|BAPTIST|METHODIST|UNITED\s+METHODIST|PRESBYTERIAN|LUTHERAN|EPISCOPAL|CATHOLIC|PARISH|DIOCESE|ASSEMBLY\s+OF\s+GOD|PENTECOSTAL|NAZARENE|CHURCH\s+OF\s+CHRIST|CHURCH\s+OF\s+GOD|FIRST\s+CHRISTIAN|TEMPLE|SYNAGOGUE|MOSQUE|CONGREGATION|MINISTRIES|MINISTRY|CHAPEL|TABERNACLE|FELLOWSHIP|CEMETERY|LODGE|POST\s+\d+|AMERICAN\s+LEGION|VFW|MASONIC|GRANGE|SCHOOLS?|DISTRICT|ACADEMY|COLLEGE|UNIVERSITY|HOSPITAL|CLINIC|AUTHORITY|WATER\s+DISTRICT|RURAL\s+WATER|FOUNDATION|CHARITIES|SCHOOL\s+DISTRICT|ISD|HOA|HOMEOWNERS)\b/i;

/** @deprecated alias — prefer NON_PERSON_INSTITUTION_RE */
const NONPROFIT_ORG_RE = NON_PERSON_INSTITUTION_RE;

/** Anchors that confirm an institutional (not personal) use of a denomination token. */
const INSTITUTION_ANCHOR_RE =
	/\b(church|parish|diocese|temple|synagogue|mosque|congregation|ministries|ministry|chapel|tabernacle|fellowship|cemetery|lodge|post\s+\d+|american\s+legion|vfw|masonic|grange|schools?|school\s+district|academy|college|university|hospital|clinic|authority|water\s+district|rural\s+water|assembly\s+of\s+god|church\s+of\s+christ|church\s+of\s+god|first\s+christian|united\s+methodist|foundation|charities|hoa|homeowners|isd)\b/i;

/** Denomination-only tokens that can also appear as middle names (e.g. JOHN BAPTIST SMITH). */
const DENOMINATION_TOKEN_RE =
	/\b(baptist|methodist|presbyterian|lutheran|episcopal|catholic|pentecostal|nazarene)\b/i;

/** Civic / utility / medical tokens that stay firm: (not education:). */
const CIVIC_FIRM_INSTITUTION_RE =
	/\b(hospital|clinic|authority|water\s+district|rural\s+water|cemetery|lodge|post\s+\d+|american\s+legion|vfw|masonic|grange|hoa|homeowners|foundation|charities)\b/i;

/** Religious / school tokens → education: stubs (taxonomy currently buckets churches here). */
const EDUCATION_INSTITUTION_RE =
	/\b(church|baptist|methodist|united\s+methodist|presbyterian|lutheran|episcopal|catholic|parish|diocese|assembly\s+of\s+god|pentecostal|nazarene|church\s+of\s+christ|church\s+of\s+god|first\s+christian|temple|synagogue|mosque|congregation|ministries|ministry|chapel|tabernacle|fellowship|schools?|school\s+district|academy|college|university|isd)\b/i;

/** Trust / estate markers — keep as whole firm units; never cleave at TRUST. */
const TRUST_MARK_RE =
	/\b(trust|estate|ttee|trustee|revocable|irrevocable|living\s+trust|family\s+trust|mineral\s+trust|fbo)\b/i;

/** Clerk role/capacity tags stripped into metadata, not entity names. */
const QUALIFIER_RE =
	/\b(et\s+ux|et\s+vir|et\s+al\.?|individually|as\s+trustee|nominee|mers|a\s+single\s+person|a\s+married\s+(?:man|woman)|husband\s+and\s+wife)\b/gi;

/** Brand / org prefixes that are never LAST,FIRST person surnames. */
const ORG_BRAND_PREFIX_RE = /^(?:interlinc)\b/i;

/** True when a denomination hit is likely a personal middle name, not an institution. */
function isDenominationPersonName(name: string): boolean {
	const s = String(name || '').replace(/\s+/g, ' ').trim();
	if (!s || !DENOMINATION_TOKEN_RE.test(s)) return false;
	if (INSTITUTION_ANCHOR_RE.test(s)) return false;
	if (FIRM_SUFFIX_RE.test(s) || TRUST_MARK_RE.test(s)) return false;
	// LAST, FIRST MIDDLE with denomination as middle — keep person.
	if (/^[A-Za-z][A-Za-z'’.-]*,\s+[A-Za-z]/.test(s)) return true;
	// 2–4 alphabetic tokens, optional middle initial: JOHN BAPTIST SMITH / JOHN B. METHODIST
	const tokens = s.split(/\s+/).filter(Boolean);
	if (tokens.length < 2 || tokens.length > 4) return false;
	return tokens.every((t) => /^[A-Za-z][A-Za-z'’.-]*\.?$/.test(t));
}

function isFirmish(name: string): boolean {
	if (isDenominationPersonName(name)) return false;
	return (
		FIRM_SUFFIX_RE.test(name) ||
		NON_PERSON_INSTITUTION_RE.test(name) ||
		TRUST_MARK_RE.test(name) ||
		ORG_BRAND_PREFIX_RE.test(name)
	);
}

export type DeedPartyStubType = 'firm' | 'person' | 'education';

/** Deterministic entity type before person fallback. */
function classifyDeedPartyType(name: string): DeedPartyStubType {
	const s = String(name || '').trim();
	if (!s) return 'person';
	if (isDenominationPersonName(s)) return 'person';
	if (FIRM_SUFFIX_RE.test(s) || TRUST_MARK_RE.test(s) || ORG_BRAND_PREFIX_RE.test(s)) {
		return 'firm';
	}
	if (NON_PERSON_INSTITUTION_RE.test(s)) {
		// Civic/utility/medical before education so "… Rural Water District" stays firm:.
		if (CIVIC_FIRM_INSTITUTION_RE.test(s)) return 'firm';
		// Churches / schools → education: (taxonomy currently buckets churches here).
		if (EDUCATION_INSTITUTION_RE.test(s)) return 'education';
		return 'firm';
	}
	return 'person';
}

function stripDeedQualifiers(raw: string): string {
	return stripTrusteeCapacitySuffix(
		String(raw || '')
			.replace(QUALIFIER_RE, ' ')
			.replace(/\s+/g, ' ')
			.replace(/^[\s,;\/&-]+|[\s,;\/&-]+$/g, '')
			.trim(),
	);
}

/**
 * Shared-surname spouses: "PIERCE, GREGORY E & FREDA A" / "PIERCE, GREGORY E AND FREDA A"
 * → ["PIERCE, GREGORY E", "PIERCE, FREDA A"] (never one conjoined person).
 */
function expandSharedSurnameSpouses(raw: string): string[] | null {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	const m = s.match(
		/^([A-Za-z][A-Za-z'’.-]*),\s+([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)\s+(?:&|AND)\s+([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)$/i,
	);
	if (!m) return null;
	const last = m[1]!;
	const first1 = m[2]!;
	const first2 = m[3]!;
	// Second token must look like a given name, not a new surname list.
	if (NONPROFIT_ORG_RE.test(s) || FIRM_SUFFIX_RE.test(s)) return null;
	return [`${last}, ${first1}`, `${last}, ${first2}`];
}

/**
 * Trust / estate phrases stay whole firm units when the *entire* string is a trust.
 * "PIERCE TRUST, GREGORY E AND FREDA A" / "GREGORY E & FREDA A PIERCE REVOCABLE TRUST"
 * Returns null when trust is only one segment inside a multi-party clerk line
 * (caller should split pairs first, then re-invoke per chunk).
 */
function extractTrustParty(raw: string): { trust: string; people: string[] } | null {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s || !TRUST_MARK_RE.test(s)) return null;

	// Bare inverted fragment "TRUST, GREGORY E" — keep as firm (thin); better names win via dedupe.
	if (/^trust\s*,\s*[A-Za-z]/i.test(s)) {
		return { trust: s, people: [] };
	}

	// Whole string is "LAST TRUST, FIRST [MI] [AND FIRST2]"
	const inv = s.match(/^([A-Za-z][A-Za-z'’.-]*)\s+TRUST\s*,\s*(.+)$/i);
	if (inv) {
		const last = inv[1]!;
		const rest = inv[2]!.replace(/\s+/g, ' ').trim();
		// Refuse if rest still contains another LAST,FIRST pair (multi-party leftover).
		if (/\b[A-Za-z][A-Za-z'’.-]*,\s*[A-Za-z]/.test(rest.replace(/^[^,]+,\s*/, ''))) {
			return null;
		}
		const spouse = rest.match(
			/^([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)\s+(?:&|AND)\s+([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)$/i,
		);
		if (spouse) {
			return {
				trust: `${spouse[1]} & ${spouse[2]} ${last} Trust`.replace(/\s+/g, ' ').trim(),
				people: [`${last}, ${spouse[1]}`, `${last}, ${spouse[2]}`],
			};
		}
		return {
			trust: `${rest} ${last} Trust`.replace(/\s+/g, ' ').trim(),
			people: [`${last}, ${rest}`],
		};
	}

	// Trailing trust suffix on an otherwise single-party string.
	if (/(?:revocable|irrevocable|living|family)?\s*trust(?:\s+dated\b.*)?$/i.test(s)) {
		// Multi-party clerk glue before the suffix → let pair splitter run first.
		const commaPeople = (s.match(/,/g) || []).length;
		if (commaPeople >= 2) return null;
		const before = s
			.replace(/\s+(?:revocable|irrevocable|living|family)?\s*trust(?:\s+dated\b.*)?$/i, '')
			.trim();
		const people: string[] = [];
		const spouse = before.match(
			/^([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)\s+(?:&|AND)\s+([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)\s+([A-Za-z][A-Za-z'’.-]+)$/i,
		);
		if (spouse) {
			people.push(`${spouse[3]}, ${spouse[1]}`, `${spouse[3]}, ${spouse[2]}`);
		}
		return { trust: s, people };
	}

	// Trust keyword present but string looks like multi-party index glue — defer.
	if ((s.match(/,/g) || []).length >= 1 && /\b[A-Za-z]+,\s*[A-Za-z]+.+\b[A-Za-z]+,\s*[A-Za-z]+/.test(s)) {
		return null;
	}
	return null;
}

/**
 * Pull "SURNAME TRUST, FIRST…" units out of a concatenated grantor line before
 * ordinary LAST,FIRST pair splitting. Mutates nothing; returns trusts + residual.
 */
function peelTrustSegments(raw: string): { trusts: string[]; people: string[]; residual: string } {
	let residual = String(raw || '').replace(/\s+/g, ' ').trim();
	const trusts: string[] = [];
	const people: string[] = [];
	// LAST TRUST, FIRST1 [MI] AND FIRST2  (stops before next LAST,)
	const re =
		/\b([A-Za-z][A-Za-z'’.-]*)\s+TRUST\s*,\s*([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?(?:\s+(?:&|AND)\s+[A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)?)(?=\s+[A-Za-z][A-Za-z'’.-]*,|$)/gi;
	residual = residual.replace(re, (_whole, last: string, rest: string) => {
		const hit = extractTrustParty(`${last} TRUST, ${rest}`);
		if (hit) {
			trusts.push(hit.trust);
			people.push(...hit.people);
			return ' ';
		}
		trusts.push(`${rest} ${last} Trust`.replace(/\s+/g, ' ').trim());
		return ' ';
	});
	residual = residual.replace(/\s+/g, ' ').trim();
	return { trusts, people, residual };
}

/** Simple token-sort / Levenshtein similarity for same-instrument person dedupe. */
function deedPartySimilarity(a: string, b: string): number {
	const na = normalizeText(a);
	const nb = normalizeText(b);
	if (!na || !nb) return 0;
	if (na === nb) return 1;
	const ta = na.split(' ').filter(Boolean);
	const tb = nb.split(' ').filter(Boolean);
	if (!ta.length || !tb.length) return 0;
	const setB = new Set(tb);
	const overlap = ta.filter((t) => setB.has(t)).length;
	const tokenScore = overlap / Math.max(ta.length, tb.length);
	// Levenshtein on compacted forms (catches PIECE vs PIERCE).
	const ca = na.replace(/\s+/g, '');
	const cb = nb.replace(/\s+/g, '');
	const dist = levenshteinDeed(ca, cb);
	const levScore = 1 - dist / Math.max(ca.length, cb.length, 1);
	// Shared given + near-surname (Freda Pierce / Freda Piece): boost.
	const givenA = ta[0]!;
	const givenB = tb[0]!;
	const surA = ta[ta.length - 1]!;
	const surB = tb[tb.length - 1]!;
	let givenSurBoost = 0;
	if (givenA === givenB && givenA.length >= 3) {
		const surDist = levenshteinDeed(surA, surB);
		if (surDist <= 2 && Math.max(surA.length, surB.length) >= 4) {
			givenSurBoost = 0.92;
		}
	}
	return Math.max(tokenScore, levScore, givenSurBoost);
}

function levenshteinDeed(a: string, b: string): number {
	if (a === b) return 0;
	if (!a.length) return b.length;
	if (!b.length) return a.length;
	const row = new Array(b.length + 1);
	for (let j = 0; j <= b.length; j++) row[j] = j;
	for (let i = 1; i <= a.length; i++) {
		let prev = i - 1;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = row[j]!;
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + cost);
			prev = tmp;
		}
	}
	return row[b.length]!;
}

/**
 * Collapse near-duplicate person names on the same instrument (clerk typo / AKA).
 * Keeps the longer/cleaner name; shorter variants become aka notes on the keeper.
 */
function dedupeInstrumentPersonParties(
	parties: Array<{ role: string; name: string }>,
	threshold = 0.85,
): Array<{ role: string; name: string }> {
	const out: Array<{ role: string; name: string; akas: string[] }> = [];
	for (const p of parties) {
		if (classifyDeedPartyType(p.name) !== 'person') {
			out.push({ ...p, akas: [] });
			continue;
		}
		let merged = false;
		for (const keep of out) {
			if (classifyDeedPartyType(keep.name) !== 'person') continue;
			if (deedPartySimilarity(keep.name, p.name) < threshold) continue;
			// Prefer name with more tokens / letters (canonical over typo).
			const keepScore = normalizeText(keep.name).length;
			const pScore = normalizeText(p.name).length;
			if (pScore > keepScore + 1) {
				keep.akas.push(keep.name);
				keep.name = p.name;
			} else if (normalizeText(keep.name) !== normalizeText(p.name)) {
				keep.akas.push(p.name);
			}
			merged = true;
			break;
		}
		if (!merged) out.push({ ...p, akas: [] });
	}
	return out.map(({ role, name }) => ({ role, name }));
}

/**
 * Known institutional legal names that contain commas — protect before LAST,FIRST splitting.
 * Example: "MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC." must not become
 * "MORTGAGE, ELECTRONIC REGISTRATION" + "SYSTEMS, INC".
 */
const PROTECTED_FIRM_NAMES: Array<{ re: RegExp; canonical: string }> = [
	{
		re: /\bmortgage\s*,?\s*electronic\s+registration(?:\s+systems)?(?:\s*,?\s*inc\.?)?/i,
		canonical: 'MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC.',
	},
	{
		re: /\bmers\b/i,
		canonical: 'MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC.',
	},
	{
		// Consumer DBA + short index / Manhattan predecessor forms → OCC national bank charter.
		re: /\b(?:(?:jp\s*morgan\s+|jpmorgan\s+)?chase\s+bank|chase\s+manhattan(?:\s+bank)?|chase\s+national(?:\s+bank)?)(?:\s*,?\s*n\.?\s*a\.?|\s*,?\s*national\s+association)?\b/i,
		canonical: 'JPMORGAN CHASE BANK, N.A.',
	},
	{
		re: /\bcapital\s+one(?:\s*,?\s*n\.?\s*a\.?)?\b/i,
		canonical: 'CAPITAL ONE, N.A.',
	},
	{
		re: /\bselene\s+finance(?:\s+lp)?\b/i,
		canonical: 'SELENE FINANCE LP',
	},
	{
		re: /\buniversity\s+of\s+the\s+ozarks\b/i,
		canonical: 'THE UNIVERSITY OF THE OZARKS',
	},
	{
		// Houston mortgage banker — clerk index often emits "INTERLINC, MORTGAGE" (inverted)
		// or "INTERLINC MORTGAGE SERVICES, LLC". Bare `mortgage` firm-terminator must not
		// cleave the latter into a junk "SERVICES, LLC" fragment, and comma-flip must not
		// rewrite the former as person "Mortgage Interlinc".
		re: /\binterlinc(?:\s*,?\s*mortgage(?:\s+services)?(?:\s*,?\s*l\.?l\.?c\.?)?)?\b/i,
		canonical: 'INTERLINC MORTGAGE SERVICES, LLC',
	},
	{
		// BNY Mellon Trust Company N.A. (OCC #24526) — truncated "… TRUST COMPANY," /
		// "… TRUST COMPANY, N" and "AS TRUSTEE FOR…" tails. Must not match the NY
		// flagship bank (FDIC #639) which lacks TRUST COMPANY.
		re: /\b(?:the\s+)?bank\s+of\s+new\s+york(?:\s+mellon)?\s+trust\s+company(?:\s*,?\s*(?:n\.?\s*a\.?|national\s+association|n))?\b/i,
		canonical: BNY_MELLON_TRUST_COMPANY_NA_CANONICAL,
	},
	{
		re: /\bbny\s+(?:mellon\s+)?(?:western\s+)?trust\s+company(?:\s*,?\s*(?:n\.?\s*a\.?|national\s+association|n))?\b/i,
		canonical: BNY_MELLON_TRUST_COMPANY_NA_CANONICAL,
	},
];

/** Pull protected firm names out of a raw party string; return firms + residual text. */
function extractProtectedFirms(raw: string): { firms: string[]; residual: string } {
	let residual = String(raw || '').replace(/\s+/g, ' ').trim();
	const firms: string[] = [];
	for (const { re, canonical } of PROTECTED_FIRM_NAMES) {
		if (re.test(residual)) {
			firms.push(canonical);
			residual = residual.replace(re, ' ').replace(/\s+/g, ' ').trim();
		}
	}
	// Firm + "LAST, FIRST" glued without delimiter: "JPMORGAN CHASE BANK HUGHES, RICHARD RAY"
	const glued = residual.match(
		/^(.+?\b(?:bank|llc|l\.?p\.?|inc\.?|corp\.?|company|finance|mortgage|na|n\.a\.?))\s+([A-Z][A-Za-z'’.-]+,\s*[A-Z].+)$/i,
	);
	if (glued) {
		const firmPart = glued[1]!.replace(/\s+/g, ' ').trim();
		const personPart = glued[2]!.replace(/\s+/g, ' ').trim();
		if (isFirmish(firmPart) && personPart.includes(',')) {
			firms.push(firmPart);
			residual = personPart;
		}
	}
	// Borrower glued through lender: "Larry Dustin Capital One Keeler"
	const midLender = residual.match(
		/^([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z][A-Za-z'’.-]*){0,2})\s+(Capital\s+One|Chase\s+Bank|JPMorgan(?:\s+Chase)?(?:\s+Bank)?|Bank\s+of\s+America|Wells\s+Fargo|Citibank|MidFirst\s+Bank|Arvest\s+Bank)\s+([A-Za-z][A-Za-z'’.-]+)$/i,
	);
	if (midLender) {
		firms.push(midLender[2]!.replace(/\s+/g, ' ').trim());
		residual = `${midLender[1]} ${midLender[3]}`.replace(/\s+/g, ' ').trim();
	}
	return { firms, residual: residual.replace(/^[\s,;\/&]+|[\s,;\/&]+$/g, '').trim() };
}

function slugify(prefix: DeedPartyStubType, name: string): string {
	return (
		`${prefix}:` +
		normalizeText(name)
			.replace(/\s+/g, '-')
			.replace(/[^a-z0-9-]+/g, '')
			.slice(0, 80)
	);
}

/** Roles that are direct counterparties of the focal firm (emit edges). */
function isCounterpartyRole(role: string, focalIsGranteeSide: boolean): boolean {
	const r = String(role || '').toLowerCase();
	const grantorSide = /^(grantor|grantors|seller|borrower)$/.test(r);
	const granteeSide = /^(grantee|grantees|buyer|lender)$/.test(r);
	if (focalIsGranteeSide) return grantorSide;
	return granteeSide;
}


function isDeedGenerationalToken(tok: string): boolean {
	return /^(?:JR\.?|SR\.?|II|III|IV)$/i.test(String(tok || '').trim());
}

function isDeedMiddleInitial(tok: string): boolean {
	const t = String(tok || '').trim();
	return /^[A-Za-z]\.?$/.test(t) && t.replace(/\./g, '').length === 1;
}

/**
 * Parse space-separated LAST [GEN] GIVEN… tokens into one or more "LAST, GIVEN" people.
 * Tries 2 given names before 1 so "HAROLD DEAN" / "FAITH FANNIN" stay together when the
 * remainder still parses (e.g. COOKSEY III HAROLD DEAN COOKSEY LISA MARIE).
 * A 2-given take is skipped when the second given is a repeated surname token
 * (stops "MASTON MARK CAMPBELL" from eating the next CAMPBELL person).
 */
function parseNoCommaLastFirstTokens(
	toks: string[],
	repeatedSurnames?: Set<string>,
): string[] | null {
	if (!toks.length) return [];
	if (toks.length === 1) return null;
	const repeated =
		repeatedSurnames ||
		(() => {
			const freq = new Map<string, number>();
			for (const t of toks) {
				const k = t.toUpperCase();
				if (k.replace(/\./g, '').length < 3) continue;
				if (isDeedGenerationalToken(t) || isDeedMiddleInitial(t)) continue;
				freq.set(k, (freq.get(k) || 0) + 1);
			}
			return new Set([...freq.entries()].filter(([, n]) => n >= 2).map(([k]) => k));
		})();

	for (const givenCount of [2, 1] as const) {
		let i = 0;
		const last = toks[i++];
		if (!last || last.replace(/\./g, '').length < 2) continue;
		let gen: string | null = null;
		if (i < toks.length && isDeedGenerationalToken(toks[i]!)) {
			gen = toks[i++]!;
		}
		if (i + givenCount > toks.length) continue;
		// Don't let a repeated surname be swallowed as a second given name.
		if (
			givenCount === 2 &&
			repeated.has(String(toks[i + 1] || '').toUpperCase())
		) {
			continue;
		}
		const givens: string[] = [];
		let ok = true;
		for (let g = 0; g < givenCount; g++) {
			const t = toks[i]!;
			if (isDeedGenerationalToken(t) || isDeedMiddleInitial(t) || t.replace(/\./g, '').length < 2) {
				ok = false;
				break;
			}
			givens.push(t);
			i += 1;
		}
		if (!ok) continue;
		while (i < toks.length && isDeedMiddleInitial(toks[i]!)) {
			givens.push(toks[i++]!);
		}
		const rest = parseNoCommaLastFirstTokens(toks.slice(i), repeated);
		if (!rest) continue;
		const lastBit = gen ? `${last} ${gen}` : last;
		return [`${lastBit}, ${givens.join(' ')}`.replace(/\s+/g, ' ').trim(), ...rest];
	}

	// Single person consuming the remainder.
	let i = 0;
	const last = toks[i++];
	if (!last || last.replace(/\./g, '').length < 2) return null;
	let gen: string | null = null;
	if (i < toks.length && isDeedGenerationalToken(toks[i]!)) {
		gen = toks[i++]!;
	}
	if (i >= toks.length) return null;
	const givens = toks.slice(i);
	if (!givens.length || givens.every((t) => isDeedGenerationalToken(t))) return null;
	const lastBit = gen ? `${last} ${gen}` : last;
	return [`${lastBit}, ${givens.join(' ')}`.replace(/\s+/g, ' ').trim()];
}

/**
 * No-comma recorder lists: "CAMPBELL JANIE L MASTON MARK CAMPBELL JESSIE L"
 * or "COOKSEY III HAROLD DEAN COOKSEY LISA MARIE". Emit LAST, FIRST [MIDDLE]
 * units so formatPersonNameFirstLast can title-case them.
 */
function splitNoCommaLastFirstPartyList(raw: string): string[] {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s || s.includes(',')) return s ? [s] : [];
	// Husband/wife glue on deeds.
	const etChunks = s
		.split(/\s+ET\s+(?:UX|VIR|AL)\b\.?\s+/i)
		.map((c) => c.trim())
		.filter(Boolean);
	const out: string[] = [];
	for (const chunk of etChunks) {
		const toks = chunk.split(/\s+/).filter(Boolean);
		const parsed = parseNoCommaLastFirstTokens(toks);
		if (parsed && parsed.length >= 2) {
			const covered = normalizeText(parsed.join(' ')).length;
			const full = normalizeText(chunk).length;
			if (full > 0 && covered / full >= 0.75) {
				out.push(...parsed);
				continue;
			}
		}
		if (parsed && parsed.length === 1 && etChunks.length >= 2) {
			out.push(parsed[0]!);
			continue;
		}
		out.push(chunk);
	}
	return out;
}

/**
 * County deed grantor/grantee lines often concatenate multiple LAST, FIRST people
 * without semicolons: "MARTIN, ASSUNTA MARTIN, AUGUSTINE" or
 * "COOK, ALFRED DALE COOK, APRIL DAWN". Split into LAST, FIRST(+middle) pairs.
 * Also handles no-comma lists: "CAMPBELL JANIE L MASTON MARK CAMPBELL JESSIE L".
 */
function splitLastCommaFirstPartyList(raw: string): string[] {
	const s = stripDeedQualifiers(String(raw || '').replace(/\s+/g, ' ').trim());
	if (!s) return [];

	// Peel "SURNAME TRUST, FIRST…" segments out of multi-party clerk glue first.
	const peeled = peelTrustSegments(s);
	const peeledOut: string[] = [...peeled.trusts, ...peeled.people];
	const work = peeled.residual || (peeledOut.length ? '' : s);

	// Whole-string trust (no residual multi-party glue).
	if (work) {
		const trustHit = extractTrustParty(work);
		if (trustHit) {
			return [...peeledOut, trustHit.trust, ...trustHit.people].filter(Boolean);
		}
	} else if (peeledOut.length) {
		return peeledOut.filter(Boolean);
	}

	// Shared-surname spouses before generic &/AND split.
	const spouses = expandSharedSurnameSpouses(work || s);
	if (spouses) return [...peeledOut, ...spouses];

	// Split multi-party delimiters; re-check spouse/trust on each chunk.
	const base = work || s;
	const chunks = base
		.split(/\s*(?:;|\||\/)\s*/)
		.map((c) => c.trim())
		.filter(Boolean);
	const expanded: string[] = [...peeledOut];
	for (const chunk0 of chunks.length ? chunks : base ? [base] : []) {
		const spouseChunk = expandSharedSurnameSpouses(chunk0);
		if (spouseChunk) {
			expanded.push(...spouseChunk);
			continue;
		}
		// Split on &/AND only when the right side looks like a new LAST,FIRST or bare given.
		const andParts = chunk0
			.split(/\s*(?:&+|\bAND\b)\s+/i)
			.map((c) => c.trim())
			.filter(Boolean);
		if (andParts.length === 2) {
			const [left, right] = andParts as [string, string];
			// "LAST, FIRST1 & FIRST2" already handled; here handle leftover after other splits.
			const leftSpouse = left.match(/^([A-Za-z][A-Za-z'’.-]*),\s+([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)$/i);
			const rightGiven = right.match(/^([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z]\.?)?)$/i);
			if (leftSpouse && rightGiven && !right.includes(',') && !isFirmish(right)) {
				expanded.push(`${leftSpouse[1]}, ${leftSpouse[2]}`, `${leftSpouse[1]}, ${rightGiven[1]}`);
				continue;
			}
		}
		expanded.push(...andParts);
	}

	const out: string[] = [];
	for (const chunk of expanded) {
		const trustChunk = extractTrustParty(chunk);
		if (trustChunk) {
			out.push(trustChunk.trust, ...trustChunk.people);
			continue;
		}
		const spouseAgain = expandSharedSurnameSpouses(chunk);
		if (spouseAgain) {
			out.push(...spouseAgain);
			continue;
		}
		if (!chunk.includes(',')) {
			out.push(...splitNoCommaLastFirstPartyList(chunk));
			continue;
		}
		// Tighter given-name capture: FIRST + optional MI only (not a second spouse given).
		const pairRe =
			/([A-Za-z][A-Za-z'’.-]*),\s*([A-Za-z][A-Za-z'’.]*(?:\s+[A-Za-z]\.?)?)(?=\s+[A-Za-z][A-Za-z'’.-]*,|$)/g;
		const pairs: string[] = [];
		let m: RegExpExecArray | null;
		pairRe.lastIndex = 0;
		while ((m = pairRe.exec(chunk))) {
			pairs.push(`${m[1]}, ${m[2]}`.replace(/\s+/g, ' ').trim());
		}
		if (pairs.length >= 2) {
			const covered = normalizeText(pairs.join(' ')).length;
			const full = normalizeText(chunk).length;
			if (full > 0 && covered / full >= 0.75) {
				out.push(...pairs);
				continue;
			}
		}
		out.push(chunk);
	}
	return out;
}

/** Firm entity terminators used to detect glued multi-firm party strings.
 *  Omit bare `trust` — person/family trusts are handled by extractTrustParty and
 *  must not be cleaved into "TRUST, GREGORY E" fragments. */
const FIRM_ENTITY_END_RE =
	/\b(?:l\.?l\.?c\.?|inc\.?|corp\.?|corporation|company|co\.|bank(?:\s+n\.?\s*a\.?)?|association|partners|l\.?p\.?|ltd\.?|holdings|realty|title|mortgage|credit\s+union|national\s+association|church)\b/gi;

/**
 * Deed lines also concatenate firms without separators:
 * "LANDMARK BANK SIMMONS BANK" or
 * "JAN FUGETT WINTERS HOUSING NUMBER 2, LLC JAN FUGETT … NUMBER 3, LLC" or
 * "METCALFE OIL LP GRASSLANDS ENERGY LP" → ["METCALFE OIL LP", "GRASSLANDS ENERGY LP"].
 * Split after each firm-entity terminator (LP/LLC/INC/CORP/LTD/…) when another firm follows
 * so multi-party grantor strings never mint a single synthetic firm slug.
 */
function splitConcatenatedFirmNames(raw: string): string[] {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return [];
	FIRM_ENTITY_END_RE.lastIndex = 0;
	const ends = [...s.matchAll(FIRM_ENTITY_END_RE)];
	if (ends.length < 2) return [s];

	const parts: string[] = [];
	let start = 0;
	for (let i = 0; i < ends.length; i++) {
		const end = ends[i]!;
		const endPos = (end.index ?? 0) + end[0].length;
		const rest = s.slice(endPos).replace(/^[\s,;\/&]+/, '').trim();
		const moreFollows = rest.length >= 3 && /^[A-Za-z0-9]/.test(rest);
		if (moreFollows || i < ends.length - 1) {
			const part = s
				.slice(start, endPos)
				.replace(/^[\s,;\/&]+|[\s,;\/&]+$/g, '')
				.trim();
			if (part) parts.push(part);
			start = endPos;
		}
	}
	const last = s
		.slice(start)
		.replace(/^[\s,;\/&]+|[\s,;\/&]+$/g, '')
		.trim();
	if (last) parts.push(last);

	if (parts.length >= 2) {
		const covered = normalizeText(parts.join(' ')).length;
		const full = normalizeText(s).length;
		if (full > 0 && covered / full >= 0.7) return parts;
	}
	return [s];
}

/**
 * Split concatenated OKCR strings like:
 *   "LUTTON, GIL M LUTTON, DEBORAH K COMMERCIAL BANK"
 * → ["LUTTON, GIL M", "LUTTON, DEBORAH K", "COMMERCIAL BANK"]
 *
 * OKCR HTML tables often put multiple grantors/grantees in one <td> via <br>/<div>;
 * .textContent joins them with a single space. Also covers already-scraped legacy rows.
 */
export function splitConcatenatedOkcrParties(raw: string): string[] {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return [];
	return s
		// Break between two "LAST, FIRST [MI]" person tokens
		.replace(/([A-Za-z]{2,},\s+[A-Za-z]+(?:\s+[A-Za-z]\.?)?)\s+(?=[A-Za-z]{2,},\s+[A-Za-z]+)/g, '$1; ')
		// Break between a "LAST, FIRST [MI]" person token and a trailing corporate/bank name
		.replace(
			/([A-Za-z]{2,},\s+[A-Za-z]+(?:\s+[A-Za-z]\.?)?)\s+(?=(?:[A-Za-z0-9&'.-]+\s+){0,4}(?:BANK|TRUST|LLC|INC|CORP|COMPANY|CO\.?|ASSOC|ASSOCIATION|MORTGAGE|CREDIT\s+UNION|N\.?\s*A\.?)\b)/gi,
			'$1; ',
		)
		.split(/\s*;\s*/)
		.map((part) => part.trim())
		.filter(Boolean);
}

/** Person-list split first, then firm-entity split on each piece. */
function splitPartyNames(raw: string): string[] {
	const stripped0 = stripDeedQualifiers(stripOkcrMoreTruncation(raw));
	if (!stripped0 || isOkcrMoreTruncationParty(raw)) return [];
	// Un-invert "BANK, INDUSTRIAL" / "COMMERCIAL, BANK" before further splits.
	const stripped = normalizeInvertedCorporateIndex(stripped0);
	if (isBareGenericBankName(stripped)) return [];
	// Pre-split OKCR person+person / person+firm concatenations before protected-firm extract.
	const preSplit = splitConcatenatedOkcrParties(stripped);
	if (preSplit.length > 1) {
		const out: string[] = [];
		const seen = new Set<string>();
		for (const chunk of preSplit) {
			for (const name of splitPartyNames(chunk)) {
				const key = normalizeText(name);
				if (!key || seen.has(key)) continue;
				seen.add(key);
				out.push(name);
			}
		}
		return out;
	}
	const { firms, residual } = extractProtectedFirms(stripped);
	const out: string[] = [...firms];
	if (!residual) return out;
	// Whole residual is a single trust/org unit — keep intact. Multi-party clerk
	// glue that merely contains TRUST/CHURCH falls through to peel/split.
	if (NONPROFIT_ORG_RE.test(residual) && !/,/.test(residual) && isSafeParty(normalizeText(residual))) {
		out.push(residual);
		return out;
	}
	if (TRUST_MARK_RE.test(residual)) {
		const trustHit = extractTrustParty(residual);
		if (trustHit) {
			out.push(trustHit.trust, ...trustHit.people);
			return out.filter((n) => n && isSafeParty(normalizeText(n)));
		}
		// else: multi-party line with an embedded trust — peel inside splitLastCommaFirstPartyList
	}
	for (const personOrChunk of splitLastCommaFirstPartyList(residual)) {
		if (TRUST_MARK_RE.test(personOrChunk)) {
			const th = extractTrustParty(personOrChunk);
			if (th) {
				out.push(th.trust, ...th.people);
				continue;
			}
		}
		for (const name of splitConcatenatedFirmNames(personOrChunk)) {
			const cleaned = stripDeedQualifiers(stripOkcrMoreTruncation(name));
			if (cleaned && !isOkcrMoreTruncationParty(cleaned) && isSafeParty(normalizeText(cleaned))) {
				out.push(cleaned);
			} else if (cleaned && isFirmish(cleaned)) {
				out.push(cleaned);
			}
		}
	}
	return out;
}

function parsePartiesFromText(text: string): Array<{ role: string; name: string }> {
	const out: Array<{ role: string; name: string }> = [];
	const seen = new Set<string>();
	PARTY_LINE_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = PARTY_LINE_RE.exec(String(text || '')))) {
		const role = m[1] || 'Party';
		const rawChunks = String(m[2] || '')
			.split(/[;/]/)
			.map((s) => s.trim())
			.filter(Boolean);
		for (const chunk of rawChunks) {
			if (isOkcrMoreTruncationParty(chunk)) continue;
			for (const name of splitPartyNames(chunk)) {
				const cleaned = name.replace(/\s+/g, ' ').trim();
				const firmish = classifyDeedPartyType(cleaned) !== 'person';
				const display = firmish ? cleaned : formatPersonNameFirstLast(cleaned) || cleaned;
				const norm = normalizeText(display);
				if (!isSafeParty(norm)) continue;
				// Reject inverted bare "TRUST, FIRST" firm fragments when a fuller trust exists later.
				const key = `${role.toLowerCase()}|${norm}`;
				if (seen.has(key)) continue;
				seen.add(key);
				out.push({ role, name: display });
			}
		}
	}
	return dedupeInstrumentPersonParties(out);
}


function extractInstruments(blob: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	INSTRUMENT_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = INSTRUMENT_RE.exec(String(blob || '')))) {
		const id = String(m[1] || '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out.slice(0, 8);
}

function findByNormName(db: DatabaseSync, norm: string): { id: string; slug: string; name: string } | null {
	const row = db
		.prepare(
			`SELECT id, slug, name FROM profiles
       WHERE normalized_name = ? AND (status IS NULL OR status != 'archived')
       LIMIT 1`,
		)
		.get(norm) as { id: string; slug: string; name: string } | undefined;
	if (row) return row;
	const alias = db
		.prepare(
			`SELECT p.id, p.slug, p.name
       FROM profile_aliases a
       JOIN profiles p ON p.id = a.profile_id
       WHERE (a.normalized_alias = ? OR lower(a.alias) = ?)
         AND (p.status IS NULL OR p.status != 'archived')
       LIMIT 1`,
		)
		.get(norm, norm) as { id: string; slug: string; name: string } | undefined;
	return alias || null;
}

function ensureStub(
	db: DatabaseSync,
	rawName: string,
): { id: string; slug: string; created: boolean } | null {
	if (isOkcrMoreTruncationParty(rawName)) return null;
	const cleanedRaw0 = stripOkcrMoreTruncation(rawName);
	if (!cleanedRaw0) return null;
	const cleanedRaw = normalizeInvertedCorporateIndex(cleanedRaw0);
	if (isBareGenericBankName(cleanedRaw)) return null;
	if (looksLikePrepositionStateFragmentName(cleanedRaw)) return null;
	const norm = normalizeText(cleanedRaw);
	if (!isSafeParty(norm)) return null;
	const existing = findByNormName(db, norm);
	if (existing) return { id: existing.id, slug: existing.slug, created: false };

	const partyType = classifyDeedPartyType(cleanedRaw);
	const isPerson = partyType === 'person';
	const slug = slugify(partyType, cleanedRaw);
	const bySlug = db.prepare(`SELECT id, slug FROM profiles WHERE slug = ?`).get(slug) as
		| { id: string; slug: string }
		| undefined;
	if (bySlug) return { id: bySlug.id, slug: bySlug.slug, created: false };

	const id = crypto.randomUUID();
	const displayRaw = cleanedRaw.replace(/\s+/g, ' ').trim();
	const display = isPerson ? formatPersonNameFirstLast(displayRaw) || displayRaw : displayRaw;
	const summary = isPerson
		? `${display} — named party on county deed filings (${CORPUS}). Thin stub pending identity confirm.`
		: partyType === 'education'
			? `**${display}** — institutional land-records counterparty stub (${CORPUS}; education/religious taxonomy).`
			: `**${display}** — land-records counterparty stub (${CORPUS}).`;
	const now = new Date().toISOString();
	const firmLike = partyType === 'firm';
	db.prepare(
		`INSERT INTO profiles (id, slug, profile_type, name, normalized_name, summary, metadata_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
	).run(
		id,
		slug,
		partyType,
		display,
		norm,
		summary,
		JSON.stringify({
			sourceCorpus: CORPUS,
			deedCopartyStub: true,
			// Bare "[Word] Mortgage/Lending/…" without LLC/Inc/Corp collides across NMLS charters.
			ambiguousDba: firmLike && /^(?:[A-Za-z][A-Za-z''.-]+)(?:\s+[A-Za-z][A-Za-z''.-]+)?\s+(?:Mortgage|Lending|Finance|Funding)$/i.test(display)
				&& !/\b(?:llc|l\.l\.c\.|inc\.?|corp\.?|ltd\.?|n\.?\s*a\.?|limited|company|co\.|lp|llp|pllc)\b/i.test(display),
			doNotMergeWithoutNmlsOrAddress: firmLike && /^(?:[A-Za-z][A-Za-z''.-]+)(?:\s+[A-Za-z][A-Za-z''.-]+)?\s+(?:Mortgage|Lending|Finance|Funding)$/i.test(display)
				&& !/\b(?:llc|l\.l\.c\.|inc\.?|corp\.?|ltd\.?|n\.?\s*a\.?|limited|company|co\.|lp|llp|pllc)\b/i.test(display),
			createdAt: now,
		}),
		now,
		now,
	);
	return { id, slug, created: true };
}

/** Test/smoke surface for county party parsing (not a public API). */
export const deedCopartyParseForTest = {
	parsePartiesFromText,
	splitPartyNames,
	splitConcatenatedFirmNames,
	splitConcatenatedOkcrParties,
	normalizeInvertedCorporateIndex,
	isBareGenericBankName,
	expandSharedSurnameSpouses,
	extractTrustParty,
	peelTrustSegments,
	classifyDeedPartyType,
	dedupeInstrumentPersonParties,
	isFirmish,
	isSafeParty,
	looksLikePrepositionStateFragmentName,
};

/**
 * Light deed co-party pass for one profile (banks / oil / RE priority).
 */
export function enrichDeedCopartiesForProfile(
	profileId: string,
	opts: {
		maxDeeds?: number;
		maxParties?: number;
		createStubs?: boolean;
		minCountForStub?: number;
	} = {},
): DeedCopartyLightReport {
	const report: DeedCopartyLightReport = {
		deedsScanned: 0,
		partiesFound: 0,
		matched: 0,
		created: 0,
		linked: 0,
		skipped: 0,
	};
	const db = getProfilesDb();
	const maxDeeds = Math.max(4, Math.min(opts.maxDeeds ?? 24, 80));
	const maxParties = Math.max(4, Math.min(opts.maxParties ?? 20, 40));
	const createStubs = opts.createStubs !== false;
	const minCountForStub = Math.max(1, opts.minCountForStub ?? 2);

	const firm = getProfile(profileId);
	if (!firm) return report;
	const firmNorm = normalizeText(firm.name);

	const deeds = db
		.prepare(
			`SELECT id, event_date, title, summary, geo_label, source_corpus
       FROM timeline_entries
       WHERE profile_id = ? AND angle = 'land_records'
       ORDER BY event_date DESC
       LIMIT ?`,
		)
		.all(profileId, maxDeeds) as Array<{
		id: string;
		event_date: string | null;
		title: string;
		summary: string;
		geo_label: string | null;
		source_corpus: string | null;
	}>;
	report.deedsScanned = deeds.length;
	if (!deeds.length) return report;

	const kPath = getKnowledgeSqlitePath();
	let kdb: DatabaseSync | null = null;
	if (kPath) {
		try {
			kdb = new DatabaseSync(kPath, { readOnly: true });
		} catch {
			kdb = null;
		}
	}

	type PartyAgg = {
		name: string;
		norm: string;
		role: string;
		count: number;
		eventDate: string | null;
		title: string;
		summary: string;
		geoLabel: string | null;
	};
	const agg = new Map<string, PartyAgg>();

	const pushParty = (
		name: string,
		role: string,
		deed: (typeof deeds)[0],
		extraSummary?: string,
	) => {
		const norm = normalizeText(name);
		if (!isSafeParty(norm) || norm === firmNorm) {
			report.skipped += 1;
			return;
		}
		const key = norm;
		const prev = agg.get(key);
		if (prev) {
			prev.count += 1;
			if (deed.event_date && (!prev.eventDate || deed.event_date > prev.eventDate)) {
				prev.eventDate = deed.event_date;
				prev.title = deed.title;
				prev.role = role;
			}
			return;
		}
		agg.set(key, {
			name: name.replace(/\s+/g, ' ').trim(),
			norm,
			role,
			count: 1,
			eventDate: deed.event_date,
			title: deed.title,
			summary: extraSummary || `${role}: ${name}. With ${firm.name}.`.slice(0, 400),
			geoLabel: deed.geo_label,
		});
	};

	for (const deed of deeds) {
		const blob = `${deed.title || ''}\n${deed.summary || ''}`;
		// Midland / LBN / MSPBNA / UBS: never fan-out Connected Profiles from Oklahoma
		// Tax Commission + MidFirst multi-grantor index dumps (no concrete instrument).
		if (isOklahomaCountyMultiGrantorBoilerplate(blob, deed.title)) {
			report.skipped += 1;
			continue;
		}
		const titleRoleM = String(deed.title || '').match(
			/\((Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\)\s*$/i,
		);
		const focalOnGranteeSide = /^(grantee|grantees|buyer|lender)$/i.test(
			String(titleRoleM?.[1] || 'Grantee'),
		);

		const deedParties: Array<{ role: string; name: string }> = [];
		for (const p of parsePartiesFromText(blob)) {
			deedParties.push(p);
		}
		const partyM = String(deed.summary || '').match(
			/^(?:Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\s*:\s*([^.\n]+)/i,
		);
		if (partyM) {
			for (const name of splitPartyNames(partyM[1]!.trim())) {
				const cleaned = name.replace(/\s+/g, ' ').trim();
				const firmish = classifyDeedPartyType(cleaned) !== 'person';
				const display = firmish ? cleaned : formatPersonNameFirstLast(cleaned) || cleaned;
				deedParties.push({ role: titleRoleM?.[1] || 'Party', name: display });
			}
		}

		if (kdb) {
			for (const instr of extractInstruments(blob)) {
				try {
					const doc = kdb
						.prepare(
							`SELECT title, raw_text, url FROM documents WHERE title LIKE ? ORDER BY length(title) ASC LIMIT 1`,
						)
						.get(`%${instr}%`) as { title: string; raw_text: string; url: string | null } | undefined;
					if (!doc?.raw_text) continue;
					for (const p of parsePartiesFromText(doc.raw_text)) {
						deedParties.push({
							role: p.role,
							name: p.name,
						});
					}
				} catch {
					/* ignore */
				}
			}
		}

		const deduped = dedupeInstrumentPersonParties(deedParties);
		for (const p of deduped) {
			// Only aggregate direct counterparties (Grantor↔Grantee). Skip co-grantor / co-grantee mesh.
			const bareParty = /^party$/i.test(p.role);
			if (!bareParty && !isCounterpartyRole(p.role, focalOnGranteeSide)) {
				report.skipped += 1;
				continue;
			}
			pushParty(
				p.name,
				p.role,
				deed,
				`${p.role}: ${p.name}. With ${firm.name}.`.slice(0, 400),
			);
		}
	}

	const parties = [...agg.values()]
		.sort((a, b) => b.count - a.count || a.norm.localeCompare(b.norm))
		.slice(0, maxParties);
	report.partiesFound = parties.length;

	for (const party of parties) {
		let target = findByNormName(db, party.norm);
		let created = false;
		if (!target && createStubs && party.count >= minCountForStub) {
			const stub = ensureStub(db, party.name);
			if (stub) {
				created = stub.created;
				target = { id: stub.id, slug: stub.slug, name: party.name };
				if (created) report.created += 1;
			}
		}
		if (!target) {
			report.skipped += 1;
			continue;
		}
		if (!created) report.matched += 1;

		try {
			const evidenceNote = party.summary.slice(0, 500);
			if (isOklahomaCountyMultiGrantorBoilerplate(evidenceNote, party.title)) {
				report.skipped += 1;
				continue;
			}
			// Timeline only — no Connected Profiles business_tie for deeds.
			const entryId = upsertTimelineEntry({
				profileId: target.id,
				eventDate: party.eventDate,
				title: String(party.title || `Land deed with ${firm.name}`).slice(0, 240),
				summary: party.summary,
				angle: 'land_records',
				entryKind: 'observation',
				geoLabel: party.geoLabel,
				confidence: 0.8,
				sourceCorpus: CORPUS,
				dedupeHint: `coparty-tl:${firm.id}:${target.id}:${party.norm}:${party.role}`,
				metadata: {
					counterpartyOf: firm.slug,
					role: party.role,
					matchedProfileId: firm.id,
					matchedProfileSlug: firm.slug,
					matchedProfileName: firm.name,
				},
			});
			report.linked += 1;
			// Existing profiles (not thin stubs): show the deed on their Overview summary.
			if (entryId && !created) {
				try {
					pinTimelineEntryToSummary(target.id, entryId, {
						matchedProfile: {
							id: firm.id,
							slug: firm.slug,
							name: firm.name,
							profileType: String(firm.profileType || 'firm'),
						},
						source: 'strong_profile_match',
					});
				} catch {
					/* best-effort pin */
				}
			}
		} catch {
			/* ignore */
		}
	}

	try {
		kdb?.close();
	} catch {
		/* ignore */
	}

	return report;
}
