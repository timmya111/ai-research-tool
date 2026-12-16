/**
 * BNY Mellon Trust Company, N.A. (OCC #24526 / FDIC #23472) deed-index canon.
 *
 * County clerks truncate party columns after a comma ("… TRUST COMPANY," or
 * "… TRUST COMPANY, N") and append capacities ("AS TRUSTEE FOR…",
 * "SUCCESSOR TRUSTEE TO…"). Those strings must resolve to the Los Angeles
 * national trust bank — not the New York flagship bank (FDIC #639) and not
 * The Bank of New York Mellon Corporation HoldCo.
 */
import { normalizeText } from '@/lib/research/profiles/normalize';

export const BNY_MELLON_TRUST_COMPANY_NA_SLUG = 'firm:the-bank-of-new-york-mellon-trust-company-na';
/** Truncated fill-all stub from "… TRUST COMPANY, N" — never preferred. */
export const BNY_MELLON_TRUST_COMPANY_TRUNC_N_SLUG = 'firm:the-bank-of-new-york-mellon-trust-company-n';
export const BNY_MELLON_FLAGSHIP_BANK_SLUG = 'firm:the-bank-of-new-york-mellon';
export const BNY_MELLON_CORP_SLUG = 'firm:bny';
export const BNY_MELLON_NA_SLUG = 'firm:bny-mellon-national-association';

export const BNY_MELLON_TRUST_COMPANY_NA_CANONICAL =
	'THE BANK OF NEW YORK MELLON TRUST COMPANY, NATIONAL ASSOCIATION';

/** Strip trustee / successor capacity tails from a party string. */
export function stripTrusteeCapacitySuffix(raw: string): string {
	return String(raw || '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(
			/,?\s*(?:as\s+)?(?:successor\s+)?(?:indenture\s+)?trustee(?:\s+(?:for|to|under)\b.*)?$/i,
			'',
		)
		.replace(/,?\s*successor\s+trustee\s+to\b.*$/i, '')
		.replace(/,?\s*as\s+nominee\b.*$/i, '')
		.replace(/[\s,;]+$/g, '')
		.trim();
}

/**
 * True when the party string names the corporate-trust / securitization trustee
 * charter (Trust Company), including truncated comma / ", N" forms and
 * 2004–2008 "Bank of New York Trust Company" style.
 */
export function isBnyMellonTrustCompanyDeedPartyName(raw: string): boolean {
	const name = stripTrusteeCapacitySuffix(raw);
	if (!name) return false;
	const soft = name.replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
	// Must include TRUST COMPANY (or historic Western / Security Trust California chain brands)
	if (
		/\b(?:the\s+)?bank\s+of\s+new\s+york(?:\s+mellon)?\s+trust\s+company\b/i.test(soft) ||
		/\bbny\s+western\s+trust\s+company\b/i.test(soft) ||
		/\bbny\s+mellon\s+trust\s+company(?:\s*,?\s*(?:n\.?\s*a\.?|national\s+association|n))?\b/i.test(
			soft,
		)
	) {
		return true;
	}
	return false;
}

/** Normalized party keys that mean the Trust Company N.A. charter. */
const TRUST_CO_PARTY_NORMS = new Set(
	[
		'the bank of new york mellon trust company',
		'the bank of new york mellon trust company na',
		'the bank of new york mellon trust company n a',
		'the bank of new york mellon trust company n',
		'the bank of new york mellon trust company national association',
		'bank of new york mellon trust company',
		'bank of new york mellon trust company na',
		'bank of new york mellon trust company national association',
		'bny mellon trust company',
		'bny mellon trust company na',
		'bny mellon trust company national association',
		'the bank of new york trust company',
		'the bank of new york trust company na',
		'the bank of new york trust company national association',
		'bank of new york trust company',
		'bank of new york trust company na',
		'bank of new york trust company national association',
		'bny western trust company',
	].map((s) => normalizeText(s)),
);

export function isBnyMellonTrustCompanyPartyNorm(norm: string): boolean {
	if (TRUST_CO_PARTY_NORMS.has(norm)) return true;
	// Soft: truncated after comma / trailing N
	return (
		/^the bank of new york(?: mellon)? trust company(?: na| n a| n| national association)?$/.test(
			norm,
		) || /^bny(?: mellon)?(?: western)? trust company(?: na| n a| n| national association)?$/.test(norm)
	);
}

/**
 * Among exact-name hits, prefer the Trust Company N.A. charter when the party
 * string is a Trust Company / truncated form. Drops the truncated ", N" stub.
 * Does not collapse bare "Bank of New York Mellon" onto the Trust Company.
 */
export function preferBnyMellonTrustAmongHits(
	partyName: string,
	hits: string[],
	slugById: Map<string, string>,
): string[] {
	if (!hits.length) return hits;
	if (!isBnyMellonTrustCompanyDeedPartyName(partyName)) {
		// Still drop the truncated stub if it somehow co-hit with the live card
		const withoutTrunc = hits.filter(
			(id) => slugById.get(id) !== BNY_MELLON_TRUST_COMPANY_TRUNC_N_SLUG,
		);
		return withoutTrunc.length ? withoutTrunc : hits;
	}
	const trust = hits.find((id) => slugById.get(id) === BNY_MELLON_TRUST_COMPANY_NA_SLUG);
	if (trust) return [trust];
	return hits.filter((id) => {
		const slug = slugById.get(id) || '';
		return (
			slug !== BNY_MELLON_TRUST_COMPANY_TRUNC_N_SLUG &&
			slug !== BNY_MELLON_FLAGSHIP_BANK_SLUG &&
			slug !== BNY_MELLON_CORP_SLUG &&
			slug !== BNY_MELLON_NA_SLUG
		);
	});
}
