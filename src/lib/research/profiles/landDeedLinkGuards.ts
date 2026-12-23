/**
 * Guards for county land-deed coparty edges:
 * - Keep deed `business_tie`s out of Employment History
 * - Block Oklahoma County–style multi-instrument fan-out in syncExistingLandDeedLinks
 * - Collapse truncated OCR bank party tokens (e.g. STANLEY PRIVATE BANK NA)
 */

/** Soft cap: a single deed document should not pairwise-link dozens of unrelated parties. */
export const MAX_DEED_COPARTY_CLIQUE = 12;

export function isLandDeedBusinessTie(input: {
	relationType: string;
	roleLabel?: string | null;
	sourceCorpus?: string | null;
	angle?: string | null;
}): boolean {
	if (input.relationType !== 'business_tie') return false;
	const role = String(input.roleLabel || '');
	if (/^Land deed\b/i.test(role)) return true;
	// Mineral / lease / assignment counterparties are Connected Profiles — never Employment.
	if (
		/\bLEASE_OR_DEED_COUNTERPARTY\b|\bASSIGNMENT_COUNTERPARTY\b|\bMINERAL_OWNER\b|\bCO[_-]?HEIR\b|\bGRANTOR\b|\bGRANTEE\b/i.test(
			role,
		)
	) {
		return true;
	}
	if (String(input.angle || '') === 'land_records') return true;
	const corpus = String(input.sourceCorpus || '');
	return (
		corpus === 'fill-all-deed-coparty' ||
		corpus === 'land-deed-associate' ||
		corpus.startsWith('land-deed')
	);
}

/**
 * Extract a stable instrument id from a deed title/summary.
 * Returns null for generic buckets like "Oklahoma County: Instrument" with no number —
 * those must not cross-link profiles (MSPBNA OK County fan-out root cause).
 */
