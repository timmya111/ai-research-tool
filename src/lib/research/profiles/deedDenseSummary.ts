/**
 * Shared dense land_records summary builder + structural density scoring.
 * Used by PublicSearch/Tyler/OKCR associate paths and prefer-dense upsert merge
 * so re-hydrate never downgrades an already-enriched filing summary.
 */

import {
	cleanDeedPartyName,
	extractDeedIndexRefs,
	normalizeDeedDocType,
	normalizeDeedLegalDescription,
	splitDeedCoParties,
} from '@/lib/research/profiles/deedPlaceInfer';

export type DenseDeedSummaryInput = {
	docType?: string | null;
	grantors?: string | null;
	grantees?: string | null;
	/** Raw legal description from index / knowledge. */
	legal?: string | null;
	/** Book/volume/page string (e.g. "1234/56" or "Book 12, Pages 3-4"). */
	book?: string | null;
	pages?: string | null;
	/** TX PublicSearch guaranty file #. */
	gf?: string | null;
	/** Prior instrument / Doc Ref Inst. */
	inst?: string | null;
	recorded?: string | null;
	/** Trailing place/source line, e.g. "Texas · Dallas County · PublicSearch". */
	placeLabel?: string | null;
	/** Optional leading party role line (OKCR knowledge path). */
	partyLine?: string | null;
	/** Optional detail URL line. */
	detailUrl?: string | null;
	maxLen?: number;
};

/** Structural richness score for land_records summaries (higher = denser). */
export function landRecordsSummaryDensity(summary: string): number {
	const s = String(summary || '');
	if (!s.trim()) return 0;
	let score = 0;
	if (/^Type:\s*\S+/im.test(s) || /\bType:\s*\S+/i.test(s)) score += 4;
	if (/\bLegal:\s*\S+/i.test(s) || /[·•—–\-]\s*Legal:\s*\S+/i.test(s)) score += 5;
	if (/\bGrantor:\s*.+→\s*Grantee:/i.test(s) || /\bGrantor:\s*.+\s+→\s+/i.test(s)) score += 4;
	else if (/\bGrantor:\s*\S+/i.test(s) && /\bGrantee:\s*\S+/i.test(s)) score += 3;
	if (/\bBook\b/i.test(s) && /\bPages?\b/i.test(s)) score += 2;
	else if (/\bBook\b/i.test(s) || /^Book:\s*\S+/im.test(s)) score += 1;
	if (/\bGF\s*:\s*\S+/i.test(s)) score += 1;
	if (/\bInst(?:rument)?\s*:\s*\S+/i.test(s) || /\bDoc\s*Ref\s*:/i.test(s)) score += 1;
	if (/\bRecorded:\s*\S+/i.test(s)) score += 1;
	if (/Exact name match/i.test(s)) score -= 6;
	if (/on county deed index/i.test(s) && !/\bLegal:\s*\S+/i.test(s)) score -= 2;
	return score;
}

/**
 * True when incoming should replace existing for land_records upsert.
 * Prefer structural density; never downgrade denser existing text.
 * Length alone is a tie-breaker only when density is equal.
 */
export function preferLandRecordsSummary(
	incoming: string,
	existing: string,
): boolean {
	const next = String(incoming || '');
	const prev = String(existing || '');
	if (!next.trim()) return false;
	if (!prev.trim()) return true;
	const dIn = landRecordsSummaryDensity(next);
	const dEx = landRecordsSummaryDensity(prev);
	if (dIn > dEx) return true;
	if (dIn < dEx) return false;
	// Equal density: allow longer only when not replacing Legal with empty Legal.
	const inLegal = /\bLegal:\s*\S+/i.test(next);
	const exLegal = /\bLegal:\s*\S+/i.test(prev);
	if (exLegal && !inLegal) return false;
	return next.length > prev.length;
}

function cleanLegal(legal: string | null | undefined): string {
	const peeled = extractDeedIndexRefs(String(legal || ''));
	const t = normalizeDeedLegalDescription(peeled.remainder || legal);
	if (!t || /^unknown$/i.test(t) || /^long description$/i.test(t) || /^see instrument$/i.test(t)) {
		return '';
	}
	return t.slice(0, 320);
}

function cleanPartySide(raw: string | null | undefined): string {
	const parts = splitDeedCoParties(String(raw || ''));
	if (parts.length) return parts.join('; ');
	return cleanDeedPartyName(String(raw || ''));
}

function bookBit(book?: string | null, pages?: string | null): string {
	let b = String(book || '').trim();
	const p = String(pages || '').trim();
	// PublicSearch sentinel — never emit Book: --/--/--
	if (!b || /^(?:--\/--\/--|n\/?a|none|unknown|—|-|\.|\/)$/i.test(b) || /^-+\/-+\/-+$/.test(b)) {
		b = '';
	}
	if (!b && !p) return '';
	// Already formatted "Book …"
	if (/^Book\b/i.test(b)) return b;
	if (b && p) return `Book ${b}, Pages ${p}`;
	if (b.includes('/') || /\d/.test(b)) return `Book: ${b}`;
	if (b) return `Book ${b}`;
	if (p) return `Pages ${p}`;
	return '';
}

/**
 * Build a dense OKCR / PublicSearch-style multi-line summary body so Timeline
 * and Overview pin claims can render Land deed cards + Legal parcels.
 */
export function buildDenseDeedSummary(input: DenseDeedSummaryInput): string {
	const maxLen = input.maxLen && input.maxLen > 0 ? input.maxLen : 1200;
	const docType = normalizeDeedDocType(input.docType) || '';
	const grantors = cleanPartySide(input.grantors);
	const grantees = cleanPartySide(input.grantees);
	const peeled = extractDeedIndexRefs(String(input.legal || ''));
	const legal = cleanLegal(input.legal);
	const gf = String(input.gf || peeled.gf || '').trim();
	const docRef = String((input as { docRef?: string | null }).docRef || peeled.docRef || '').trim();
	const inst = String(input.inst || peeled.inst || '').trim();
	const book = bookBit(input.book || peeled.book || null, input.pages || peeled.page || null);
	const recorded = String(input.recorded || '').trim();
	const place = String(input.placeLabel || '').trim();
	const partyLine = String(input.partyLine || '').trim();
	const detailUrl = String(input.detailUrl || '').trim();

	const partyPair =
		grantors || grantees
			? `Grantor: ${grantors || '—'} → Grantee: ${grantees || '—'}`
			: null;

	return [
		partyLine || null,
		docType ? `Type: ${docType}` : null,
		partyPair,
		recorded ? `Recorded: ${recorded}` : null,
		...(peeled.pairs.length
			? peeled.pairs.filter((p) => p.key && p.value).map((p) => `${p.key}: ${p.value}`)
			: [gf ? `GF: ${gf}` : null, docRef ? `Doc Ref: ${docRef}` : null, inst ? `Inst: ${inst}` : null]),
		book || null,
		legal
			? `${/\bSURVEY\b/i.test(legal) && !/\b(?:LOT|BLOCK|L\d+|B\d+)\b/i.test(legal) ? 'Survey' : 'Legal'}: ${legal}`
			: null,
		detailUrl ? `Detail: ${detailUrl}` : null,
		place || null,
	]
		.filter(Boolean)
		.join('\n')
		.slice(0, maxLen);
}
