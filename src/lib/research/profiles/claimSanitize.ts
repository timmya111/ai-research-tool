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

/**
 * Gemini / external paste sometimes rewrites wiki-style `[Label](/profiles/type/slug)`
 * into Google search URLs with `q=/profiles/...`. Restore relative internal paths.
 */
export function restoreInternalProfileMarkdownLinks(text: string): string {
	let t = String(text || '');
	if (!t) return t;
	// [Label](https://www.google.com/search?q=/profiles/firm/foo) → [Label](/profiles/firm/foo)
	t = t.replace(
		/\[([^\]]+)\]\(https?:\/\/(?:www\.)?google\.com\/search\?q=((?:%2F|\/)profiles(?:%2F|\/)[^)\s]+)\)/gi,
		(_m, label: string, q: string) => {
			let path = String(q || '');
			try {
				path = decodeURIComponent(path);
			} catch {
				/* keep raw */
			}
			path = path.replace(/^\/+/, '/');
			if (!path.startsWith('/profiles/')) path = `/profiles/${path.replace(/^profiles\/?/, '')}`;
			return `[${label}](${path})`;
		},
	);
	// Bare https://www.google.com/search?q=/profiles/... (no markdown wrapper)
	t = t.replace(
		/https?:\/\/(?:www\.)?google\.com\/search\?q=((?:%2F|\/)profiles(?:%2F|\/)[^\s)\]"']+)/gi,
		(_m, q: string) => {
			let path = String(q || '');
			try {
				path = decodeURIComponent(path);
			} catch {
				/* keep raw */
			}
			path = path.replace(/^\/+/, '/');
			if (!path.startsWith('/profiles/')) path = `/profiles/${path.replace(/^profiles\/?/, '')}`;
			return path;
		},
	);
	return t;
}

/**
 * Deterministic scrub before DB writes: drop invented external markdown links / bare URLs
 * while keeping relative `/profiles/...` links (and google→internal restorations already done).
 * Keeps the visible label from `[label](http...)`; strips bare https?://\S+.
 */
export function scrubInventedExternalLinks(text: string): string {
	let t = String(text || '');
	if (!t) return t;
	// First restore any google.com/search?q=/profiles wrappers → relative paths.
	t = restoreInternalProfileMarkdownLinks(t);
	// [label](https://external...) → label  (keep relative /profiles and same-origin paths)
	t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, (_m, label: string, url: string) => {
		const u = String(url || '');
		if (/\/profiles\//i.test(u)) {
			// Absolute URL that still points at an internal profiles path — collapse to relative.
			const pathHit = u.match(/(\/profiles\/[\w:-]+(?:\/[\w.:-]+)*)/i);
			if (pathHit) return `[${label}](${pathHit[1]})`;
		}
		return String(label || '').trim();
	});
	// Bare external URLs. Keep /profiles paths; drop the rest (markdown-wrapped already handled).
	t = t.replace(/https?:\/\/[^\s)\]"']+/gi, (url: string) => {
		if (/\/profiles\//i.test(url)) {
			const pathHit = url.match(/(\/profiles\/[\w:-]+(?:\/[\w.:-]+)*)/i);
			return pathHit ? pathHit[1]! : '';
		}
		return '';
	});
	// Collapse multi-spaces in prose only — preserve fenced ASCII / code indentation.
	return collapseProseWhitespacePreserveFences(t);
}

