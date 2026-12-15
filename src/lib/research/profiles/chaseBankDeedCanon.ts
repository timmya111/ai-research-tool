/**
 * Chase Bank consumer brand ↔ JPMorgan Chase Bank, N.A. charter canon for deeds.
 *
 * County indexes often list "CHASE BANK", "JP MORGAN CHASE", or "JPMORGAN CHASE BANK"
 * without the National Association suffix. Those are the same OCC charter as
 * JPMorgan Chase Bank, N.A. — not a sibling brand entity and not Chase Securities /
 * Trust Company variants.
 *
 * Brand card `firm:chase-bank` stays for Wikipedia / Q524629; deed edges roll to N.A.
 */
import { normalizeText } from '@/lib/research/profiles/normalize';

export const CHASE_BANK_BRAND_SLUG = 'firm:chase-bank';
export const JPMORGAN_CHASE_BANK_NA_SLUG = 'firm:jpmorgan-chase-bank-national-association';

/** Normalized party keys that mean the N.A. charter (DBA / short index forms). */
const CHASE_NA_PARTY_NORMS = new Set(
	[
		'chase bank',
		'chase',
		'chase bank na',
		'chase bank n a',
		'chase bank national association',
		'chase manhattan',
		'chase manhattan bank',
		'chase manhattan bank na',
		'chase manhattan bank n a',
		'chase manhattan bank national association',
		'chase national bank',
		'jp morgan chase',
		'jp morgan chase bank',
		'jp morgan chase bank na',
		'jp morgan chase bank n a',
		'jp morgan chase bank national association',
		'jpmorgan chase',
		'jpmorgan chase bank',
		'jpmorgan chase bank na',
		'jpmorgan chase bank n a',
		'jpmorgan chase bank national association',
		'j p morgan chase bank',
		'j p morgan chase bank na',
		'j p morgan chase bank national association',
	].map((s) => normalizeText(s)),
);

/**
 * Distinct Chase/JPM party suffixes that must NOT collapse onto the N.A. bank charter.
 */
const CHASE_DISTINCT_SUFFIX_RE =
	/\b(securities|securities\s+llc|capital\s+corp|capital\s+corporation|investment|investments|asset\s+management|trust\s+company|national\s+trust|holdings|holding\s+company|private\s+bank|chase\s+home\s+finance|auto\s+finance|card\s+services|paymenttech|paymentech)\b/i;

export function isChaseNaDeedPartyName(raw: string): boolean {
	const name = String(raw || '').trim();
	if (!name) return false;
	if (CHASE_DISTINCT_SUFFIX_RE.test(name)) return false;
	const norm = normalizeText(name);
	if (CHASE_NA_PARTY_NORMS.has(norm)) return true;
	// Soft: "CHASE BANK, N.A." / "JPMORGAN CHASE BANK N.A." / "CHASE MANHATTAN BANK"
	const soft = name.replace(/\./g, '');
	if (
		/^(?:jp\s*morgan\s+)?chase(?:\s+bank)?(?:\s*,?\s*n\.?\s*a\.?)?$/i.test(soft) ||
		/^chase\s+manhattan(?:\s+bank)?(?:\s*,?\s*n\.?\s*a\.?)?$/i.test(soft) ||
		/^chase\s+national(?:\s+bank)?$/i.test(soft)
	) {
		return !CHASE_DISTINCT_SUFFIX_RE.test(name);
	}
	return false;
}

/**
 * Among profile ids that matched a deed party name, prefer the N.A. charter when the
 * party string is a Chase Bank DBA form (avoids brand/charter dual-hit skip).
 */
export function preferChaseNaAmongHits(
	partyName: string,
	hits: string[],
	slugById: Map<string, string>,
): string[] {
	if (!hits.length) return hits;
	if (!isChaseNaDeedPartyName(partyName)) return hits;
	const na = hits.find((id) => slugById.get(id) === JPMORGAN_CHASE_BANK_NA_SLUG);
	if (na) return [na];
	const brand = hits.find((id) => slugById.get(id) === CHASE_BANK_BRAND_SLUG);
	if (brand && hits.length === 1) return hits; // brand-only until N.A. exists
	return hits.filter((id) => slugById.get(id) !== CHASE_BANK_BRAND_SLUG);
}

/** Canonical display / protected-firm string for deed parsers. */
export const CHASE_NA_CANONICAL_PARTY = 'JPMORGAN CHASE BANK, N.A.';
