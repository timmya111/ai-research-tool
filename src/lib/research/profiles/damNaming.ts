/**
 * Dam structure naming: NID / regionCategory=dam profiles should carry an
 * explicit "Dam" token in the display name and a `-dam` slug segment so URLs
 * like /profiles/structure/berrenda-mesa become …/berrenda-mesa-dam.
 */

/** Already typed as dam or an alternate hydraulic barrier (do not append "Dam"). */
const DAM_TYPE_WORD_RE = /\b(?:dams?|levees?|locks?|dikes?|weirs?)\b/i;

/** Hyphen token in a slug bare part that already marks dam-like structures. */
const DAM_SLUG_TOKEN_RE = /(?:^|-)(?:dam|dams|levee|levees|lock|locks|dike|dikes|weir|weirs)(?:-|$)/i;

export function isDamStructureMetadata(meta: Record<string, unknown> | null | undefined): boolean {
	if (!meta || typeof meta !== 'object') return false;
	if (String(meta.regionCategory || '').toLowerCase() === 'dam') return true;
	if (meta.nidId != null && String(meta.nidId).trim()) return true;
	if (meta.nidFederalId != null && String(meta.nidFederalId).trim()) return true;
	if (meta.nidUrl != null && String(meta.nidUrl).trim()) return true;
	if (meta.primaryDamType != null && String(meta.primaryDamType).trim()) return true;
	return false;
}

/** Append " Dam" when the title has no dam/levee/lock/dike/weir word. */
export function ensureDamStructureTitle(name: string): string {
	const s = String(name || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return s;
	if (DAM_TYPE_WORD_RE.test(s)) return s;
	// Prefer "Foo Dam (County, ST)" over "Foo (County, ST) Dam".
	const withParen = s.match(/^(.*?)(\s*\([^)]*\))$/);
	if (withParen) {
		const head = withParen[1].trim();
		if (!head) return `${s} Dam`;
		if (DAM_TYPE_WORD_RE.test(head)) return s;
		return `${head} Dam${withParen[2]}`;
	}
	return `${s} Dam`;
}

export function damStructureSlugNeedsSuffix(slugOrBare: string): boolean {
	const raw = String(slugOrBare || '').trim();
	if (!raw) return true;
	const bare = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw;
	return !DAM_SLUG_TOKEN_RE.test(bare);
}

/** Ensure the slug bare part ends with a `-dam` token when missing. */
export function ensureDamStructureSlugBare(slugOrBare: string): string {
	const raw = String(slugOrBare || '').trim();
	const bare = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw;
	if (!bare) return 'dam';
	if (!damStructureSlugNeedsSuffix(bare)) return bare.replace(/-+$/g, '');
	return `${bare.replace(/-+$/g, '')}-dam`;
}
