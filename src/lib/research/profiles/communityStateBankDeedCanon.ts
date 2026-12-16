/**
 * Community State Bank shared-name disambiguation for county deeds.
 *
 * Multiple active FDIC charters share "Community State Bank" / "The Community
 * State Bank". Land-record grantor/grantee strings rarely include a cert number,
 * so county/state geography selects among exact-name hits instead of merging
 * unrelated banks into one node.
 *
 * OK corpus routing (primary):
 *   - Central / Kingfisher corridor → Hennessey OK Cert #27201
 *   - Southeastern OK → Poteau OK Cert #20279
 *   - Out-of-state / ambiguous (e.g. Dallas TX) → leave multi-hit unmatched
 *
 * Catch-all slug `firm:community-state-bank` is retired; do not prefer it.
 */
import { normalizeText } from '@/lib/research/profiles/normalize';

export const COMMUNITY_STATE_BANK_HENNESSEY_SLUG = 'firm:community-state-bank-hennessey-ok';
export const THE_COMMUNITY_STATE_BANK_POTEAU_SLUG = 'firm:the-community-state-bank-poteau-ok';
/** Retired lexical hub — never preferred for new deed matches. */
export const COMMUNITY_STATE_BANK_UNRESOLVED_SLUG = 'firm:community-state-bank-unresolved';
/** Legacy catch-all slug (pre-cure). */
export const COMMUNITY_STATE_BANK_LEGACY_CATCHALL_SLUG = 'firm:community-state-bank';

/** Counties that almost always mean Hennessey OK Cert #27201 in this corpus. */
const HENNESSEY_OK_COUNTIES = new Set(
	[
		'kingfisher',
		'canadian',
		'logan',
		'kay',
		'garfield',
		'oklahoma',
		'blaine',
		'major',
		'alfalfa',
		'grant',
		'noble',
		'payne',
		'lincoln',
		'cleveland',
	].map((s) => normalizeText(s)),
);

/** Counties that almost always mean Poteau OK Cert #20279 in this corpus. */
const POTEAU_OK_COUNTIES = new Set(
	[
		'le flore',
		'leflore',
		'latimer',
		'bryan',
		'choctaw',
		'haskell',
		'sequoyah',
		'pittsburg',
		'mcintosh',
		'mccurtain',
		'pushmataha',
		'atoka',
		'coal',
		'hughes',
	].map((s) => normalizeText(s)),
);

const CSB_PARTY_NORMS = new Set(
	[
		'community state bank',
		'the community state bank',
		'community state bank of hennessey',
		'community state bank hennessey',
		'community state bank of poteau',
		'community state bank poteau',
	].map((s) => normalizeText(s)),
);

/** Distinct suffixes that must not collapse onto either OK CSB charter. */
const CSB_DISTINCT_SUFFIX_RE =
	/\b(insurance|insurance\s+services|mortgage|holdings|holding\s+company|bancorp|bancshares|trust\s+company|national\s+association|n\.?\s*a\.?)\b/i;

