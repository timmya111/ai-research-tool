/**
 * Parse explicit regulatory IDs from profile summary / overview prose.
 * Used on PATCH Apply so typed labels (EIN, CIK, CRD, SEC File) land in
 * identifiers / metadata without a separate manual add step.
 */

export type ExtractedRegulatoryIds = {
	eins: string[];
	ciks: string[];
	crds: string[];
	/** Broker-dealer SEC file numbers, normalized as "8-#####". */
	bdSecFiles: string[];
	/** Investment-adviser SEC file numbers, e.g. "801-#####" / "802-#####". */
	iaSecFiles: string[];
};

function uniq(values: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const v of values) {
		const key = v.toLowerCase();
		if (!v || seen.has(key)) continue;
		seen.add(key);
		out.push(v);
	}
	return out;
}

/** Pad numeric CIK to 10 digits (EDGAR style). */
export function normalizeSecCik(raw: string): string | null {
	const digits = String(raw || '').replace(/\D/g, '');
	if (!digits || digits.length > 10) return null;
	return digits.padStart(10, '0');
}

/** Normalize BD SEC file to "8-#####" (accepts "8-70818" or bare "70818"). */
export function normalizeBdSecFile(raw: string): string | null {
	const t = String(raw || '').trim();
	const withPrefix = t.match(/^8-(\d{4,8})$/i);
	if (withPrefix) return `8-${withPrefix[1]}`;
	const bare = t.match(/^(\d{4,8})$/);
	if (bare) return `8-${bare[1]}`;
	return null;
}

/** Normalize IA SEC file (801-/802-). */
export function normalizeIaSecFile(raw: string): string | null {
	const t = String(raw || '').trim();
	const m = t.match(/^(80[12])-(\d{3,8})$/i);
	if (!m) return null;
	return `${m[1]}-${m[2]}`;
}

/** Digits-only value for metadata.bdSecNumber (matches FINRA visualizer mirror). */
export function bdSecNumberForMetadata(secFile: string): string {
	const n = normalizeBdSecFile(secFile);
	return n ? n.replace(/^8-/i, '') : String(secFile || '').replace(/\D/g, '');
}

/**
 * Extract labeled EIN / CIK / CRD / SEC File values from free text.
 * Only matches when a label is present so bare numbers in addresses are ignored.
 */
export function extractRegulatoryIdsFromText(text: string): ExtractedRegulatoryIds {
	const src = String(text || '');
	if (!src.trim()) {
		return { eins: [], ciks: [], crds: [], bdSecFiles: [], iaSecFiles: [] };
	}

	const eins: string[] = [];
	for (const m of src.matchAll(/\b(?:IRS\s+)?(?:F?EIN)\s*[:#|]?\s*`?(\d{2}-\d{7})`?\b/gi)) {
		if (m[1]) eins.push(m[1]);
	}

	const ciks: string[] = [];
	for (const m of src.matchAll(
		/\b(?:SEC\s+)?CIK\s*[:#|]?\s*`?(?:CIK)?\s*0*(\d{1,10})`?\b/gi,
	)) {
		const norm = normalizeSecCik(m[1] || '');
		if (norm) ciks.push(norm);
	}

	// Require FINRA before CRD so principal lines like "Thatcher (CRD #2564782)" stay off the firm card.
	const crds: string[] = [];
	for (const m of src.matchAll(
		/\bFINRA\s+`?CRD\s*(?:#|No\.?|Number)?\s*[:|]?\s*`?(\d{4,10})`?\b/gi,
	)) {
		if (m[1]) crds.push(m[1]);
	}

	const bdSecFiles: string[] = [];
	const iaSecFiles: string[] = [];

	// Labeled SEC File / SEC# / BD SEC / IA SEC
	for (const m of src.matchAll(
		/\b(?:SEC\s+File(?:\s*Number)?|SEC\s*#|BD\s*SEC(?:\s*#|Number)?|IA\s*SEC(?:\s*#|Number)?)\s*[:|]?\s*`?((?:8|80[12])-\d{3,8}|\d{4,8})`?\b/gi,
	)) {
		const raw = (m[1] || '').trim();
		const label = (m[0] || '').toUpperCase();
		if (/^80[12]-/i.test(raw) || /\bIA\s*SEC/i.test(label)) {
			const ia = normalizeIaSecFile(raw) || (/^80[12]-/i.test(raw) ? raw : null);
			if (ia) iaSecFiles.push(ia);
			continue;
		}
		const bd = normalizeBdSecFile(raw);
		if (bd) bdSecFiles.push(bd);
	}

	// Shorthand in identifier lines: SEC `8-70818` (backticks or after "SEC" without File)
	for (const m of src.matchAll(/\bSEC\s*`((?:8|80[12])-\d{3,8})`/gi)) {
		const raw = (m[1] || '').trim();
		if (/^80[12]-/i.test(raw)) {
			const ia = normalizeIaSecFile(raw);
			if (ia) iaSecFiles.push(ia);
		} else {
			const bd = normalizeBdSecFile(raw);
			if (bd) bdSecFiles.push(bd);
		}
	}

	return {
		eins: uniq(eins),
		ciks: uniq(ciks),
		crds: uniq(crds),
		bdSecFiles: uniq(bdSecFiles),
		iaSecFiles: uniq(iaSecFiles),
	};
}
