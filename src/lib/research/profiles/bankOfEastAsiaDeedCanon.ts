/**
 * Bank of East Asia Limited (`firm:the-bank-of-east-asia-limited`) deed-index canon.
 *
 * Bare `BEA` on county filings is unsafe: it collides with personal nicknames
 * ("Don & Bea Trust" / Beatrice), BEA Systems (Oracle, inactive by 2010), and
 * the Bureau of Economic Analysis. Only resolve bare `BEA` to the Hong Kong
 * bank when the same instrument (or a same-chain subsequent filing citing the
 * same instrument numbers) spells out `BANK OF EAST ASIA`.
 *
 * Dallas County PublicSearch (2010-11-29 DOTs 201000302672 / 201000302969 /
 * 201000302978 + 2016-02-09 Appointment 201600034410) indexes the full legal
 * name `THE BANK OF EAST ASIA LIMITED` as Grantee with Grantor
 * `CFT DEVELOPMENTS LLC` / `CHU MECKY WONG` — that is the confirmation pattern.
 */
import { normalizeText } from '@/lib/research/profiles/normalize';

export const BEA_FIRM_SLUG = 'firm:the-bank-of-east-asia-limited';

/** Provenance note for the verified Dallas CFT / Mecky Wong Chu CRE chain. */
export const BEA_DALLAS_CFT_VERIFICATION_NOTE =
	'Verified via 2016-02-09 Appointment of Substitute Trustee (201600034410) naming THE BANK OF EAST ASIA LIMITED as Grantee for CFT Developments LLC collateral';

const BANK_OF_EAST_ASIA_RE = /\bbank\s+of\s+east\s+asia\b/i;

/** True when the party string is only the bare acronym BEA (optional "the"). */
export function isBareBeaAcronymParty(raw: string): boolean {
	const soft = String(raw || '')
		.replace(/[.,]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!soft) return false;
	return /^(?:the\s+)?bea$/i.test(soft);
}

/** True when party / title / summary text names Bank of East Asia (full legal). */
export function instrumentConfirmsBankOfEastAsia(
	textOrParties: string | Iterable<string> | null | undefined,
): boolean {
	if (textOrParties == null) return false;
	if (typeof textOrParties === 'string') {
		return BANK_OF_EAST_ASIA_RE.test(textOrParties);
	}
	for (const p of textOrParties) {
		if (BANK_OF_EAST_ASIA_RE.test(String(p || ''))) return true;
	}
	return false;
}

/**
 * Same-chain confirmation: a later filing's text cites an earlier instrument id
 * while also spelling out Bank of East Asia (e.g. 201600034410 → 201000302672).
 */
export function linkedInstrumentConfirmsBankOfEastAsia(opts: {
	laterText: string;
	earlierInstrumentIds: Iterable<string>;
}): boolean {
	const later = String(opts.laterText || '');
	if (!instrumentConfirmsBankOfEastAsia(later)) return false;
	for (const id of opts.earlierInstrumentIds) {
		const needle = String(id || '').trim();
		if (needle && later.includes(needle)) return true;
	}
	return false;
}

export function isBeaFirmSlug(slug: string | null | undefined): boolean {
	return String(slug || '').toLowerCase() === BEA_FIRM_SLUG;
}

/**
 * Filter exact-name hits for a deed party.
 * - Full `BANK OF EAST ASIA…` parties: unchanged.
 * - Bare `BEA`: keep the Hong Kong bank hit only when `instrumentContext`
 *   (party list / dense summary / raw text) confirms `BANK OF EAST ASIA`.
 */
export function filterBeaDeedHits(
	partyName: string,
	hits: string[],
	slugById: Map<string, string>,
	instrumentContext: string | Iterable<string> | null | undefined,
): string[] {
	if (!hits.length) return hits;
	const beaHitIds = hits.filter((id) => isBeaFirmSlug(slugById.get(id)));
	if (!beaHitIds.length) return hits;

	const confirmed =
		instrumentConfirmsBankOfEastAsia(partyName) ||
		instrumentConfirmsBankOfEastAsia(instrumentContext);

	if (instrumentConfirmsBankOfEastAsia(partyName)) {
		return hits;
	}

	if (isBareBeaAcronymParty(partyName)) {
		if (confirmed) return hits;
		// Drop BEA firm hits; leave any unrelated collisions for the multi-hit skip.
		return hits.filter((id) => !isBeaFirmSlug(slugById.get(id)));
	}

	// Party is neither bare BEA nor full Bank of East Asia — do not attach via
	// accidental co-hit (e.g. multi-profile collision). Drop BEA firm unless
	// the surrounding instrument already confirms the full name.
	if (!confirmed) {
		return hits.filter((id) => !isBeaFirmSlug(slugById.get(id)));
	}
	return hits;
}

/** Normalized keys that mean the Hong Kong bank (never bare "bea"). */
export const BEA_FULL_NAME_NORMS = new Set(
	[
		'the bank of east asia limited',
		'the bank of east asia ltd',
		'bank of east asia limited',
		'bank of east asia ltd',
		'the bank of east asia',
		'bank of east asia',
	].map((s) => normalizeText(s)),
);

export function isBeaFullNamePartyNorm(norm: string): boolean {
	return BEA_FULL_NAME_NORMS.has(norm) || /\bbank of east asia\b/.test(norm);
}
