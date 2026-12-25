/** Client-safe BrokerCheck owner↔peer name matching (no node:fs). */

/** Normalize for owner↔peer name matching (Holdings without CRD, etc.). */
export function normalizeBrokercheckOwnerName(name: string): string {
	return String(name || '')
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, '')
		.replace(/(INCORPORATED|INC|LLC|LLP|CORPORATION|CORP|COMPANY|CO|LTD|LP|PLC)$/g, '');
}

/** Strip BrokerCheck "…, ESTATE OF" / "ESTATE OF …" wrappers to the underlying person name. */
export function stripBrokercheckEstateOfWrapper(name: string): string {
	return String(name || '')
		.trim()
		.replace(/\s*,\s*ESTATE\s+OF\s*$/i, '')
		.replace(/^ESTATE\s+OF\s+/i, '')
		.trim();
}

/** BrokerCheck often uses "LAST, FIRST MIDDLE"; peers use "FIRST MIDDLE LAST". */
function flipLastFirstCommaName(name: string): string | null {
	const raw = String(name || '').trim();
	const m = raw.match(/^([^,]+),\s*(.+)$/);
	if (!m) return null;
	return `${m[2].trim()} ${m[1].trim()}`;
}

/**
 * True when a Form BD Schedule A `legalName` looks like a person in BrokerCheck
 * `LAST, FIRST [MIDDLE]` order (often with no Individual CRD). Entity owners such as
 * `FOO HOLDINGS, INC.` / trusts stay false so they still name-match firm peers only.
 * `CORNISH, GARY, ESTATE OF` / `ESTATE OF GARY CORNISH` count as person-shaped.
 */
export function looksLikeBrokercheckPersonOwnerName(name: string): boolean {
	const raw = String(name || '').trim();
	const estateStripped = stripBrokercheckEstateOfWrapper(raw);
	const candidate = estateStripped !== raw ? estateStripped : raw;
	const m = candidate.match(/^([^,]+),\s*(.+)$/);
	if (!m) {
		// "ESTATE OF FIRST LAST" after strip → "FIRST LAST" (no comma) — still person-shaped
		if (estateStripped !== raw && /^[A-Za-z][A-Za-z.'\-]*(?:\s+[A-Za-z][A-Za-z.'\-]*){1,4}$/.test(candidate)) {
			return true;
		}
		return false;
	}
	const last = m[1].trim();
	const rest = m[2].trim();
	if (!last || !rest) return false;
	// Corporate comma forms: "ACME, INC." / "ACME HOLDINGS, LLC" / "CITIZENS BANK, N.A."
	if (/^(INC|LLC|LLP|CORP|LTD|LP|PLC|CO|COMPANY|N\.?A\.?)\.?$/i.test(rest)) return false;
	if (
		/\b(INC|LLC|LLP|CORP|LTD|LP|PLC|TRUST|HOLDINGS|FUND|COMPANY|BANK|N\.A\.|NATIONAL ASSOCIATION)\b/i.test(
			candidate,
		)
	)
		return false;
	// Given-name side: one to a few alphabetic tokens (FIRST [MIDDLE…])
	return /^[A-Za-z][A-Za-z.'\-]*(?:\s+[A-Za-z][A-Za-z.'\-]*){0,4}$/.test(rest);
}

export function brokercheckOwnerNamesMatch(a: string, b: string): boolean {
	const variants = (name: string) => {
		const out = [name];
		const stripped = stripBrokercheckEstateOfWrapper(name);
		if (stripped && stripped !== name) out.push(stripped);
		for (const base of [...out]) {
			const flipped = flipLastFirstCommaName(base);
			if (flipped) out.push(flipped);
		}
		return out;
	};
	for (const left of variants(a)) {
		for (const right of variants(b)) {
			const na = normalizeBrokercheckOwnerName(left);
			const nb = normalizeBrokercheckOwnerName(right);
			if (!na || !nb) continue;
			if (na === nb) return true;
			// Substring match only when names are nearly the same length.
			// Blocks "JUDITH SCHULTZ" ⊆ "Article 6th Trust … Judith Schultz TTEE" (and Cynthia Hornig ⊆ her GST trust).
			const [shorter, longer] = na.length <= nb.length ? [na, nb] : [nb, na];
			if (
				shorter.length >= 6 &&
				longer.includes(shorter) &&
				shorter.length / longer.length >= 0.85
			) {
				return true;
			}
		}
	}
	return false;
}
