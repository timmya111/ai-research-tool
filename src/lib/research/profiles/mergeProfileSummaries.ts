/**
 * Non-destructive summary merge for hydrate / research-fill-all.
 * Preserves curated /profiles/{type}/{slug} links, dedupes timeline bullets,
 * and restores any dropped internal links after an LLM/wiki rewrite.
 */

export type InternalLinkHit = { label: string; href: string; line: string };

const PROFILE_HREF_RE = /\[([^\]]+)\]\((\/profiles\/[a-z_]+\/[a-z0-9-]+)\)/gi;
const TIMELINE_HEADING_RE = /^#{1,3}\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b/i;
const SECTION_HEADING_RE = /^#{1,3}\s+/;

const STOP = new Set([
	'the',
	'and',
	'for',
	'with',
	'from',
	'that',
	'was',
	'were',
	'are',
	'has',
	'had',
	'in',
	'on',
	'at',
	'of',
	'to',
	'a',
	'an',
	'as',
	'by',
	'or',
	'its',
	'his',
	'her',
	'their',
]);

export function extractInternalLinks(md: string): Map<string, string> {
	const map = new Map<string, string>();
	for (const line of String(md || '').split('\n')) {
		PROFILE_HREF_RE.lastIndex = 0;
		for (const m of line.matchAll(PROFILE_HREF_RE)) {
			const href = m[2]!;
			if (!map.has(href)) map.set(href, line.trim());
		}
	}
	return map;
}

export function extractProfileLinkHits(md: string): InternalLinkHit[] {
	const out: InternalLinkHit[] = [];
	const seen = new Set<string>();
	for (const line of String(md || '').split('\n')) {
		PROFILE_HREF_RE.lastIndex = 0;
		for (const m of line.matchAll(PROFILE_HREF_RE)) {
			const href = m[2]!;
			if (seen.has(href)) continue;
			seen.add(href);
			out.push({ label: m[1]!, href, line: line.trim() });
		}
	}
	return out;
}

export function normalizeDateKey(line: string): string | null {
	const m = String(line || '')
		.trim()
		.match(/^-\s+\*\*([^*]+)\*\*/);
	if (!m) return null;
	return m[1]!.trim().toLowerCase().replace(/\s+/g, ' ');
}

function tokenSet(s: string): Set<string> {
	return new Set(
		String(s || '')
			.toLowerCase()
			.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
			.replace(/[^a-z0-9\s]/g, ' ')
			.split(/\s+/)
			.filter((w) => w.length > 2 && !STOP.has(w)),
	);
}

export function jaccard(a: string, b: string): number {
	const sa = tokenSet(a);
	const sb = tokenSet(b);
	if (!sa.size || !sb.size) return 0;
	let inter = 0;
	for (const w of sa) if (sb.has(w)) inter += 1;
	return inter / (sa.size + sb.size - inter);
}

export function splitSummarySections(md: string): {
	lead: string;
	timelineHeading: string | null;
	timelineBullets: string[];
	otherSections: Array<{ heading: string; body: string }>;
} {
	const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
	const leadLines: string[] = [];
	let timelineHeading: string | null = null;
	const timelineBullets: string[] = [];
	const otherSections: Array<{ heading: string; body: string }> = [];
	let mode: 'lead' | 'timeline' | 'other' = 'lead';
	let otherHeading = '';
	let otherBody: string[] = [];

	const flushOther = () => {
		if (otherHeading) {
			otherSections.push({ heading: otherHeading, body: otherBody.join('\n').trim() });
		}
		otherHeading = '';
		otherBody = [];
	};

	for (const raw of lines) {
		const line = raw;
		if (TIMELINE_HEADING_RE.test(line.trim())) {
			flushOther();
			timelineHeading = line.trim();
			mode = 'timeline';
			continue;
		}
		if (SECTION_HEADING_RE.test(line.trim()) && mode !== 'lead') {
			flushOther();
			otherHeading = line.trim();
			mode = 'other';
			continue;
		}
		if (SECTION_HEADING_RE.test(line.trim()) && mode === 'lead') {
			flushOther();
			otherHeading = line.trim();
			mode = 'other';
			continue;
		}
		if (mode === 'lead') leadLines.push(line);
		else if (mode === 'timeline') {
			if (/^\s*-\s+/.test(line)) timelineBullets.push(line.trim());
			else if (line.trim()) timelineBullets.push(line.trim());
		} else otherBody.push(line);
	}
	flushOther();

	return {
		lead: leadLines.join('\n').trim(),
		timelineHeading,
		timelineBullets,
		otherSections,
	};
}

