/**
 * Global rule: at most ONE LinkedIn profile URL per profiles card.
 * People: linkedin.com/in/{handle}
 * Orgs: linkedin.com/company|school|showcase/{slug}
 * Never attach multiple people's /in/ URLs to one person card (name-collision soup).
 *
 * Also: persons older than 60 (or deceased) must not be searched on LinkedIn /
 * current identity hosts — see personSkipsCurrentIdentitySources in dateResolver.
 */

/** www / bare / regional (in.linkedin.com, uk.linkedin.com, …). */
const LINKEDIN_HOST = String.raw`(?:https?:\/\/)?(?:[a-z]{2}\.)?(?:www\.)?linkedin\.com`;
const LINKEDIN_PERSON_RE = new RegExp(`${LINKEDIN_HOST}\\/in\\/([a-z0-9\\-_%]+)`, 'i');
const LINKEDIN_ORG_RE = new RegExp(
	`${LINKEDIN_HOST}\\/(?:company|school|showcase)\\/([a-z0-9\\-_%]+)`,
	'i',
);
const LINKEDIN_ANY_RE = new RegExp(
	`${LINKEDIN_HOST}\\/(?:in|company|school|showcase)\\/[a-z0-9\\-_%]+`,
	'i',
);

export function isLinkedInPersonProfileUrl(raw: string | null | undefined): boolean {
	return LINKEDIN_PERSON_RE.test(String(raw || '').trim());
}

export function isLinkedInOrgProfileUrl(raw: string | null | undefined): boolean {
	return LINKEDIN_ORG_RE.test(String(raw || '').trim());
}

export function isLinkedInProfileUrl(raw: string | null | undefined): boolean {
	return LINKEDIN_ANY_RE.test(String(raw || '').trim());
}

/** Canonical https://www.linkedin.com/in/{handle} (lowercase handle, no trailing slash/query). */
export function normalizeLinkedInPersonUrl(raw: string): string | null {
	const m = String(raw || '')
		.trim()
		.match(LINKEDIN_PERSON_RE);
	if (!m?.[1]) return null;
	const handle = decodeURIComponent(m[1]).replace(/\/+$/, '').toLowerCase();
	if (!handle || handle === 'pub' || handle === 'dir') return null;
	return `https://www.linkedin.com/in/${handle}`;
}

export function linkedInPersonHandle(raw: string): string | null {
	const n = normalizeLinkedInPersonUrl(raw);
	if (!n) return null;
	return n.replace(/^https:\/\/www\.linkedin\.com\/in\//i, '');
}

export type CapLinkedInOpts = {
	/** Prefer keeping this URL when multiple LinkedIn URLs appear (e.g. already on card). */
	preferUrl?: string | null;
	/** Drop these handles/URLs entirely (blockedLinkedInUrls / rejectLinkedInHandles). */
	blockedUrls?: string[] | null;
	blockedHandles?: string[] | null;
};

function isBlocked(url: string, opts?: CapLinkedInOpts): boolean {
	const handle = linkedInPersonHandle(url);
	const blockedUrls = (opts?.blockedUrls || []).map((u) => normalizeLinkedInPersonUrl(u) || String(u).toLowerCase());
	const blockedHandles = (opts?.blockedHandles || []).map((h) => String(h).toLowerCase().replace(/^\/+|\/+$/g, ''));
	const norm = normalizeLinkedInPersonUrl(url) || url.toLowerCase();
	if (blockedUrls.some((b) => b && (b === norm || norm.includes(String(b).toLowerCase())))) return true;
	if (handle && blockedHandles.includes(handle)) return true;
	return false;
}

/**
 * Filter a URL list so at most one LinkedIn profile URL remains.
 * Non-LinkedIn URLs pass through unchanged. Prefer `preferUrl` when set and present.
 */
export function capToSingleLinkedInProfileUrl(
	urls: Array<string | null | undefined>,
	opts?: CapLinkedInOpts,
): string[] {
	const out: string[] = [];
	let keptLinkedIn: string | null = null;
	const prefer = opts?.preferUrl ? normalizeLinkedInPersonUrl(opts.preferUrl) || opts.preferUrl : null;

	const cleaned = urls
		.map((u) => String(u || '').trim())
		.filter(Boolean)
		.filter((u) => !(isLinkedInProfileUrl(u) && isBlocked(u, opts)));

	if (prefer && cleaned.some((u) => (normalizeLinkedInPersonUrl(u) || u) === prefer || u === prefer)) {
		keptLinkedIn = prefer;
	}

	for (const u of cleaned) {
		if (!isLinkedInProfileUrl(u)) {
			out.push(u);
			continue;
		}
		const normPerson = normalizeLinkedInPersonUrl(u);
		const candidate = normPerson || u.replace(/\/+$/, '').split('?')[0];
		if (!keptLinkedIn) {
			keptLinkedIn = candidate;
			out.push(candidate);
			continue;
		}
		const keptNorm = normalizeLinkedInPersonUrl(keptLinkedIn) || keptLinkedIn;
		const candNorm = normalizeLinkedInPersonUrl(candidate) || candidate;
		if (keptNorm.toLowerCase() === candNorm.toLowerCase()) continue;
		// Different LinkedIn profile — drop (global single-LinkedIn rule).
	}
	return out;
}

/** True when adding `incoming` would violate single-LinkedIn given existing URL identifiers. */
export function wouldViolateSingleLinkedIn(
	incomingUrl: string,
	existingUrlIdentifiers: string[],
	opts?: CapLinkedInOpts,
): { violate: boolean; reason?: string; existing?: string } {
	if (!isLinkedInProfileUrl(incomingUrl)) return { violate: false };
	if (isBlocked(incomingUrl, opts)) {
		return { violate: true, reason: 'blocked_linkedin_url' };
	}
	const incomingNorm = normalizeLinkedInPersonUrl(incomingUrl) || incomingUrl.replace(/\/+$/, '').split('?')[0];
	const existingLi = existingUrlIdentifiers.filter((u) => isLinkedInProfileUrl(u));
	if (existingLi.length === 0) return { violate: false };
	for (const ex of existingLi) {
		const exNorm = normalizeLinkedInPersonUrl(ex) || ex.replace(/\/+$/, '').split('?')[0];
		if (exNorm.toLowerCase() === incomingNorm.toLowerCase()) {
			return { violate: false }; // same profile — idempotent
		}
	}
	return {
		violate: true,
		reason: 'single_linkedin_per_profile',
		existing: existingLi[0],
	};
}

export const SINGLE_LINKEDIN_PER_PROFILE_RULE =
	'SINGLE LINKEDIN PER PROFILE (GLOBAL): At most one LinkedIn profile URL (`linkedin.com/in/…` for people; `linkedin.com/company|school|showcase/…` for orgs) may exist on a card — as an identifier and in ## Sources. Never attach two different people\'s LinkedIn profiles to one person card. Extra LinkedIn hits from name search stay off the card (collision fence / metadata only).';
