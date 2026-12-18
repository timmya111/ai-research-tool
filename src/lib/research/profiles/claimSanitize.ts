/**
 * Strip recursive Overview formatting contamination from lead / milestone claim text.
 *
 * dated_expressive hydrates feed the current summary (lead + ## Timeline + ### Sources)
 * back into Ollama as "Current Profile Summary". Without sanitization, models echo those
 * section headers and "Current Profile Summary:" into milestone claims, which then get
 * re-synced into timeline_entries and Overview bullets.
 */

const SECTION_CUT_RE =
	/\s*(?:#{1,3}\s+(?:Timeline|Chronology|History|Key Dates|Milestones|Sources|Land Deeds|Registration Notes|Record & Parcel Notes)\b|Current Profile Summary\s*:)/i;

const CONTAMINATION_RE =
	/#{1,3}\s+(?:Timeline|Chronology|History|Key Dates|Milestones|Sources)\b|Current Profile Summary\s*:/i;

/** Schedule A / Form BD role labels that must never stand in as a firm Overview lead. */
const SCHEDULE_A_ROLE_LEAD_RE =
	/^\*{0,2}\s*(?:OWNER|PARENT COMPANY|DIRECT OWNER|INDIRECT OWNER|SHAREHOLDER|PRINCIPAL SHAREHOLDER|CONTROL PERSON|EXECUTIVE OFFICER|DIRECTOR|PARTNER|MEMBER|MANAGING MEMBER|OFFICER)\s*\*{0,2}\s+at\b/i;

const FINRA_OWNER_STUB_RE = /\(FINRA Direct Owner\s*\/\s*Executive Officer/i;

/** Cut nested overview markup; collapse whitespace. */
export function stripNestedOverviewMarkup(text: string): string {
	let t = String(text || '');
	const cut = t.search(SECTION_CUT_RE);
	if (cut >= 0) t = t.slice(0, cut);
	return t.replace(/\s+/g, ' ').trim();
}

export function isContaminatedClaim(text: string): boolean {
	return CONTAMINATION_RE.test(String(text || ''));
}

/** Thin Schedule A peer stub used as an Overview lead (e.g. "**OWNER** at X (FINRA Direct Owner…)"). */
export function isScheduleARoleLead(text: string): boolean {
	const t = String(text || '').replace(/\s+/g, ' ').trim();
	if (!t) return false;
	if (SCHEDULE_A_ROLE_LEAD_RE.test(t)) return true;
	if (FINRA_OWNER_STUB_RE.test(t) && t.length < 220) return true;
	return false;
}

/** Leads like "Henry C. Beck Co., null." from JSON null stringification. */
export function isNullishLead(text: string): boolean {
	const t = String(text || '').replace(/\s+/g, ' ').trim();
	if (!t) return true;
	if (/^null\.?$/i.test(t)) return true;
	if (/,\s*null\.?\s*$/i.test(t)) return true;
	if (/\bnull\b/i.test(t) && t.replace(/\bnull\b/gi, '').replace(/[^a-z0-9]+/gi, '').length < 8) return true;
	return false;
}

export function isJunkMilestoneClaim(text: string): boolean {
	const t = stripNestedOverviewMarkup(text);
	if (t.length < 12) return true;
	if (isContaminatedClaim(text) && t.length < 24) return true;
	if (/Affidavit|OKCR filing|Instrument:\s*I-\d|Screenshot/i.test(t)) return true;
	if (/^Born:/i.test(t)) return true;
	if (isScheduleARoleLead(t)) return true;
	if (isNullishLead(t)) return true;
	if (/Welcome\s+You['’]?ve\s+reached/i.test(t)) return true;
	if (/Send\s+along\s+your\s+tips/i.test(t)) return true;
	if (/tell\s+your\s+friends\s+to\s+subscribe/i.test(t)) return true;
	if (/\b@\w+\.(?:com|org|net)\b/i.test(t) && /(?:tips|feedback|subscribe|song\s+recommendations)/i.test(t)) {
		return true;
	}
	return false;
}

/**
 * Evidence for Ollama: lead prose only — never the formatted ## Timeline / ### Sources block,
 * which models otherwise parrot into milestone claim fields.
 */
export function extractLeadOnlyForEvidence(summary: string, maxLen = 4000): string {
	const src = String(summary || '').trim();
	if (!src) return '';
	const cut = src.search(/^#{1,3}\s+/m);
	let head = (cut > 0 ? src.slice(0, cut) : src).trim();
	head = stripNestedOverviewMarkup(head);
	if (isScheduleARoleLead(head) || isNullishLead(head)) return '';
	if (head.length > maxLen) head = `${head.slice(0, maxLen - 1)}…`;
	return head;
}

export function sanitizeLeadText(text: string, fallbackName: string): string {
	let t = stripNestedOverviewMarkup(text);
	// Drop trailing ", null." fragments left after JSON nulls were stringified.
	t = t.replace(/,\s*null\.?/gi, '.').replace(/\s{2,}/g, ' ').trim();
	t = t.replace(/\.\s*\./g, '.').trim();
	if (!t || isScheduleARoleLead(t) || isNullishLead(t) || t.length < 12) {
		const name = String(fallbackName || '').trim() || 'Profile';
		return /\.$/.test(name) ? name : `${name}.`;
	}
	return t.slice(0, 900);
}

export function sanitizeMilestoneClaim(text: string, maxLen = 500): string {
	let t = stripNestedOverviewMarkup(text);
	t = t.replace(/,\s*null\.?/gi, '.').replace(/\s{2,}/g, ' ').trim();
	if (!t || isJunkMilestoneClaim(t)) return '';
	return t.slice(0, maxLen);
}
