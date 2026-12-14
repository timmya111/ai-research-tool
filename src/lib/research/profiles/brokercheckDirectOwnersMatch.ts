/** Client-safe BrokerCheck owner↔peer name matching (no node:fs). */

/** Normalize for owner↔peer name matching (Holdings without CRD, etc.). */
export function normalizeBrokercheckOwnerName(name: string): string {
	return String(name || '')
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, '')
		.replace(/(INCORPORATED|INC|LLC|LLP|CORPORATION|CORP|COMPANY|CO|LTD|LP|PLC)$/g, '');
}

/** BrokerCheck often uses "LAST, FIRST MIDDLE"; peers use "FIRST MIDDLE LAST". */
function flipLastFirstCommaName(name: string): string | null {
	const raw = String(name || '').trim();
	const m = raw.match(/^([^,]+),\s*(.+)$/);
	if (!m) return null;
	return `${m[2].trim()} ${m[1].trim()}`;
}

export function brokercheckOwnerNamesMatch(a: string, b: string): boolean {
	const variants = (name: string) => {
		const out = [name];
		const flipped = flipLastFirstCommaName(name);
		if (flipped) out.push(flipped);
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