export function mergeTimelineBullets(existing: string[], incoming: string[]): string[] {
	const out = [...existing];
	for (const inc of incoming) {
		const incKey = normalizeDateKey(inc);
		const matchIdx = out.findIndex((ex) => {
			const exKey = normalizeDateKey(ex);
			if (exKey && incKey && exKey === incKey) return jaccard(ex, inc) >= 0.35;
			return jaccard(ex, inc) >= 0.65;
		});
		if (matchIdx === -1) {
			out.push(inc);
			continue;
		}
		if (inc.length <= out[matchIdx]!.length) {
			// Keep existing; still graft any missing internal links from incoming
			const incLinks = extractInternalLinks(inc);
			let kept = out[matchIdx]!;
			for (const [href] of incLinks) {
				if (!kept.includes(href)) {
					const label =
						inc.match(new RegExp(`\\[([^\\]]+)\\]\\(${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`))?.[1] ??
						href;
					kept += ` (see [${label}](${href}))`;
				}
			}
			out[matchIdx] = kept;
			continue;
		}
		const exLinks = extractInternalLinks(out[matchIdx]!);
		let merged = inc;
		for (const [href] of exLinks) {
			if (!merged.includes(href)) {
				const label =
					out[matchIdx]!.match(
						new RegExp(`\\[([^\\]]+)\\]\\(${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`),
					)?.[1] ?? href;
				merged += ` (see [${label}](${href}))`;
			}
		}
		out[matchIdx] = merged;
	}
	return out;
}

/** Prefer newer date strings first (YYYY… lexical desc), undated last. */
export function sortTimelineBulletsNewestFirst(bullets: string[]): string[] {
	return [...bullets].sort((a, b) => {
		const da = normalizeDateKey(a) || '';
		const db = normalizeDateKey(b) || '';
		if (!da && !db) return 0;
		if (!da) return 1;
		if (!db) return -1;
		return db.localeCompare(da);
	});
}

export function restoreDroppedLinks(existingMd: string, mergedMd: string): string {
	const existingLinks = extractInternalLinks(existingMd);
	const restored: string[] = [];
	for (const [, originalLine] of existingLinks) {
		const hrefMatch = originalLine.match(/\]\((\/profiles\/[^)]+)\)/);
		const href = hrefMatch?.[1];
		if (!href) continue;
		if (!mergedMd.includes(href)) {
			restored.push(originalLine.startsWith('-') ? originalLine : `- ${originalLine}`);
		}
	}
	if (restored.length === 0) return mergedMd;
	// Prefer appending under ## Notable People when that section exists; else ## Related Records
	if (/^#{1,3}\s+Notable People\b/im.test(mergedMd)) {
		return `${mergedMd.trim()}\n\n${restored.join('\n')}\n`;
	}
	return `${mergedMd.trim()}\n\n## Related Records\n\n${restored.join('\n')}\n`;
}

