/**
 * Pratt & Whitney aerospace firm ↔ individual "Whitney Pratt" person collision guard.
 *
 * `normalizeText` strips `&` / punctuation, so firm name "Pratt & Whitney" and clerk
 * person indexes `PRATT WHITNEY` / `PRATT, WHITNEY` collapse to the same key
 * `pratt whitney`. Residential deeds for people named Whitney Pratt must never attach
 * to `firm:pratt-whitney`.
 *
 * Require an ampersand / AND between Pratt and Whitney, or an explicit corporate /
 * division / RTX / UTC token, before keeping a Pratt Whitney firm hit.
 */
import { normalizeText } from '@/lib/research/profiles/normalize';

export const PRATT_WHITNEY_SLUG = 'firm:pratt-whitney';
export const PRATT_WHITNEY_CANADA_SLUG = 'firm:pratt-whitney-canada';

const PRATT_WHITNEY_FIRM_SLUGS = new Set([PRATT_WHITNEY_SLUG, PRATT_WHITNEY_CANADA_SLUG]);

/** Bare two-token keys that are the person/firm collision after & stripping. */
const BARE_PRATT_WHITNEY_NORMS = new Set(
	['pratt whitney', 'whitney pratt', 'pratt, whitney', 'whitney, pratt'].map((s) => normalizeText(s)),
);

const CORP_OR_DIVISION_RE =
	/\b(inc|incorporated|corp|corporation|llc|l\.?l\.?c\.?|co|company|ltd|limited|division|div|aircraft|aero(?:space|nautic(?:al|s)?)?|engines?|rtx|united\s+technologies|u\.?\s*t\.?\s*c\.?)\b/i;

/**
 * True when the raw party string is corporate Pratt & Whitney (or Canada / RTX / UTC
 * branded form), not an individual Whitney Pratt.
 */
export function isPrattWhitneyCorporateDeedParty(raw: string): boolean {
	const name = String(raw || '').trim();
	if (!name) return false;

	// Ampersand or AND between Pratt and Whitney is decisive.
	if (/\bpratt\s*&\s*whitney\b/i.test(name)) return true;
	if (/\bpratt\s+and\s+whitney\b/i.test(name)) return true;

	const norm = normalizeText(name);
	if (!norm) return false;

	// Bare two-token person forms after normalization — never corporate.
	if (BARE_PRATT_WHITNEY_NORMS.has(norm)) return false;

	// Longer strings that still start with pratt whitney need a corp/division token.
	if (
		(norm.startsWith('pratt whitney') || norm.includes('pratt whitney')) &&
		CORP_OR_DIVISION_RE.test(name)
	) {
		return true;
	}

	// RTX / UTC + both surnames (rare clerk forms).
	if (
		/\b(rtx|united\s+technologies)\b/i.test(name) &&
		/\bpratt\b/i.test(name) &&
		/\bwhitney\b/i.test(name)
	) {
		return true;
	}

	return false;
}

/**
 * Drop `firm:pratt-whitney` (+ Canada) from exact-name hits when the party string is a
 * bare person-style `PRATT WHITNEY` / `PRATT, WHITNEY` without & / AND / corp tokens.
 */
export function preferPrattWhitneyAmongHits(
	partyName: string,
	hits: string[],
	slugById: Map<string, string>,
): string[] {
	if (!hits.length) return hits;
	const hasPw = hits.some((id) => PRATT_WHITNEY_FIRM_SLUGS.has(String(slugById.get(id) || '')));
	if (!hasPw) return hits;
	if (isPrattWhitneyCorporateDeedParty(partyName)) return hits;
	return hits.filter((id) => !PRATT_WHITNEY_FIRM_SLUGS.has(String(slugById.get(id) || '')));
}
