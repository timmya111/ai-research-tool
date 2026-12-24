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

/**
 * Apply-mention fanout placeholder — must never survive as Overview lead / Timeline prose
 * after Hydrate (e.g. "Thin stub created from mention in a related profile Apply…").
 */
const THIN_STUB_PLACEHOLDER_RE =
	/thin\s+stub\s+created\s+from\s+mention\s+in\s+a\s+related\s+profile(?:\s+apply)?\.?(?:\s*awaiting\s+(?:hydrate|research\s*&\s*fill)\.?)?/i;

export function isThinStubPlaceholderLead(text: string): boolean {
	const t = String(text || '').replace(/\s+/g, ' ').trim();
	if (!t) return false;
	if (!THIN_STUB_PLACEHOLDER_RE.test(t)) return false;
	// Whole lead is the placeholder (or placeholder + tiny residue).
	const stripped = t.replace(THIN_STUB_PLACEHOLDER_RE, '').replace(/[^a-z0-9]+/gi, '').trim();
	return stripped.length < 8 || t.length < 160;
}

/** Drop mention-stub placeholder lines from Overview lead; keep ## Timeline / Sources intact. */
export function stripThinStubPlaceholderFromSummary(summary: string): string {
	const src = String(summary || '');
	if (!src || !/thin\s+stub\s+created\s+from\s+mention/i.test(src)) return src;
	const cut = src.search(/^#{1,3}\s+/m);
	const head = (cut >= 0 ? src.slice(0, cut) : src).replace(/\r\n/g, '\n');
	const tail = cut >= 0 ? src.slice(cut) : '';
	const nextHead = head
		.split(/\n/)
		.map((line) => line.replace(THIN_STUB_PLACEHOLDER_RE, '').trim())
		.filter((line) => line.length > 0)
		.join('\n')
		.trim();
	if (!nextHead) return tail.trimStart();
	return tail ? `${nextHead}\n\n${tail.trimStart()}` : nextHead;
}

/**
 * Remove empty Overview timeline headings when there are no dated bullets.
 * Ollama / auto-research often emits `## Timeline\n\n## Record & Parcel Notes` with
 * zero milestones — drop the orphan heading (and Chronology / Milestones aliases).
 */
export function stripEmptyTimelineHeadingFromSummary(summary: string): string {
	let src = String(summary || '').replace(/\r\n/g, '\n');
	if (!src) return src;
	// Heading with only blank lines until the next ## heading or EOF
	src = src.replace(
		/^#{1,3}\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\s*\n(?:[ \t]*\n)*(?=#{1,3}\s+|\s*$)/gim,
		'',
	);
	// Collapse excess blank lines left behind
	return src.replace(/\n{3,}/g, '\n\n').trim() + (src.trim() ? '\n' : '');
}

export function isJunkMilestoneClaim(text: string): boolean {
	const t = stripNestedOverviewMarkup(text);
	if (t.length < 12) return true;
	if (isContaminatedClaim(text) && t.length < 24) return true;
	if (/Affidavit|OKCR filing|Instrument:\s*I-\d|Screenshot/i.test(t)) return true;
	if (/^Born:/i.test(t)) return true;
	if (isScheduleARoleLead(t)) return true;
	if (isNullishLead(t)) return true;
	if (isThinStubPlaceholderLead(t)) return true;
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
	const src = stripThinStubPlaceholderFromSummary(String(summary || '')).trim();
	if (!src) return '';
	const cut = src.search(/^#{1,3}\s+/m);
	let head = (cut > 0 ? src.slice(0, cut) : src).trim();
	head = stripNestedOverviewMarkup(head);
	if (isScheduleARoleLead(head) || isNullishLead(head) || isThinStubPlaceholderLead(head)) return '';
	if (head.length > maxLen) head = `${head.slice(0, maxLen - 1)}…`;
	return head;
}

export function sanitizeLeadText(text: string, fallbackName: string): string {
	let t = stripNestedOverviewMarkup(text);
	// Drop trailing ", null." fragments left after JSON nulls were stringified.
	t = t.replace(/,\s*null\.?/gi, '.').replace(/\s{2,}/g, ' ').trim();
	t = t.replace(/\.\s*\./g, '.').trim();
	if (
		!t ||
		isScheduleARoleLead(t) ||
		isNullishLead(t) ||
		isThinStubPlaceholderLead(t) ||
		t.length < 12
	) {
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