export function mergeNamedSections(
	existing: Array<{ heading: string; body: string }>,
	incoming: Array<{ heading: string; body: string }>,
): Array<{ heading: string; body: string }> {
	const byKey = new Map<string, { heading: string; body: string }>();
	const keyOf = (h: string) => h.replace(/^#{1,3}\s+/, '').trim().toLowerCase();
	for (const s of existing) byKey.set(keyOf(s.heading), { ...s });
	for (const s of incoming) {
		const k = keyOf(s.heading);
		const prev = byKey.get(k);
		if (!prev) {
			byKey.set(k, { ...s });
			continue;
		}
		if (!prev.body.trim()) {
			byKey.set(k, { ...s });
			continue;
		}
		if (!s.body.trim()) continue;
		if (jaccard(prev.body, s.body) >= 0.7) {
			byKey.set(k, s.body.length > prev.body.length ? { ...s } : prev);
		} else {
			byKey.set(k, {
				heading: prev.heading,
				body: `${prev.body.trim()}\n\n${s.body.trim()}`,
			});
		}
	}
	return [...byKey.values()];
}

export type MergeProfileSummariesResult = {
	summary: string;
	restoredLinkCount: number;
	timelineMerged: boolean;
	priorSnapshot: string;
};

/**
 * Section-aware merge: keep EXISTING curated facts/links, fold INCOMING
 * lead/timeline/notes, dedupe timeline bullets, restore any dropped /profiles/ links.
 */
export function mergeProfileSummaries(existingSummary: string, incomingSummary: string): MergeProfileSummariesResult {
	const existing = String(existingSummary || '').trim();
	const incoming = String(incomingSummary || '').trim();
	const priorSnapshot = existing;

	if (!existing) {
		return {
			summary: incoming ? `${incoming}\n` : '',
			restoredLinkCount: 0,
			timelineMerged: false,
			priorSnapshot,
		};
	}
	if (!incoming || incoming === existing) {
		return {
			summary: existing.endsWith('\n') ? existing : `${existing}\n`,
			restoredLinkCount: 0,
			timelineMerged: false,
			priorSnapshot,
		};
	}

	const ex = splitSummarySections(existing);
	const inc = splitSummarySections(incoming);

	// Lead: prefer richer incoming wiki/synth lead when substantially longer, but keep
	// short curated lead sentences that carry internal links.
	let lead = inc.lead || ex.lead;
	if (ex.lead && /\]\(\/profiles\//i.test(ex.lead) && !/\]\(\/profiles\//i.test(lead)) {
		lead = `${lead}\n\n${ex.lead}`.trim();
	} else if (ex.lead && (!inc.lead || (ex.lead.length > inc.lead.length && jaccard(ex.lead, inc.lead) < 0.45))) {
		// Different curated lead — keep both briefly when not overlapping
		if (inc.lead && jaccard(ex.lead, inc.lead) < 0.45 && !inc.lead.includes(ex.lead.slice(0, 40))) {
			lead = `${inc.lead}\n\n${ex.lead}`.trim();
		}
	}

	const timelineBullets = sortTimelineBulletsNewestFirst(
		mergeTimelineBullets(ex.timelineBullets, inc.timelineBullets),
	);
	const sections = mergeNamedSections(ex.otherSections, inc.otherSections).filter((s) => {
		const h = s.heading.replace(/^#{1,3}\s+/, '').trim().toLowerCase();
		// Drop hydrate meta-notes that are not user-facing
		if (h.includes('name normalization') && /excluded from entities/i.test(s.body)) return false;
		return true;
	});

	const parts: string[] = [];
	if (lead) parts.push(lead);
	if (timelineBullets.length) {
		parts.push('', ex.timelineHeading || inc.timelineHeading || '## Timeline', ...timelineBullets);
	}
	for (const s of sections) {
		parts.push('', s.heading, s.body);
	}

	let merged = `${parts.join('\n').trim()}\n`;
	const beforeRestore = merged;
	merged = restoreDroppedLinks(existing, merged);
	const restoredLinkCount = extractInternalLinks(existing).size
		? [...extractInternalLinks(existing).keys()].filter((h) => !beforeRestore.includes(h) && merged.includes(h))
				.length
		: 0;

	return {
		summary: merged.endsWith('\n') ? merged : `${merged}\n`,
		restoredLinkCount,
		timelineMerged: timelineBullets.length > 0,
		priorSnapshot,
	};
}

/** Snapshot prior summary into metadata.fieldSources.summary.alternates (cap 3). */
export function pushSummaryAlternate(
	metadata: Record<string, unknown>,
	priorSummary: string,
	reason: string,
): Record<string, unknown> {
	const prior = String(priorSummary || '').trim();
	if (!prior) return metadata;
	const fieldSources = {
		...((metadata.fieldSources as Record<string, unknown>) || {}),
	};
	const summaryFs = {
		...((fieldSources.summary as Record<string, unknown>) || {}),
	};
	const alternates = Array.isArray(summaryFs.alternates) ? [...(summaryFs.alternates as unknown[])] : [];
	alternates.unshift({
		at: new Date().toISOString(),
		reason,
		summary: prior.slice(0, 12000),
	});
	summaryFs.alternates = alternates.slice(0, 3);
	fieldSources.summary = summaryFs;
	return { ...metadata, fieldSources };
}

export function summaryHasCuratedInternalLinks(summary: string): boolean {
	return /\]\(\/profiles\/[a-z_]+\/[a-z0-9-]+\)/i.test(String(summary || ''));
}