/** Collapse runs of spaces/tabs outside markdown fences; leave fence bodies intact. */
export function collapseProseWhitespacePreserveFences(text: string): string {
	const src = String(text || '');
	if (!src) return src;
	const parts: string[] = [];
	const fenceRe = /(^```[^\n]*\n[\s\S]*?^```\s*$)/gm;
	let last = 0;
	let m: RegExpExecArray | null;
	while ((m = fenceRe.exec(src)) !== null) {
		const prose = src.slice(last, m.index);
		parts.push(prose.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1'));
		parts.push(m[1]!);
		last = m.index + m[0].length;
	}
	parts.push(src.slice(last).replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1'));
	return parts.join('').trim();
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

/** Decode common HTML entities left in scraped news quotes. */
export function decodeHtmlEntities(text: string): string {
	return String(text || '')
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&quot;/gi, '"')
		.replace(/&apos;/gi, "'")
		.replace(/&#39;/g, "'")
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&rsquo;/gi, '\u2019')
		.replace(/&lsquo;/gi, '\u2018')
		.replace(/&rdquo;/gi, '\u201D')
		.replace(/&ldquo;/gi, '\u201C')
		.replace(/&hellip;/gi, '…')
		.replace(/&#x([0-9a-f]+);/gi, (_, h) => {
			try {
				return String.fromCodePoint(Number.parseInt(h, 16));
			} catch {
				return '';
			}
		})
		.replace(/&#(\d+);/g, (_, n) => {
			try {
				return String.fromCodePoint(Number(n));
			} catch {
				return '';
			}
		});
}

const MONTH_NAME =
	'(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';

/**
 * Strip date echoes that duplicate the Overview bullet's bold date label
 * ("2026 On November 3, 2026,", "In February 2026,", "In 2019,").
 */
export function stripRedundantDatePrefixFromClaim(text: string): string {
	let t = String(text || '').replace(/\s+/g, ' ').trim();
	if (!t) return t;
	const before = t;
	// "2026 On November 3, 2026," / "On November 3, 2026,"
	t = t.replace(
		new RegExp(
			`^(?:(?:1[6-9]|20)\\d{2}\\s+)?(?:On\\s+)?${MONTH_NAME}\\.?\\s+\\d{1,2},?\\s+(?:1[6-9]|20)\\d{2},?\\s+`,
			'i',
		),
		'',
	);
	// "In February 2026," / "In Feb 2026,"
	t = t.replace(new RegExp(`^In\\s+${MONTH_NAME}\\.?\\s+(?:1[6-9]|20)\\d{2},?\\s+`, 'i'), '');
	// "In 2019," / "In 2019 "
	t = t.replace(/^In\s+(?:1[6-9]|20)\d{2},?\s+/i, '');
	// Bare "2026 On " leftover
	t = t.replace(/^(?:1[6-9]|20)\d{2}\s+On\s+/i, '');
	// Section title jammed into claim: "Fairfax County Board of Supervisors In 2019,"
	t = t.replace(
		new RegExp(
			`^[A-Z][^.!?]{2,60}?\\s+In\\s+(?:${MONTH_NAME}\\.?\\s+)?(?:1[6-9]|20)\\d{2},?\\s+`,
			'i',
		),
		'',
	);
	t = t.replace(/\s+/g, ' ').trim();
	if (t && t !== before) {
		t = t.replace(/^[a-z]/, (c) => c.toUpperCase());
	}
	return t;
}

/** Collapse "from Virginia, Virginia" / repeated trailing place tokens in taglines. */
export function dedupeRepeatedPlaceInProse(text: string): string {
	let t = String(text || '');
	// Exact repeated phrase after comma: "Virginia, Virginia" / "New York, New York" (keep NYC intentional? skip 2-word cities by requiring same token)
	t = t.replace(/\b([A-Z][A-Za-z.]{1,40}),\s+\1\b/g, '$1');
	return t;
}

/** Prefer en-dash year ranges so Overview lead year-linkifiers do not split "2009 to 2019". */
export function normalizeYearRangesInProse(text: string): string {
	let t = String(text || '');
	t = t.replace(
		/\b[Ff]rom\s+((?:1[6-9]|20)\d{2})\s+to\s+((?:1[6-9]|20)\d{2}|[Pp]resent)\b/g,
		'$1–$2',
	);
	t = t.replace(/\b((?:1[6-9]|20)\d{2})\s+to\s+((?:1[6-9]|20)\d{2})\b/g, '$1–$2');
	return t;
}