function countyKey(raw: string | null | undefined): string {
	return normalizeText(String(raw || ''))
		.replace(/\bcounty\b/g, '')
		.replace(/\bok\b|\boklahoma\b|\btx\b|\btexas\b/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function stateKey(raw: string | null | undefined): string {
	const s = String(raw || '')
		.trim()
		.toUpperCase();
	if (!s) return '';
	if (s === 'OKLAHOMA' || s === 'OK') return 'OK';
	if (s === 'TEXAS' || s === 'TX') return 'TX';
	if (s === 'ILLINOIS' || s === 'IL') return 'IL';
	if (s === 'MISSOURI' || s === 'MO') return 'MO';
	if (s === 'WISCONSIN' || s === 'WI') return 'WI';
	if (/^[A-Z]{2}$/.test(s)) return s;
	return s.slice(0, 2);
}

export function isCommunityStateBankDeedPartyName(raw: string): boolean {
	const name = String(raw || '').trim();
	if (!name) return false;
	if (CSB_DISTINCT_SUFFIX_RE.test(name) && !/community\s+state\s+bank/i.test(name)) return false;
	const norm = normalizeText(name);
	if (CSB_PARTY_NORMS.has(norm)) return true;
	// Soft: "COMMUNITY STATE BANK", "The Community State Bank", city-qualified forms
	if (/^(?:the\s+)?community\s+state\s+bank(?:\s+(?:of\s+)?(?:hennessey|poteau|cashion))?(?:\s*,?\s*(?:ok|oklahoma))?$/i.test(name)) {
		return true;
	}
	return false;
}

export type CommunityStateBankGeoHint = {
	county?: string | null;
	state?: string | null;
	/** Free text (title/summary) that may contain county/state. */
	text?: string | null;
};

/**
 * Pick Hennessey vs Poteau from county/state when the party string is a bare CSB name.
 * Returns null when geography is missing or out-of-corpus (leave multi-hit unmatched).
 */
export function resolveCommunityStateBankSlugByGeo(hint: CommunityStateBankGeoHint): string | null {
	const county = countyKey(hint.county);
	let state = stateKey(hint.state);

	const text = String(hint.text || '');
	if (!county && text) {
		const m = text.match(
			/\b(Kingfisher|Canadian|Logan|Kay|Garfield|Oklahoma|Blaine|Le\s*Flore|Latimer|Bryan|Choctaw|Haskell|Sequoyah|Pittsburg|Dallas|Galva|Henry)\s+County\b/i,
		);
		if (m) return resolveCommunityStateBankSlugByGeo({ county: m[1], state: hint.state, text: null });
	}
	if (!state && text) {
		if (/\bOklahoma\b|\b,\s*OK\b/i.test(text)) state = 'OK';
		else if (/\bTexas\b|\b,\s*TX\b/i.test(text)) state = 'TX';
		else if (/\bIllinois\b|\b,\s*IL\b/i.test(text)) state = 'IL';
	}

	// Explicit city in party/text
	const blob = `${hint.county || ''} ${hint.state || ''} ${text}`.toLowerCase();
	if (/\bhennessey\b/.test(blob) || /\bcashion\b/.test(blob) || /\bdover\b/.test(blob)) {
		return COMMUNITY_STATE_BANK_HENNESSEY_SLUG;
	}
	if (/\bpoteau\b/.test(blob) || /\bspiro\b/.test(blob) || /\bwister\b/.test(blob) || /\btalihina\b/.test(blob) || /\bwilburton\b/.test(blob)) {
		return THE_COMMUNITY_STATE_BANK_POTEAU_SLUG;
	}

	if (state && state !== 'OK') {
		// Dallas TX / Galva IL / Shelbina MO / Union Grove WI → do not guess either OK bank
		return null;
	}

	if (county) {
		if (HENNESSEY_OK_COUNTIES.has(county)) return COMMUNITY_STATE_BANK_HENNESSEY_SLUG;
		if (POTEAU_OK_COUNTIES.has(county)) return THE_COMMUNITY_STATE_BANK_POTEAU_SLUG;
	}

	return null;
}

const RETIRED_SLUGS = new Set([
	COMMUNITY_STATE_BANK_UNRESOLVED_SLUG,
	COMMUNITY_STATE_BANK_LEGACY_CATCHALL_SLUG,
]);

/**
 * Among profile ids that matched a deed party name, prefer the geo-routed OK charter
 * when the party string is a Community State Bank form. Ambiguous / out-of-state
 * geography leaves hits untouched so associateDeeds multi-hit skip remains safe.
 */
export function preferCommunityStateBankAmongHits(
	partyName: string,
	hits: string[],
	slugById: Map<string, string>,
	hint?: CommunityStateBankGeoHint,
): string[] {
	if (!hits.length) return hits;
	if (!isCommunityStateBankDeedPartyName(partyName)) return hits;

	const preferredSlug = resolveCommunityStateBankSlugByGeo(hint || {});
	if (preferredSlug) {
		const hit = hits.find((id) => slugById.get(id) === preferredSlug);
		if (hit) return [hit];
	}

	// Drop retired catch-all / unresolved hub from multi-hit sets so a single
	// live charter can match when it is the only non-retired hit.
	const withoutRetired = hits.filter((id) => !RETIRED_SLUGS.has(slugById.get(id) || ''));
	if (withoutRetired.length === 1) return withoutRetired;
	if (withoutRetired.length === 0) return hits;

	// Still ambiguous (both OK banks + no usable geo) — leave multi-hit for skip.
	return withoutRetired;
}