export function extractDeedInstrumentId(
	title: string,
	summary?: string | null,
): string | null {
	const blob = `${String(title || '')}\n${String(summary || '')}`;
	const okcr = blob.match(/\bI-\d{4}-\d{5,}\b/i);
	if (okcr) return okcr[0]!.toUpperCase();
	// TX Tyler / PublicSearch style instrument numbers (8–14 digits, often YYYY…)
	const labeled = blob.match(
		/\b(?:Instrument|Doc(?:ument)?(?:\s*(?:No\.?|#))?|Inst(?:\.|rument)?(?:\s*#)?|File\s*#?)\s*[:#]?\s*([A-Z0-9-]{6,})\b/i,
	);
	if (labeled) {
		const v = labeled[1]!.replace(/[^\dA-Za-z-]/g, '');
		if (/\d{6,}/.test(v)) return v.toUpperCase();
	}
	// Tarrant / some Tyler letter-prefixed ids (e.g. D225237104)
	const letterPrefixed = blob.match(/\b([A-Z]\d{6,14})\b/i);
	if (letterPrefixed && !/^I-/i.test(letterPrefixed[1]!)) return letterPrefixed[1]!.toUpperCase();
	const longDigit = blob.match(/\b(20\d{2}\d{6,14})\b/);
	if (longDigit) return longDigit[1]!;
	const midDigit = blob.match(/\b(\d{8,14})\b/);
	if (midDigit) return midDigit[1]!;
	return null;
}

/** True when the title/summary lacks a usable instrument id (unsafe for multi-profile grouping). */
export function isWeakDeedDocKey(title: string, summary?: string | null): boolean {
	return !extractDeedInstrumentId(title, summary);
}

/**
 * Oklahoma County (and similar) bulk-ingestion dumps that concatenate dozens of
 * grantors (`Grantor: OKLAHOMA TAX COMMISSION; Grantor: MIDFIRST BANK; Grantor:
 * BANK OF AMERICA…`) without a specific instrument id. These must never create
 * pairwise Connected Profiles (MSPBNA / UBS Bank USA / Love Beal & Nixon fan-outs).
 */
export function isOklahomaCountyMultiGrantorBoilerplate(
	evidence: string,
	title?: string | null,
): boolean {
	const blob = `${String(title || '')}\n${String(evidence || '')}`;
	if (!blob.trim()) return false;
	const hasTaxMidfirst =
		/OKLAHOMA\s+TAX\s+COMMISSION/i.test(blob) && /MIDFIRST/i.test(blob);
	if (hasTaxMidfirst) return true;
	const grantorHits = blob.match(/\bGrantor\s*:/gi);
	if ((grantorHits?.length || 0) >= 3 && isWeakDeedDocKey(blob, blob)) return true;
	if (
		/Oklahoma\s+County\s*:\s*Instrument\b/i.test(blob) &&
		isWeakDeedDocKey(blob, blob) &&
		/MIDFIRST|BANCFIRST|BANK OF AMERICA|OKLAHOMA TAX/i.test(blob)
	) {
		return true;
	}
	return false;
}

/**
 * Evidence for a land-deed edge must name the bank/person being linked when the
 * evidence is a county instrument dump. Used to refuse Oklahoma Tax Commission–
 * style boilerplate edges that never mention the profile.
 */
export function evidenceNamesDeedParty(
	evidence: string,
	partyNeedles: string[],
): boolean {
	const upper = String(evidence || '').toUpperCase();
	if (!upper.trim()) return false;
	for (const raw of partyNeedles) {
		const n = String(raw || '')
			.trim()
			.toUpperCase()
			.replace(/\s+/g, ' ');
		if (n.length < 4) continue;
		if (upper.includes(n)) return true;
		// Allow NA / N.A. / National Association variants for bank names
		const compact = n
			.replace(/\bN\.?\s*A\.?\b/g, 'NA')
			.replace(/\bNATIONAL ASSOCIATION\b/g, 'NA')
			.replace(/[.,]/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
		if (compact.length >= 4 && upper.replace(/\bN\.?\s*A\.?\b/g, 'NA').includes(compact)) {
			return true;
		}
	}
	return false;
}

/**
 * Drop truncated OCR bank tokens when the full bank name is already on the same
 * instrument (e.g. "STANLEY PRIVATE BANK NA" beside "MORGAN STANLEY PRIVATE BANK NA").
 */
export function collapseTruncatedDeedPartyNames<T extends { name: string }>(
	parties: T[],
): T[] {
	if (parties.length < 2) return parties;
	const norms = parties.map((p) =>
		String(p.name || '')
			.toUpperCase()
			.replace(/[.,]/g, ' ')
			.replace(/\s+/g, ' ')
			.trim(),
	);
	const hasFullMorganPrivate = norms.some((n) =>
		/\bMORGAN\s+STANLEY\s+PRIVATE\s+BANK\b/.test(n),
	);
	if (!hasFullMorganPrivate) return parties;
	return parties.filter((p, i) => {
		const n = norms[i]!;
		// Truncation that dropped leading "MORGAN "
		if (/^STANLEY\s+PRIVATE\s+BANK(\s+NA|\s+N\.?\s*A\.?)?$/.test(n)) return false;
		return true;
	});
}

/**
 * County clerk / public-directory contact leads (VFD, civic boards, etc.) are
 * listed relationships — not paid employment stints. Keep them out of
 * Employment History (Current/Previous) so they do not look like terminated jobs.
 * Edges remain on Connected Profiles via employed_by / affiliated_with.
 */
export function isDirectoryContactLeadLink(input: {
	relationType?: string | null;
	roleLabel?: string | null;
	evidenceNote?: string | null;
	status?: string | null;
}): boolean {
	const role = String(input.roleLabel || "");
	const note = String(input.evidenceNote || "");
	const status = String(input.status || "");
	if (/DIRECTORY_CONTACT_LEAD|CONTACT_LEAD_LISTED|directory_contact_lead/i.test(role)) return true;
	if (/status\s*=\s*listed/i.test(note) && /directory|clerk|contact.?lead|fire.?department/i.test(`${role}\n${note}`)) {
		return true;
	}
	if (status === "listed" && /directory|contact.?lead/i.test(role)) return true;
	return false;
}