export function isJunkMilestoneClaim(text: string): boolean {
	const t = stripNestedOverviewMarkup(decodeHtmlEntities(text));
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
	// Raw HTML entities that survived decode → scraped quote dump, not a claim.
	if (/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/i.test(String(text || ''))) return true;
	// Truncated mid-quote / mid-clause news paste (no terminal punctuation, ends mid-thought).
	if (
		t.length >= 160 &&
		/[“"‘']/.test(t) &&
		!/[.!?…]"?\s*$/.test(t) &&
		/\b(?:said|says|stated|according to)\b/i.test(t)
	) {
		return true;
	}
	// Wikipedia-style bio dump used as a Timeline bullet (esp. birth rows).
	if (
		t.length >= 140 &&
		/\(born\b/i.test(t) &&
		/\bis an (?:American |British |Canadian )?(?:politician|business(?:man|woman)|actor|actress|attorney|lawyer)\b/i.test(
			t,
		)
	) {
		return true;
	}
	if (
		t.length >= 180 &&
		/\bis an (?:American |British |Canadian )?(?:politician|business(?:man|woman)|actor|actress)\b/i.test(t) &&
		/\b(?:serving as|previously served|member of the)\b/i.test(t)
	) {
		return true;
	}
	return false;
}

/**
 * Drop overview `### Sources` / `## Sources` blocks from profile summaries.
 * Provenance belongs in Sources & Identifiers (profile_identifiers), not the Overview markdown.
 */
export function stripOverviewSourcesSections(text: string): string {
	const lines = String(text || '').split('\n');
	const out: string[] = [];
	let skipping = false;
	for (const line of lines) {
		if (/^#{2,3}\s+Sources\b/i.test(line)) {
			skipping = true;
			continue;
		}
		if (skipping) {
			if (/^#{1,3}\s+/.test(line)) skipping = false;
			else continue;
		}
		out.push(line);
	}
	return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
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
	let t = scrubInventedExternalLinks(stripNestedOverviewMarkup(decodeHtmlEntities(text)));
	// Drop trailing ", null." fragments left after JSON nulls were stringified.
	t = t.replace(/,\s*null\.?/gi, '.').replace(/\s{2,}/g, ' ').trim();
	t = t.replace(/\.\s*\./g, '.').trim();
	t = normalizeYearRangesInProse(t);
	t = dedupeRepeatedPlaceInProse(t);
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
	let t = scrubInventedExternalLinks(stripNestedOverviewMarkup(decodeHtmlEntities(text)));
	t = t.replace(/,\s*null\.?/gi, '.').replace(/\s{2,}/g, ' ').trim();
	t = stripRedundantDatePrefixFromClaim(t);
	t = dedupeRepeatedPlaceInProse(t);
	if (!t || isJunkMilestoneClaim(t)) return '';
	return t.slice(0, maxLen);
}

export type TimelineMilestoneParts = { dateLabel: string; claim: string };

export type ExpandedCompoundReelection = {
	primary: TimelineMilestoneParts;
	reelect: TimelineMilestoneParts;
};

/** Last name token for claim prose (drops Jr/Sr/II…). */
export function personSurnameForClaim(personName: string | null | undefined): string {
	const parts = String(personName || '')
		.replace(/,/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	const skip = /^(?:jr\.?|sr\.?|ii|iii|iv|v|esq\.?)$/i;
	while (parts.length && skip.test(parts[parts.length - 1]!)) parts.pop();
	return parts.length ? parts[parts.length - 1]! : '';
}

const COMPOUND_REELECT_TAIL_RE =
	/[;,]?\s+re-?elected\s+in\s+((?:1[6-9]|20)\d{2})\.?$/i;

/**
 * Split "Elected to X …; re-elected in 2023" into a primary bullet + a dated
 * re-election milestone. Prefers the person's surname in the re-elect claim.
 */
export function expandCompoundReelectionMilestone(input: {
	dateLabel: string;
	claim: string;
	personName?: string | null;
}): ExpandedCompoundReelection | null {
	const dateLabel = String(input.dateLabel || '').replace(/\s+/g, ' ').trim();
	let claim = String(input.claim || '').replace(/\s+/g, ' ').trim();
	if (!dateLabel || !claim) return null;

	const m = claim.match(COMPOUND_REELECT_TAIL_RE);
	if (!m) return null;
	const reelectYear = m[1]!;
	// Avoid splitting when the primary date already is the re-elect year.
	if (dateLabel.replace(/\s+/g, '') === reelectYear) return null;

	let primaryClaim = claim.slice(0, m.index).replace(/[;,\s]+$/g, '').trim();
	if (!primaryClaim || primaryClaim.length < 12) return null;
	if (!/[.!?]$/.test(primaryClaim)) primaryClaim = `${primaryClaim}.`;

	const surname = personSurnameForClaim(input.personName);
	const officeMatch = primaryClaim.match(
		/^(?:Was\s+|Were\s+)?(?:[Ee]lected|[Ww]on(?:\s+the)?(?:\s+(?:special\s+)?election)?|[Aa]ppointed|[Nn]amed|[Ss]elected)\s+(?:as\s+)?(.+?)(?=\s*,\s*(?:succeeding|defeating|replacing|following|after|over)\b|[.;]|$)/,
	);
	let office = (officeMatch?.[1] || '').replace(/[;,\s]+$/g, '').trim();
	// Drop a trailing "succeeding …" clause if the lookahead missed.
	office = office.replace(/,?\s+(?:succeeding|defeating|replacing|following|after|over)\b.*$/i, '').trim();

	let reelectClaim = '';
	if (surname && office) {
		reelectClaim = `${surname} re-elected ${office}`;
	} else if (surname) {
		reelectClaim = `${surname} re-elected`;
	} else if (office) {
		reelectClaim = `Re-elected ${office}`;
	} else {
		reelectClaim = 'Re-elected';
	}
	reelectClaim = reelectClaim.replace(/\s+/g, ' ').trim();
	if (!/\.$/.test(reelectClaim)) reelectClaim = `${reelectClaim}.`;

	return {
		primary: { dateLabel, claim: primaryClaim },
		reelect: { dateLabel: reelectYear, claim: reelectClaim },
	};
}

const DATED_BULLET_LINE_RE =
	/^([-*•]\s+)(?:\*\*)?((?:(?:1[6-9]|20)\d{2}(?:-\d{2}(?:-\d{2})?)?(?:\s*[–—-]\s*(?:(?:1[6-9]|20)\d{2}(?:-\d{2}(?:-\d{2})?)?|present|Present))?|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(?:\d{1,2},?\s+)?(?:1[6-9]|20)\d{2}))(?:\*\*)?\s*[—–:\-]\s*(.+)$/i;

/**
 * Walk Overview ## Timeline bullets and split trailing "; re-elected in YYYY"
 * clauses into their own dated milestones (surname when personName is known).
 */
export function expandCompoundReelectionBulletsInSummary(
	summary: string,
	personName?: string | null,
): { summary: string; changed: boolean; expanded: number } {
	const src = String(summary || '');
	// Gate without `$` — the tail regex is for a single claim; summary has trailing sections.
	if (!src.trim() || !/[;,]?\s+re-?elected\s+in\s+(?:1[6-9]|20)\d{2}/i.test(src)) {
		return { summary: src, changed: false, expanded: 0 };
	}

	const lines = src.split(/\n/);
	const out: string[] = [];
	let expanded = 0;

	for (const line of lines) {
		const trimmed = line.trim();
		const bm = trimmed.match(DATED_BULLET_LINE_RE);
		if (!bm) {
			out.push(line);
			continue;
		}
		const prefix = bm[1]!;
		const dateLabel = bm[2]!.replace(/\*\*/g, '').trim();
		const claim = bm[3]!.replace(/\s+/g, ' ').trim();
		const split = expandCompoundReelectionMilestone({ dateLabel, claim, personName });
		if (!split) {
			out.push(line);
			continue;
		}
		const indent = line.match(/^\s*/)?.[0] || '';
		out.push(`${indent}${prefix}**${split.primary.dateLabel}** — ${split.primary.claim}`);
		out.push(`${indent}${prefix}**${split.reelect.dateLabel}** — ${split.reelect.claim}`);
		expanded += 1;
	}

	if (!expanded) return { summary: src, changed: false, expanded: 0 };
	return { summary: out.join('\n'), changed: true, expanded };
}
