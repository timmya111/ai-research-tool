import { getProfilesDb } from '@/lib/research/profiles/db';
import {
	isIsoDateAfterLocalToday,
	normalizeIsoDate,
	sha256Key,
} from '@/lib/research/profiles/normalize';
import { matchSummaryDateRangeBullet } from '@/lib/research/profiles/timelineRangeNest';
import { getProfile, upsertTimelineEntry } from '@/lib/research/profiles/store';
import type { TimelineAngle } from '@/lib/research/profiles/types';
import {
	expandCompoundReelectionBulletsInSummary,
	expandCompoundReelectionMilestone,
	isJunkMilestoneClaim,
	sanitizeMilestoneClaim,
	stripThinStubPlaceholderFromSummary,
} from '@/lib/research/profiles/claimSanitize';

const OWN_SOURCE = 'summary-timeline';
const MIRROR_SOURCE = 'summary-timeline-mirror';

const HEADING_RE = /^#{1,3}\s+(.+)$/;
const BULLET_RE = /^[-*•]\s+(.+)$/;
/** Same family of date labels as ProfilesClient SUMMARY_DATED_BULLET_RE (server-side). */
const DATED_BULLET_RE =
	/^(?:\*\*)?((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+(?:1[6-9]|20)\d{2}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(?:1[6-9]|20)\d{2}|(?:Spring|Summer|Fall|Autumn|Winter)\s+(?:1[6-9]|20)\d{2}|(?:1[6-9]|20)\d{2}-\d{2}-\d{2}|\d{2}-\d{2}-(?:1[6-9]|20)\d{2}|(?:1[6-9]|20)\d{2}-\d{2}(?:-\d{2})?\s*[–—-]\s*(?:(?:1[6-9]|20)\d{2}-\d{2}(?:-\d{2})?|present|Present)|(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?\s*[–—-]\s*(?:(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?|present|Present)|(?:1[6-9]|20)\d{2}\s*[–—-]\s*(?:(?:1[6-9]|20)\d{2}|present|Present)|(?:1[6-9]|20)\d{2}-\d{2}|\d{2}-(?:1[6-9]|20)\d{2}|(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?|(?:Post|Pre|After|Before)(?:-|\s+)(?:1[6-9]|20)\d{2}s?|(?:1[6-9]|20)\d{2}\+|(?:1[6-9]|20)\d{2})(?:\s*\([^)]*\))?(?:\*\*)?\s*[—–:\-]\s*(.+)$/i;
/** Bold year/range prefix without punctuation (e.g. `* **1945** adopted a formal constitution…`). */
const BOLD_DATED_BULLET_RE =
	/^\*\*((?:1[6-9]|20)\d{2}(?:\s*[–—-]\s*(?:(?:1[6-9]|20)\d{2}|present|Present))?)\*\*\s+(?![—–:\-])(.+)$/i;
/** Century / circa-BCE period titles: `* **14th–17th c.** — …` / `* **c. 9600–8000 BCE** — …`. */
const TITLED_PERIOD_BULLET_RE =
	/^\*\*((?:\d{1,2}(?:st|nd|rd|th)(?:\s*[–—-]\s*\d{1,2}(?:st|nd|rd|th))?\s+c(?:entur(?:y|ies))?\.?(?:\s*(?:CE|AD|BCE|BC))?|(?:c\.?\s*)?\d{3,5}(?:\s*[–—-]\s*\d{3,5})?\s*(?:BCE|BC|CE|AD)))\*\*\s*[—–:\-]\s*(.+)$/i;

function matchDatedBullet(content: string): RegExpMatchArray | null {
	return content.match(DATED_BULLET_RE) || content.match(BOLD_DATED_BULLET_RE) || content.match(TITLED_PERIOD_BULLET_RE);
}

const MONTH_INDEX: Record<string, string> = {
	jan: '01',
	january: '01',
	feb: '02',
	february: '02',
	mar: '03',
	march: '03',
	apr: '04',
	april: '04',
	may: '05',
	jun: '06',
	june: '06',
	jul: '07',
	july: '07',
	aug: '08',
	august: '08',
	sep: '09',
	sept: '09',
	september: '09',
	oct: '10',
	october: '10',
	nov: '11',
	november: '11',
	dec: '12',
	december: '12',
};
const MONTH_NAME_PATTERN =
	'(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';

export type ParsedSummaryTimelineItem = {
	eventDate: string | null;
	endDate: string | null;
	title: string;
	summary: string;
	rawDateLabel: string;
};

export type SyncSummaryTimelineResult = {
	parsed: number;
	upsertedOwn: number;
	removedOwn: number;
	mirroredRelated: number;
	relatedProfileIds: string[];
};

function stripMd(s: string): string {
	return String(s || '')
		.replace(/\*\*/g, '')
		.replace(/__/g, '')
		.replace(/`+/g, '')
		.trim();
}

function titleFromBody(body: string): string {
	const clean = stripMd(body).replace(/\s+/g, ' ').trim();
	if (!clean) return 'Untitled milestone';
	// Prefer a leading short label before an em/en dash when present.
	const dashed = clean.match(/^(.{3,80}?)\s*[—–:]\s+\S/);
	if (dashed) {
		return dashed[1]!.replace(/[.\s]+$/g, '').trim().slice(0, 160);
	}
	// First sentence; keep common abbreviations and middle initials ("Brent A. Pugh") intact.
	// Masks are length-preserving so the cut index still lines up with `clean`.
	const protected_ = clean
		.replace(/\be\.g\./gi, 'e_g_')
		.replace(/\bi\.e\./gi, 'i_e_')
		.replace(/\bU\.S\./g, 'U_S_')
		.replace(/\betc\./gi, 'etc_')
		.replace(/\b([A-Z])\.(?=\s+[A-Z])/g, '$1_');
	const cut = protected_.search(/\.\s+/);
	const first = cut >= 0 ? clean.slice(0, cut) : clean;
	return first.replace(/[.\s]+$/g, '').trim().slice(0, 160) || 'Untitled milestone';
}

/**
 * True when a Timeline date label resolves to a calendar day/month/year strictly
 * after local today (America/Chicago). Future deadlines must remount onto the
 * generating event's date — they are not their own Timeline stamps.
 */
export function isFutureTimelineDateLabel(raw: string | null | undefined): boolean {
	const label = stripMd(String(raw || '')).replace(/\s+/g, ' ').trim();
	if (!label) return false;
	const { eventDate } = parseTimelineDateLabel(label);
	if (!eventDate) return false;
	return isIsoDateAfterLocalToday(eventDate);
}

/**
 * Remount (or drop) Overview ## Timeline bullets whose date is after local today.
 * When `eventDateLabel` is provided (the historic event / article date the claim
 * was generated from), rewrite the bullet onto that date and keep the claim text.
 * Without a remount target, drop the future-dated bullet.
 */
export function remountFutureDatedTimelineBulletsInSummary(
	summary: string,
	eventDateLabel?: string | null,
): {
	summary: string;
	changed: boolean;
	remounted: number;
	removed: number;
} {
	const src = String(summary || '');
	if (!src.trim()) return { summary: src, changed: false, remounted: 0, removed: 0 };
	const remountLabel = stripMd(String(eventDateLabel || ''))
		.replace(/\s+/g, ' ')
		.trim();
	const canRemount = Boolean(remountLabel) && !isFutureTimelineDateLabel(remountLabel);
	const lines = src.split(/\n/);
	const spans = findTimelineSectionSpans(lines);
	if (!spans.length) return { summary: src, changed: false, remounted: 0, removed: 0 };

	let remounted = 0;
	let removed = 0;
	const out = [...lines];
	for (let si = spans.length - 1; si >= 0; si--) {
		const span = spans[si]!;
		const kept: string[] = [];
		for (let i = span.bodyStart; i < span.bodyEnd; i++) {
			const line = out[i] || '';
			const m = line.trim().match(BULLET_RE);
			if (!m) {
				kept.push(line);
				continue;
			}
			const dated = matchDatedBullet(m[1]!.trim());
			if (!dated) {
				kept.push(line);
				continue;
			}
			const dateLabel = stripMd(dated[1] || '').replace(/\s+/g, ' ').trim();
			const claim = stripMd(dated[2] || '').replace(/\s+/g, ' ').trim();
			if (!isFutureTimelineDateLabel(dateLabel)) {
				kept.push(line);
				continue;
			}
			if (canRemount && claim) {
				const indent = line.match(/^\s*/)?.[0] || '';
				kept.push(`${indent}- **${remountLabel}** — ${claim}`);
				remounted += 1;
			} else {
				removed += 1;
			}
		}
		out.splice(span.bodyStart, span.bodyEnd - span.bodyStart, ...kept);
	}
	if (!remounted && !removed) return { summary: src, changed: false, remounted: 0, removed: 0 };
	return { summary: out.join('\n'), changed: true, remounted, removed };
}

/** @deprecated Prefer remountFutureDatedTimelineBulletsInSummary with the event date. */
export function stripFutureDatedTimelineBulletsFromSummary(summary: string): {
	summary: string;
	changed: boolean;
	removed: number;
} {
	const r = remountFutureDatedTimelineBulletsInSummary(summary, null);
	return { summary: r.summary, changed: r.changed, removed: r.removed + r.remounted };
}

/** Parse a display/ISO date label into eventDate + optional endDate. */
export function parseTimelineDateLabel(raw: string): {
	eventDate: string | null;
	endDate: string | null;
} {
	const s = stripMd(raw);
	if (!s || /^undated$/i.test(s) || /^present$/i.test(s)) {
		return { eventDate: null, endDate: null };
	}

	// Exact single dates (ISO YYYY-MM-DD, US MM-DD-YYYY / MM/DD/YYYY, YYYY-MM, MM-YYYY)
	// MUST be checked BEFORE range matching so "11-25-2026" is not misread as "11-25" – "2026".
	const exactIsoDay = s.match(/^((?:1[6-9]|20)\d{2})-(\d{2})-(\d{2})$/);
	if (exactIsoDay) {
		return { eventDate: `${exactIsoDay[1]}-${exactIsoDay[2]}-${exactIsoDay[3]}`, endDate: null };
	}

	const exactUsDay = s.match(/^(\d{1,2})[-/](\d{1,2})[-/]((?:1[6-9]|20)\d{2})$/);
	if (exactUsDay) {
		const mm = Number(exactUsDay[1]);
		const dd = Number(exactUsDay[2]);
		if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
			return {
				eventDate: `${exactUsDay[3]}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
				endDate: null,
			};
		}
	}

	const exactIsoMonth = s.match(/^((?:1[6-9]|20)\d{2})-(\d{2})$/);
	if (exactIsoMonth) {
		const mm = Number(exactIsoMonth[2]);
		if (mm >= 1 && mm <= 12) {
			return { eventDate: `${exactIsoMonth[1]}-${exactIsoMonth[2]}`, endDate: null };
		}
	}

	const exactUsMonth = s.match(/^(\d{2})-((?:1[6-9]|20)\d{2})$/);
	if (exactUsMonth) {
		const mm = Number(exactUsMonth[1]);
		if (mm >= 1 && mm <= 12) {
			return { eventDate: `${exactUsMonth[2]}-${exactUsMonth[1]}`, endDate: null };
		}
	}

	const decadeRange = s.match(
		/^(?:(?:Late|Early|Mid)(?:-|\s+))?((?:1[6-9]|20)\d)0s\s*[–—-]\s*(?:(?:Late|Early|Mid)(?:-|\s+))?((?:1[6-9]|20)\d)0s$/i,
	);
	if (decadeRange) {
		const start = `${decadeRange[1]}0`;
		const end = `${decadeRange[2]}9`;
		return { eventDate: start, endDate: end };
	}

	const decade = s.match(/^(?:(?:Late|Early|Mid)(?:-|\s+))?((?:1[6-9]|20)\d)0s$/i);
	if (decade) {
		const y = `${decade[1]}0`;
		return { eventDate: y, endDate: String(Number(y) + 9) };
	}

	const range = s.match(
		new RegExp(
			`^(.+?)\\s*[–—-]\\s*(present|Present|(?:1[6-9]|20)\\d{2}(?:-\\d{2}(?:-\\d{2})?)?|(?:(?:Late|Early|Mid)(?:-|\\s+))?(?:1[6-9]|20)\\d{2}s?|${MONTH_NAME_PATTERN}\\.?(?:\\s+\\d{1,2},?)?\\s+(?:1[6-9]|20)\\d{2})$`,
			'i',
		),
	);
	if (range) {
		const endRaw = range[2]!;
		const end = /^present$/i.test(endRaw) ? null : parseTimelineDateLabel(endRaw).eventDate;
		const fallbackYear = end ? Number(end.slice(0, 4)) : undefined;
		const start = parseTimelineDateRangeEndpoint(range[1]!, fallbackYear);
		return { eventDate: start, endDate: end };
	}

	const monthDay = s.match(
		/^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),?\s+((?:1[6-9]|20)\d{2})$/i,
	);
	if (monthDay) {
		const mm = MONTH_INDEX[monthDay[1]!.toLowerCase().replace(/\.$/, '')];
		if (mm) {
			return {
				eventDate: `${monthDay[3]}-${mm}-${String(Number(monthDay[2])).padStart(2, '0')}`,
				endDate: null,
			};
		}
	}

	const monthYear = s.match(
		/^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+((?:1[6-9]|20)\d{2})$/i,
	);
	if (monthYear) {
		const mm = MONTH_INDEX[monthYear[1]!.toLowerCase().replace(/\.$/, '')];
		if (mm) return { eventDate: `${monthYear[2]}-${mm}`, endDate: null };
	}

	const season = s.match(/^(Spring|Summer|Fall|Autumn|Winter)\s+((?:1[6-9]|20)\d{2})$/i);
	if (season) {
		const mm =
			/spring/i.test(season[1]!) ? '03'
			: /summer/i.test(season[1]!) ? '06'
			: /winter/i.test(season[1]!) ? '12'
			:	'09';
		return { eventDate: `${season[2]}-${mm}`, endDate: null };
	}

	const iso = normalizeIsoDate(s);
	return { eventDate: iso.date, endDate: null };
}

function parseTimelineDateRangeEndpoint(raw: string, fallbackYear?: number): string | null {
	const parsed = parseTimelineDateLabel(raw).eventDate;
	if (parsed || !fallbackYear) return parsed;
	const s = stripMd(raw);
	const monthOnly = s.match(new RegExp(`^${MONTH_NAME_PATTERN}\\.?$`, 'i'));
	if (monthOnly) return parseTimelineDateLabel(`${s} ${fallbackYear}`).eventDate;
	const monthDay = s.match(new RegExp(`^(${MONTH_NAME_PATTERN})\\.?\\s+(\\d{1,2})$`, 'i'));
	if (monthDay) return parseTimelineDateLabel(`${monthDay[1]} ${monthDay[2]}, ${fallbackYear}`).eventDate;
	const quarter = s.match(/^Q([1-4])$/i);
	if (quarter) {
		const month = (Number(quarter[1]) - 1) * 3 + 1;
		return `${fallbackYear}-${String(month).padStart(2, '0')}`;
	}
	const namedYear = s.match(/^(?:Early|Mid|Late)(?:-|\s+)((?:1[6-9]|20)\d{2})$/i);
	return namedYear?.[1] || null;
}

/**
 * Extract dated bullets under Timeline / Chronology / Milestones / Key dates headings,
 * or from an implicit chronology (dated bullets without a ## Timeline heading, including
 * multi-line follow-up prose attached to `* YYYY: Title`).
 */
export function parseSummaryTimelineItems(summary: string): ParsedSummaryTimelineItem[] {
	const lines = String(summary || '').split(/\n/);
	const items: ParsedSummaryTimelineItem[] = [];
	const spans = findTimelineSectionSpans(lines);
	const effectiveSpans =
		spans.length > 0 ? spans : (() => {
			const implicit = findImplicitChronologySpan(lines);
			return implicit ? [implicit] : [];
		})();

	for (const span of effectiveSpans) {
		const body = lines.slice(span.bodyStart, span.bodyEnd);
		const blocks = splitTimelineBlocks(body);
		for (const block of blocks) {
			const firstLine = block.lines[0]?.trim() || '';
			const bullet = firstLine.match(BULLET_RE);
			if (!bullet) continue;
			const firstBody = bullet[1]!.trim();
			const dated = matchDatedBullet(firstBody);
			const extraProse = block.lines
				.slice(1)
				.map((l) => stripMd(l))
				.filter((l) => Boolean(l) && !/^[-*_]{3,}$/.test(l))
				.join(' ')
				.trim();
			const fullBody = extraProse ? `${firstBody} — ${extraProse}` : firstBody;
			const datedRange = matchSummaryDateRangeBullet(fullBody);
			if (!dated && !datedRange) continue;

			const rawDateLabel = datedRange?.dateLabel || stripMd(dated?.[1] || '');
			const firstTextRaw = datedRange?.text || stripMd(dated?.[2] || '');
			const combinedRaw =
				datedRange ? firstTextRaw
				: extraProse ? `${firstTextRaw} — ${extraProse}`
				: firstTextRaw;
			const firstText = sanitizeMilestoneClaim(firstTextRaw, 400);
			const combinedText = sanitizeMilestoneClaim(combinedRaw, 2000);
			if (!combinedText || isJunkMilestoneClaim(combinedText)) continue;
			if (isFutureTimelineDateLabel(rawDateLabel)) continue;
			const { eventDate, endDate } = parseTimelineDateLabel(rawDateLabel);
			items.push({
				eventDate,
				endDate,
				title: titleFromBody(firstText || combinedText),
				summary: combinedText.slice(0, 2000),
				rawDateLabel,
			});
		}
	}

	return items;
}

function guessAngle(text: string): TimelineAngle {
	const t = text.toLowerCase();
	if (/\b(vietnam|war|military|troops|defense|dod)\b/.test(t)) return 'defense_dod';
	if (/\b(medicare|medicaid|health|hospital)\b/.test(t)) return 'civilian_health';
	if (/\b(irs|tax|bankrupt|license|deport|indict|prison|giuliani|police)\b/.test(t)) return 'corporate';
	if (/\b(civil rights|voting|fair housing|senate|president|congress|policy|act of)\b/.test(t)) return 'policy';
	if (/\b(club|limelight|tunnel|palladium|hacienda|factory|records|techno|dj)\b/.test(t)) return 'corporate';
	return 'general';
}

function listRelatedHistoricEventIds(profileId: string): string[] {
	const db = getProfilesDb();
	const profile = getProfile(profileId);
	if (!profile) return [];

	const ids = new Set<string>();
	const linked = profile.metadata?.linkedEvents;
	if (Array.isArray(linked)) {
		for (const slug of linked) {
			const p = getProfile(String(slug || '').trim());
			if (p?.profileType === 'historic_event') ids.add(p.id);
		}
	}

	const rows = db
		.prepare(
			`SELECT CASE WHEN pl.from_profile_id = ? THEN pl.to_profile_id ELSE pl.from_profile_id END AS peer_id
       FROM profile_links pl
       WHERE (pl.from_profile_id = ? OR pl.to_profile_id = ?)
         AND pl.relation_type IN (
           'participated_in','affiliated_with','part_of_subject','mentioned_in','business_tie','temporal_overlap'
         )`,
		)
		.all(profileId, profileId, profileId) as Array<{ peer_id?: string }>;

	for (const row of rows) {
		const peer = getProfile(String(row.peer_id || ''));
		if (peer?.profileType === 'historic_event') ids.add(peer.id);
	}

	ids.delete(profileId);
	return [...ids];
}

function ownDedupeKey(profileId: string, eventDate: string | null, title: string): string {
	const hint = `${eventDate || 'nodate'}|${title}`;
	return sha256Key([profileId, OWN_SOURCE, eventDate || 'nodate', hint]);
}

function removeStaleOwnEntries(profileId: string, keepDedupeKeys: Set<string>): number {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT id, dedupe_key FROM timeline_entries
       WHERE profile_id = ? AND source_corpus = ?`,
		)
		.all(profileId, OWN_SOURCE) as Array<{ id?: string; dedupe_key?: string }>;
	let removed = 0;
	for (const row of rows) {
		const key = String(row.dedupe_key || '');
		if (keepDedupeKeys.has(key)) continue;
		db.prepare(`DELETE FROM timeline_entries WHERE id = ?`).run(String(row.id));
		removed += 1;
	}
	return removed;
}

function removeStaleMirrors(relatedProfileId: string, sourceProfileId: string, keepHints: Set<string>): number {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT id, metadata_json FROM timeline_entries
       WHERE profile_id = ? AND source_corpus = ?`,
		)
		.all(relatedProfileId, MIRROR_SOURCE) as Array<{ id?: string; metadata_json?: string }>;
	let removed = 0;
	for (const row of rows) {
		let meta: Record<string, unknown> = {};
		try {
			meta = JSON.parse(String(row.metadata_json || '{}')) as Record<string, unknown>;
		} catch {
			meta = {};
		}
		if (String(meta.sourceProfileId || '') !== sourceProfileId) continue;
		const hint = String(meta.dedupeHint || '');
		if (keepHints.has(hint)) continue;
		db.prepare(`DELETE FROM timeline_entries WHERE id = ?`).run(String(row.id));
		removed += 1;
	}
	return removed;
}

/**
 * Parse ## Timeline (etc.) dated bullets from a profile summary and upsert
 * matching timeline_entries. Optionally mirror onto linked historic_event cards.
 */
export function syncSummaryTimelineToEntries(
	profileId: string,
	options: {
		summary?: string | null;
		mirrorToRelated?: boolean;
		angle?: TimelineAngle;
	} = {},
): SyncSummaryTimelineResult {
	const profile = getProfile(profileId);
	if (!profile) {
		return { parsed: 0, upsertedOwn: 0, removedOwn: 0, mirroredRelated: 0, relatedProfileIds: [] };
	}

	const summary = options.summary != null ? String(options.summary) : profile.summary || '';
	const items = parseSummaryTimelineItems(summary);
	const keepDedupeKeys = new Set<string>();

	for (const item of items) {
		const dedupeHint = `${item.eventDate || 'nodate'}|${item.title}`;
		upsertTimelineEntry({
			profileId: profile.id,
			eventDate: item.eventDate,
			endDate: item.endDate,
			title: item.title,
			summary: item.summary,
			angle: options.angle || guessAngle(item.summary),
			entryKind: 'observation',
			sourceCorpus: OWN_SOURCE,
			dedupeHint,
			confidence: 0.95,
			metadata: {
				fromSummaryTimeline: true,
				rawDateLabel: item.rawDateLabel,
			},
		});
		keepDedupeKeys.add(ownDedupeKey(profile.id, item.eventDate, item.title));
	}

	const removedOwn = removeStaleOwnEntries(profile.id, keepDedupeKeys);

	let mirroredRelated = 0;
	const relatedProfileIds =
		options.mirrorToRelated === false || profile.profileType === 'historic_event' ?
			[]
		:	listRelatedHistoricEventIds(profile.id);

	for (const relatedId of relatedProfileIds) {
		const keepHints = new Set<string>();
		for (const item of items) {
			const dedupeHint = `${profile.id}|${item.eventDate || 'nodate'}|${item.title}`;
			keepHints.add(dedupeHint);
			upsertTimelineEntry({
				profileId: relatedId,
				eventDate: item.eventDate,
				endDate: item.endDate,
				title: `${profile.name}: ${item.title}`.slice(0, 400),
				summary: item.summary,
				angle: options.angle || guessAngle(item.summary),
				entryKind: 'observation',
				sourceCorpus: MIRROR_SOURCE,
				dedupeHint,
				confidence: 0.85,
				metadata: {
					fromSummaryTimeline: true,
					sourceProfileId: profile.id,
					sourceProfileSlug: profile.slug,
					dedupeHint,
					rawDateLabel: item.rawDateLabel,
				},
			});
			mirroredRelated += 1;
		}
		removeStaleMirrors(relatedId, profile.id, keepHints);
	}

	return {
		parsed: items.length,
		upsertedOwn: items.length,
		removedOwn,
		mirroredRelated,
		relatedProfileIds,
	};
}

/** Sort key for newest-first: YYYYMMDD-ish number; undated → -1 (sinks last). */
export function timelineDateSortKey(
	eventDate: string | null,
	_endDate: string | null,
	rawDateLabel?: string,
): number {
	const label = String(rawDateLabel || '').trim();
	// Open “–present” uses the start year so recent dated events stay above long-running roles
	// (matches Overview SummaryTimelineRail / summaryYearSortKey).
	if (/\bpresent\b/i.test(label)) {
		const startOnly = label.replace(/\s*[–—-]\s*present\b/i, '').trim();
		if (startOnly && startOnly !== label) {
			const parsed = parseTimelineDateLabel(startOnly);
			return timelineDateSortKey(parsed.eventDate, parsed.endDate, startOnly);
		}
		return 9999_12_31;
	}
	// Prefer start (eventDate) so decade/range bullets interleave by when they began.
	const prefer = eventDate;
	if (!prefer) return -1;
	const parts = prefer.split('-').map((p) => Number(p));
	const y = parts[0] || 0;
	const m = parts[1] || 0;
	const d = parts[2] || 0;
	if (!y) return -1;
	return y * 10_000 + (m || 0) * 100 + (d || 0);
}

const TIMELINE_HEADING_TITLE_RE = /timeline|chronolog|milestones?|key dates|history/i;

type TimelineSectionSpan = {
	headingLineIndex: number;
	/** Inclusive start of body (line after heading). */
	bodyStart: number;
	/** Exclusive end of body (next heading or EOF). */
	bodyEnd: number;
};

function findTimelineSectionSpans(lines: string[]): TimelineSectionSpan[] {
	const spans: TimelineSectionSpan[] = [];
	let current: TimelineSectionSpan | null = null;

	for (let i = 0; i < lines.length; i++) {
		const heading = lines[i]!.trim().match(HEADING_RE);
		if (heading) {
			if (current) {
				current.bodyEnd = i;
				spans.push(current);
				current = null;
			}
			const title = stripMd(heading[1] || '');
			if (TIMELINE_HEADING_TITLE_RE.test(title)) {
				current = { headingLineIndex: i, bodyStart: i + 1, bodyEnd: lines.length };
			}
		}
	}
	if (current) spans.push(current);
	return spans;
}

export type ReorderSummaryTimelineResult = {
	summary: string;
	changed: boolean;
	method: 'deterministic' | 'ollama' | 'none';
	datedCount: number;
	alreadySorted: boolean;
	error?: string;
};

type TimelineBlock = {
	lines: string[];
	sortKey: number;
	dated: boolean;
	origIndex: number;
};

function isDatedBulletContent(content: string): {
	dated: boolean;
	sortKey: number;
	rawDateLabel: string;
} {
	const ranged = matchSummaryDateRangeBullet(content);
	const dated = matchDatedBullet(content);
	if (!dated && !ranged) return { dated: false, sortKey: -1, rawDateLabel: '' };
	const rawDateLabel = ranged?.dateLabel || stripMd(dated?.[1] || '');
	const { eventDate, endDate } = parseTimelineDateLabel(rawDateLabel);
	return {
		dated: true,
		sortKey: timelineDateSortKey(eventDate, endDate, rawDateLabel),
		rawDateLabel,
	};
}

/**
 * Split a section body into chronology blocks: each dated/undated bullet plus the
 * following prose until the next bullet or heading. Preserves `* YYYY: title` +
 * paragraph layouts used outside a formal ## Timeline heading.
 */
function splitTimelineBlocks(body: string[]): TimelineBlock[] {
	const blocks: TimelineBlock[] = [];
	let i = 0;
	while (i < body.length) {
		const trimmed = body[i]!.trim();
		if (!BULLET_RE.test(trimmed)) {
			i += 1;
			continue;
		}
		const start = i;
		i += 1;
		while (i < body.length) {
			const t = body[i]!.trim();
			if (BULLET_RE.test(t) || HEADING_RE.test(t)) break;
			i += 1;
		}
		const blockLines = body.slice(start, i);
		const content = blockLines[0]!.trim().match(BULLET_RE)![1]!.trim();
		const parsed = isDatedBulletContent(content);
		blocks.push({
			lines: blockLines,
			sortKey: parsed.sortKey,
			dated: parsed.dated,
			origIndex: start,
		});
	}
	return blocks;
}

function findImplicitChronologySpan(lines: string[]): TimelineSectionSpan | null {
	const bulletIndexes: number[] = [];
	let dated = 0;
	for (let i = 0; i < lines.length; i++) {
		const trimmed = lines[i]!.trim();
		const m = trimmed.match(BULLET_RE);
		if (!m) continue;
		bulletIndexes.push(i);
		if (isDatedBulletContent(m[1]!.trim()).dated) dated += 1;
	}
	if (bulletIndexes.length < 2 || dated < 2) return null;
	// Require a chronology-like doc: most bullets carry parseable dates.
	if (dated / bulletIndexes.length < 0.6) return null;
	const first = bulletIndexes[0]!;
	const last = bulletIndexes[bulletIndexes.length - 1]!;
	// Include prose after the last bullet until EOF / next heading.
	let bodyEnd = lines.length;
	for (let i = last + 1; i < lines.length; i++) {
		if (HEADING_RE.test(lines[i]!.trim())) {
			bodyEnd = i;
			break;
		}
	}
	return { headingLineIndex: -1, bodyStart: first, bodyEnd };
}

/**
 * Deterministically rewrite chronology sections newest-first.
 * Handles ## Timeline headings and implicit `* YYYY: …` chronologies (with
 * following prose kept attached to each dated bullet).
 * Undated bullets stay after dated ones (stable among themselves).
 */
export function reorderSummaryTimelineNewestFirst(summary: string): ReorderSummaryTimelineResult {
	const src = String(summary || '');
	if (!src.trim()) {
		return {
			summary: src,
			changed: false,
			method: 'none',
			datedCount: 0,
			alreadySorted: true,
		};
	}

	const lines = src.split(/\n/);
	let spans = findTimelineSectionSpans(lines);
	if (!spans.length) {
		const implicit = findImplicitChronologySpan(lines);
		if (implicit) spans = [implicit];
	}
	if (!spans.length) {
		return {
			summary: src,
			changed: false,
			method: 'none',
			datedCount: 0,
			alreadySorted: true,
		};
	}

	let totalDated = 0;
	let anyChanged = false;
	const out = [...lines];

	// Process from bottom so index shifts do not invalidate earlier spans.
	for (let si = spans.length - 1; si >= 0; si--) {
		const span = spans[si]!;
		const body = lines.slice(span.bodyStart, span.bodyEnd);
		const blocks = splitTimelineBlocks(body);
		if (blocks.length < 2) continue;

		const datedBlocks = blocks.filter((b) => b.dated);
		if (datedBlocks.length < 2) continue;
		totalDated += datedBlocks.length;

		const firstBullet = blocks[0]!.origIndex;
		const lastBlock = blocks[blocks.length - 1]!;
		const lastBulletEnd = lastBlock.origIndex + lastBlock.lines.length;
		const leading = body.slice(0, firstBullet);
		const trailing = body.slice(lastBulletEnd);

		const sorted = [...blocks].sort((a, b) => {
			if (a.dated !== b.dated) return a.dated ? -1 : 1;
			if (b.sortKey !== a.sortKey) return b.sortKey - a.sortKey;
			return a.origIndex - b.origIndex;
		});

		const sameOrder = sorted.every((b, i) => b.origIndex === blocks[i]!.origIndex);
		if (sameOrder) continue;

		anyChanged = true;
		const rebuilt = [...leading, ...sorted.flatMap((b) => b.lines), ...trailing];
		out.splice(span.bodyStart, span.bodyEnd - span.bodyStart, ...rebuilt);
	}

	const next = out.join('\n');
	const alreadySorted = !anyChanged;
	return {
		summary: next,
		changed: anyChanged,
		method: anyChanged ? 'deterministic' : 'none',
		datedCount: totalDated,
		alreadySorted,
	};
}

/**
 * True when a Timeline section exists but has little/no parseable dated bullets
 * (prose-only or ambiguous date wording) — candidate for Ollama rewrite.
 */
export function timelineNeedsOllamaReorder(summary: string): boolean {
	const src = String(summary || '');
	const lines = src.split(/\n/);
	const spans = findTimelineSectionSpans(lines);
	if (!spans.length) return false;

	for (const span of spans) {
		const body = lines.slice(span.bodyStart, span.bodyEnd);
		let dated = 0;
		let undatedBullets = 0;
		let proseChars = 0;
		let yearMentions = 0;
		for (const rawLine of body) {
			const trimmed = rawLine.trim();
			if (!trimmed) continue;
			const bullet = trimmed.match(BULLET_RE);
			if (bullet) {
				const content = bullet[1]!.trim();
				if (content.match(DATED_BULLET_RE)) dated += 1;
				else {
					undatedBullets += 1;
					if (/\b(?:1[6-9]|20)\d{2}\b/.test(content)) yearMentions += 1;
				}
				continue;
			}
			if (!HEADING_RE.test(trimmed)) {
				proseChars += trimmed.length;
				if (/\b(?:1[6-9]|20)\d{2}\b/.test(trimmed)) yearMentions += 1;
			}
		}
		// Prose-heavy or undated bullets that still mention years → Ollama.
		if (dated < 2 && (proseChars >= 40 || undatedBullets >= 2 || yearMentions >= 2)) {
			return true;
		}
		// Mix: some dated, but also undated year-ish bullets that the deterministic path
		// cannot order — ask Ollama to normalize the whole section.
		if (dated >= 1 && undatedBullets >= 2 && yearMentions >= 2) {
			return true;
		}
	}
	return false;
}

function stripCodeFences(text: string): string {
	let s = String(text || '').trim();
	if (/^```/.test(s)) {
		s = s.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/i, '').trim();
	}
	return s;
}

/**
 * Ask Ollama to rewrite Timeline section(s) as dated bullets, newest date on top.
 * Returns the full summary with only the timeline portion rearranged/normalized.
 */
export async function ollamaReorderTimelineSection(
	summary: string,
	options: { model?: string } = {},
): Promise<ReorderSummaryTimelineResult> {
	const src = String(summary || '');
	if (!src.trim() || !timelineNeedsOllamaReorder(src)) {
		return {
			summary: src,
			changed: false,
			method: 'none',
			datedCount: parseSummaryTimelineItems(src).length,
			alreadySorted: true,
		};
	}

	try {
		const { assistantMessageText, ollamaChat, ollamaTags, PREFERRED_CHAT_MODELS, resolveInstalledModel } =
			await import('@/lib/research/ollama');
		const tags = await ollamaTags();
		const model =
			options.model ||
			resolveInstalledModel(PREFERRED_CHAT_MODELS[0], tags.models) ||
			PREFERRED_CHAT_MODELS.map((p) => resolveInstalledModel(p, tags.models)).find(Boolean) ||
			tags.models[0];
		if (!model) {
			return {
				summary: src,
				changed: false,
				method: 'none',
				datedCount: parseSummaryTimelineItems(src).length,
				alreadySorted: false,
				error: 'No Ollama model available for timeline reorder',
			};
		}

		const { message } = await ollamaChat({
			model,
			numCtx: 8192,
			think: false,
			messages: [
				{
					role: 'system',
					content:
						'You rewrite profile overview markdown. Keep every fact. Output ONLY the full markdown document — no preamble.',
				},
				{
					role: 'user',
					content: `Rewrite the ## Timeline (or Chronology / Milestones / Key dates / History) section of this profile summary so every milestone is a markdown bullet with the date first, newest date on top.

Rules:
- Bullet form: - **DATE** — claim text
- Prefer ISO-ish or year labels already present (YYYY, YYYY-MM-DD, Month YYYY, Late 1980s, 1980s–1990s, etc.)
- Sort newest → oldest. Put undated items last.
- Do not invent events. Do not drop events. Do not rewrite sections outside Timeline.
- Keep the same heading level/title for the timeline section.
- Return the COMPLETE summary markdown (lead + timeline + any other sections).

Summary:
${src.slice(0, 12000)}`,
				},
			],
		});

		const rewritten = stripCodeFences(assistantMessageText(message));
		if (!rewritten || rewritten.length < 40) {
			return {
				summary: src,
				changed: false,
				method: 'none',
				datedCount: parseSummaryTimelineItems(src).length,
				alreadySorted: false,
				error: 'Ollama returned empty timeline rewrite',
			};
		}

		// Prefer deterministic polish on the model output so ordering is guaranteed.
		const polished = reorderSummaryTimelineNewestFirst(rewritten);
		const finalSummary = polished.summary;
		const datedCount = parseSummaryTimelineItems(finalSummary).length;
		const changed = finalSummary.trim() !== src.trim();
		return {
			summary: changed ? finalSummary : src,
			changed,
			method: changed ? 'ollama' : 'none',
			datedCount,
			alreadySorted: !changed,
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			summary: src,
			changed: false,
			method: 'none',
			datedCount: parseSummaryTimelineItems(src).length,
			alreadySorted: false,
			error: message,
		};
	}
}

const INLINE_CLAIM_DATE_RE =
	/(January|February|March|April|May|June|July|August|September|October|November|December|Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+(?:1[6-9]|20)\d{2}/gi;

/**
 * Turn pasted prose chronologies like
 * `March 12, 2026 — Title (details)   August 7, 2024 — …`
 * into a `## Timeline` section with `* DATE: Title` bullets (details as following prose).
 * Skips matches already on dated bullet lines.
 */
export function promoteInlineDatedClaimsToTimeline(summary: string): ReorderSummaryTimelineResult {
	const src = String(summary || '');
	if (!src.trim()) {
		return { summary: src, changed: false, method: 'none', datedCount: 0, alreadySorted: true };
	}

	type Claim = { date: string; title: string; detail: string; start: number; end: number };
	const starts: Array<{ index: number; date: string; bodyStart: number }> = [];
	const starter = new RegExp(
		`(${INLINE_CLAIM_DATE_RE.source})\\s*[—–-]\\s*`,
		'gi',
	);
	let m: RegExpExecArray | null;
	while ((m = starter.exec(src))) {
		const absIndex = m.index;
		const lineStart = src.lastIndexOf('\n', absIndex) + 1;
		const prefix = src.slice(lineStart, absIndex);
		// Already a markdown bullet / numbered chronology line — leave alone.
		if (/^\s*(?:[-*•]|\d+[.)])\s+/.test(prefix) || /\*\*.*[—–:]/.test(prefix)) continue;
		starts.push({
			index: absIndex,
			date: stripMd(m[1] || '').replace(/\s+/g, ' ').trim(),
			bodyStart: absIndex + m[0].length,
		});
	}
	if (starts.length < 2) {
		return { summary: src, changed: false, method: 'none', datedCount: 0, alreadySorted: true };
	}

	const claims: Claim[] = [];
	for (let i = 0; i < starts.length; i++) {
		const cur = starts[i]!;
		const nextStart = i + 1 < starts.length ? starts[i + 1]!.index : src.length;
		let endLimit = nextStart;
		const slice = src.slice(cur.bodyStart, nextStart);
		const stop = slice.search(/\n\s*\n|\n(?=\s*Sources\b|\s*#{1,3}\s+)/i);
		if (stop >= 0) endLimit = cur.bodyStart + stop;
		let body = src.slice(cur.bodyStart, endLimit).trim();
		// Trim trailing separators / whitespace left from the run.
		body = body.replace(/\s+/g, ' ').trim();
		if (!body) continue;
		let title = body;
		let detail = '';
		const paren = body.match(/^(.+?)\s*\((.+)\)\s*$/);
		if (paren && paren[1]!.length >= 8) {
			title = paren[1]!.trim();
			detail = paren[2]!.trim();
		} else {
			title = titleFromBody(body);
			if (title.length < body.length) {
				detail = body.slice(title.length).replace(/^[\s.:—–-]+/, '').trim();
			}
		}
		claims.push({
			date: cur.date,
			title: title.slice(0, 160),
			detail,
			start: cur.index,
			end: endLimit,
		});
	}
	if (claims.length < 2) {
		return { summary: src, changed: false, method: 'none', datedCount: 0, alreadySorted: true };
	}

	// Prefer one contiguous run (≥2 claims with only whitespace between).
	type Run = { claims: Claim[]; start: number; end: number };
	const runs: Run[] = [];
	let run: Claim[] = [claims[0]!];
	for (let i = 1; i < claims.length; i++) {
		const prev = claims[i - 1]!;
		const cur = claims[i]!;
		const gap = src.slice(prev.end, cur.start);
		if (/^[\s]*$/.test(gap)) {
			run.push(cur);
		} else {
			if (run.length >= 2) {
				runs.push({ claims: run, start: run[0]!.start, end: run[run.length - 1]!.end });
			}
			run = [cur];
		}
	}
	if (run.length >= 2) {
		runs.push({ claims: run, start: run[0]!.start, end: run[run.length - 1]!.end });
	}
	if (!runs.length) {
		return { summary: src, changed: false, method: 'none', datedCount: 0, alreadySorted: true };
	}
	runs.sort((a, b) => b.claims.length - a.claims.length || a.start - b.start);
	const best = runs[0]!;

	const bulletLines: string[] = [];
	for (const c of best.claims) {
		if (isFutureTimelineDateLabel(c.date)) continue;
		const claimText = c.detail ? `${c.title} ${c.detail}`.replace(/\s+/g, ' ').trim() : c.title;
		bulletLines.push(`- **${c.date}** — ${claimText}`);
	}
	if (bulletLines.length < 2) {
		return { summary: src, changed: false, method: 'none', datedCount: 0, alreadySorted: true };
	}

	const before = src.slice(0, best.start).replace(/\s+$/, '');
	const after = src.slice(best.end).replace(/^\s+/, '');

	const hasTimelineHeading = /^#{1,3}\s+.*\b(timeline|chronolog|milestones?|key dates)\b/im.test(
		`${before}\n${after}`,
	);

	let next: string;
	if (hasTimelineHeading) {
		// Insert bullets immediately after the first timeline-like heading in `before`, else prepend section.
		const beforeLines = before.split(/\n/);
		let insertAt = -1;
		for (let i = 0; i < beforeLines.length; i++) {
			const h = beforeLines[i]!.trim().match(HEADING_RE);
			if (h && TIMELINE_HEADING_TITLE_RE.test(stripMd(h[1] || ''))) {
				insertAt = i + 1;
				break;
			}
		}
		if (insertAt >= 0) {
			beforeLines.splice(insertAt, 0, '', ...bulletLines, '');
			next = `${beforeLines.join('\n').replace(/\s+$/, '')}${after ? `\n\n${after}` : ''}`.trim() + '\n';
		} else {
			next = `${before}\n\n## Timeline\n\n${bulletLines.join('\n')}${after ? `\n\n${after}` : ''}\n`;
		}
	} else {
		// Place Timeline before Sources / next ## heading / end.
		const afterMatch = after.match(/^(Sources\b.*)$/im);
		const nextHeading = after.match(/^(#{1,3}\s+.+)$/m);
		if (afterMatch && afterMatch.index != null) {
			const head = after.slice(0, afterMatch.index).replace(/\s+$/, '');
			const tail = after.slice(afterMatch.index);
			next =
				`${before}${head ? `\n\n${head}` : ''}\n\n## Timeline\n\n${bulletLines.join('\n')}\n\n${tail}`.trim() +
				'\n';
		} else if (nextHeading && nextHeading.index === 0) {
			next = `${before}\n\n## Timeline\n\n${bulletLines.join('\n')}\n\n${after}`.trim() + '\n';
		} else if (nextHeading && nextHeading.index != null) {
			const head = after.slice(0, nextHeading.index).replace(/\s+$/, '');
			const tail = after.slice(nextHeading.index);
			next =
				`${before}${head ? `\n\n${head}` : ''}\n\n## Timeline\n\n${bulletLines.join('\n')}\n\n${tail}`.trim() +
				'\n';
		} else {
			next = `${before}\n\n## Timeline\n\n${bulletLines.join('\n')}${after ? `\n\n${after}` : ''}\n`;
		}
	}

	if (next === src) {
		return { summary: src, changed: false, method: 'none', datedCount: best.claims.length, alreadySorted: true };
	}
	return {
		summary: next,
		changed: true,
		method: 'deterministic',
		datedCount: best.claims.length,
		alreadySorted: false,
	};
}

/**
 * True when a Timeline / Chronology section looks like a paste that still needs
 * rewriting into `- **DATE** — text` bullets (e.g. `* 2025-10-06: Title` plus a
 * following `**2025-10-06:** prose` line).
 */
export function timelineNeedsPasteNormalize(summary: string): boolean {
	const lines = String(summary || '').split(/\n/);
	let spans = findTimelineSectionSpans(lines);
	if (!spans.length) {
		const implicit = findImplicitChronologySpan(lines);
		if (implicit) spans = [implicit];
	}
	if (!spans.length) return false;

	for (const span of spans) {
		const heading =
			span.headingLineIndex >= 0 ? lines[span.headingLineIndex]!.trim() : '';
		if (heading && /^#\s+/.test(heading) && !/^##\s+/.test(heading)) {
			// `# Foo Timeline` instead of `## Timeline`
			return true;
		}
		const body = lines.slice(span.bodyStart, span.bodyEnd);
		for (let i = 0; i < body.length; i++) {
			const trimmed = body[i]!.trim();
			const bullet = trimmed.match(BULLET_RE);
			if (!bullet) continue;
			const content = bullet[1]!.trim();
			const canonical = /^\*\*[^*]+\*\*\s*[—–]\s*\S/.test(content);
			const looseDated = /^(?:\*\*)?(?:(?:1[6-9]|20)\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))/i.test(
				content,
			);
			if (looseDated && !canonical) return true;
			// Title bullet + bold date prose follow-up (FIN2 paste shape).
			for (let j = i + 1; j < body.length; j++) {
				const follow = body[j]!.trim();
				if (!follow) continue;
				if (BULLET_RE.test(follow) || HEADING_RE.test(follow) || /^[-*_]{3,}$/.test(follow)) break;
				if (/^\*\*[^*]{2,40}\*\*\s*[:—–]/.test(follow)) return true;
				break;
			}
		}
	}
	return false;
}

/** Flexible date label (no markdown wrappers) at the start of a pasted chronology line. */
const PASTE_DATE_LABEL_SRC =
	'(' +
	'(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?' +
	'\\s+\\d{1,2},?\\s+(?:1[6-9]|20)\\d{2}' +
	'|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?' +
	'\\s+(?:1[6-9]|20)\\d{2}' +
	'|(?:Spring|Summer|Fall|Autumn|Winter)\\s+(?:1[6-9]|20)\\d{2}' +
	'|(?:1[6-9]|20)\\d{2}-\\d{2}-\\d{2}' +
	'|(?:1[6-9]|20)\\d{2}-\\d{2}(?:-\\d{2})?\\s*[–—-]\\s*(?:(?:1[6-9]|20)\\d{2}-\\d{2}(?:-\\d{2})?|present|Present)' +
	'|(?:1[6-9]|20)\\d{2}\\s*[–—-]\\s*(?:(?:1[6-9]|20)\\d{2}|present|Present)' +
	'|(?:1[6-9]|20)\\d{2}-\\d{2}' +
	'|(?:(?:Late|Early|Mid)(?:-|\\s+))?(?:1[6-9]|20)\\d{2}s?' +
	'|(?:1[6-9]|20)\\d{2}' +
	')';

function extractExplicitDayLabels(text: string): string[] {
	const out: string[] = [];
	const iso = /\b((?:1[6-9]|20)\d{2})-(\d{2})-(\d{2})\b/g;
	for (const m of String(text || '').matchAll(iso)) {
		out.push(`${m[1]}-${m[2]}-${m[3]}`);
	}
	const named =
		/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),?\s+((?:1[6-9]|20)\d{2})\b/gi;
	for (const m of String(text || '').matchAll(named)) {
		const mm = MONTH_INDEX[m[1]!.toLowerCase().replace(/\.$/, '')];
		if (!mm) continue;
		out.push(`${m[3]}-${mm}-${String(Number(m[2])).padStart(2, '0')}`);
	}
	return out;
}

function preferConcreteDateLabel(dateLabel: string, prose: string): string {
	const label = stripMd(dateLabel).replace(/\s+/g, ' ').trim();
	const days = extractExplicitDayLabels(prose);
	if (!days.length) return label;
	// Month/year ranges without a day — promote a day mentioned in the prose.
	if (
		/^\d{4}-\d{2}(?:\s*[–—-]\s*\d{4}-\d{2})?$/.test(label) ||
		/^\d{4}\s*[–—-]\s*\d{4}$/.test(label)
	) {
		const { eventDate, endDate } = parseTimelineDateLabel(label);
		if (!eventDate) return days[days.length - 1]!;
		const start = eventDate.slice(0, 7);
		const end = (endDate || eventDate).slice(0, 7);
		const inRange = days.filter((d) => d.slice(0, 7) >= start && d.slice(0, 7) <= end);
		if (inRange.length) return inRange[inRange.length - 1]!;
		return days[days.length - 1]!;
	}
	if (/^\d{4}-\d{2}$/.test(label)) {
		const hit = days.find((d) => d.startsWith(`${label}-`));
		if (hit) return hit;
	}
	return label;
}

function stripLeadingDatePrefix(text: string): string {
	return String(text || '')
		// Colon / em/en dash only — never ASCII `-` (that eats the hyphen in YYYY-MM-DD).
		.replace(new RegExp(`^${PASTE_DATE_LABEL_SRC}\\s*[:—–]\\s*`, 'i'), '')
		.replace(/^\d{4}-\d{2}-\d{2}\s*&\s*\d{4}-\d{2}-\d{2}\s*[:—–]?\s*/i, '')
		.replace(/\s+/g, ' ')
		.trim();
}

type PastedMilestone = { dateLabel: string; text: string; sortKey: number };

function parsePastedTimelineMilestone(blockLines: string[]): PastedMilestone[] {
	const first = blockLines[0]?.trim() || '';
	const bullet = first.match(BULLET_RE);
	if (!bullet) return [];
	const content = bullet[1]!.trim();

	let dateLabel = '';
	let titleOrText = '';
	let ampersandDates: string[] | null = null;

	const already = matchDatedBullet(content);
	if (already) {
		dateLabel = stripMd(already[1] || '');
		titleOrText = stripMd(already[2] || '');
	} else {
		const amp = content.match(
			/^((?:1[6-9]|20)\d{2}-\d{2}-\d{2})\s*&\s*((?:1[6-9]|20)\d{2}-\d{2}-\d{2})\s*[:—–-]?\s*(.*)$/i,
		);
		if (amp) {
			ampersandDates = [amp[1]!, amp[2]!];
			dateLabel = amp[1]!;
			titleOrText = stripMd(amp[3] || '');
		} else {
			const loose = content.match(
				new RegExp(`^${PASTE_DATE_LABEL_SRC}\\s*[:—–-]\\s*(.+)$`, 'i'),
			);
			if (!loose) return [];
			dateLabel = stripMd(loose[1] || '');
			titleOrText = stripMd(loose[2] || '');
		}
	}
	if (!dateLabel) return [];

	const followParts: string[] = [];
	for (let i = 1; i < blockLines.length; i++) {
		const raw = blockLines[i]!.trim();
		if (!raw || /^[-*_]{3,}$/.test(raw)) continue;
		// Common paste: **2024-06-28 & 2025-06-27:** prose  (colon inside bold markers)
		const boldAmp = raw.match(
			/^\*\*((?:1[6-9]|20)\d{2}-\d{2}-\d{2})\s*&\s*((?:1[6-9]|20)\d{2}-\d{2}-\d{2}):?\*\*\s*[:—–]?\s*(.+)$/i,
		);
		if (boldAmp) {
			ampersandDates = [boldAmp[1]!, boldAmp[2]!];
			followParts.push(stripMd(boldAmp[3] || ''));
			continue;
		}
		// Common paste: **2025-10-06:** prose  OR  **2025-10-06** — prose
		const boldDate = raw.match(
			new RegExp(`^\\*\\*${PASTE_DATE_LABEL_SRC}:?\\*\\*\\s*[:—–]?\\s*(.+)$`, 'i'),
		);
		if (boldDate) {
			followParts.push(stripMd(boldDate[2] || ''));
			continue;
		}
		followParts.push(stripLeadingDatePrefix(stripMd(raw)));
	}

	const followText = stripLeadingDatePrefix(followParts.join(' '));
	titleOrText = stripLeadingDatePrefix(titleOrText);
	// Prefer the longer prose body when the bullet was only a short title line.
	let text = titleOrText;
	if (followText) {
		const followIsProseBody =
			!text ||
			followText.length >= text.length + 8 ||
			/\*\*\d{4}/.test(blockLines[1] || '') ||
			/^\*\*/.test((blockLines[1] || '').trim());
		if (followIsProseBody) {
			text = followText;
		} else if (!followText.toLowerCase().startsWith(text.toLowerCase().slice(0, 24))) {
			text = `${text.replace(/[.]+$/, '')}. ${followText}`.replace(/\s+/g, ' ').trim();
		}
	}
	text = text.replace(/\s+/g, ' ').trim();
	if (!text) return [];

	if (ampersandDates && ampersandDates.length === 2) {
		const shared = text;
		return ampersandDates
			.slice()
			.sort((a, b) => b.localeCompare(a))
			.map((d) => {
				const { eventDate, endDate } = parseTimelineDateLabel(d);
				return {
					dateLabel: d,
					text: shared,
					sortKey: timelineDateSortKey(eventDate, endDate, d),
				};
			});
	}

	dateLabel = preferConcreteDateLabel(dateLabel, `${titleOrText} ${followText}`);
	const { eventDate, endDate } = parseTimelineDateLabel(dateLabel);
	return [
		{
			dateLabel,
			text,
			sortKey: timelineDateSortKey(eventDate, endDate, dateLabel),
		},
	];
}

/**
 * Rewrite pasted Timeline / Chronology sections into canonical
 * `- **DATE** — claim` bullets under `## Timeline` (newest first).
 * Handles shapes like:
 *   * 2025-10-06: Short title
 *   **2025-10-06:** Longer prose body…
 */
export function normalizePastedTimelineBullets(summary: string): ReorderSummaryTimelineResult {
	const src = String(summary || '');
	if (!src.trim() || !timelineNeedsPasteNormalize(src)) {
		return {
			summary: src,
			changed: false,
			method: 'none',
			datedCount: parseSummaryTimelineItems(src).length,
			alreadySorted: true,
		};
	}

	const lines = src.split(/\n/);
	let spans = findTimelineSectionSpans(lines);
	if (!spans.length) {
		const implicit = findImplicitChronologySpan(lines);
		if (implicit) spans = [implicit];
	}
	if (!spans.length) {
		return {
			summary: src,
			changed: false,
			method: 'none',
			datedCount: 0,
			alreadySorted: true,
		};
	}

	let anyChanged = false;
	let totalDated = 0;
	const out = [...lines];

	for (let si = spans.length - 1; si >= 0; si--) {
		const span = spans[si]!;
		const body = lines.slice(span.bodyStart, span.bodyEnd);
		const blocks = splitTimelineBlocks(body);
		const milestones: PastedMilestone[] = [];
		for (const block of blocks) {
			milestones.push(...parsePastedTimelineMilestone(block.lines));
		}
		if (milestones.length < 1) continue;
		totalDated += milestones.length;

		milestones.sort((a, b) => {
			if (b.sortKey !== a.sortKey) return b.sortKey - a.sortKey;
			return a.dateLabel.localeCompare(b.dateLabel);
		});

		const bulletLines = milestones.map((m) => `- **${m.dateLabel}** — ${m.text}`);
		const replacement: string[] = [];
		if (span.headingLineIndex >= 0) {
			replacement.push('## Timeline', '', ...bulletLines, '');
			out.splice(
				span.headingLineIndex,
				span.bodyEnd - span.headingLineIndex,
				...replacement,
			);
		} else {
			replacement.push(...bulletLines, '');
			out.splice(span.bodyStart, span.bodyEnd - span.bodyStart, ...replacement);
		}
		anyChanged = true;
	}

	if (!anyChanged) {
		return {
			summary: src,
			changed: false,
			method: 'none',
			datedCount: totalDated,
			alreadySorted: true,
		};
	}

	const next = `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
	return {
		summary: next,
		changed: next.trim() !== src.trim(),
		method: 'deterministic',
		datedCount: totalDated,
		alreadySorted: true,
	};
}

/**
 * Ensure Overview Timeline content is newest-first:
 * 0) Normalize pasted `* DATE: title` + bold-date prose into `- **DATE** — text`.
 * 1) Promote pasted “Month Day, Year — claim” prose runs into ## Timeline bullets.
 * 2) Deterministic bullet sort when ≥2 dated bullets parse.
 * 3) Ollama rewrite when the section is prose-only / ambiguous (optional).
 */
export async function ensureSummaryTimelineNewestFirst(
	summary: string,
	options: {
		useOllama?: boolean;
		model?: string;
		personName?: string | null;
		/** Generating historic-event / article date — remount future stamps onto this. */
		eventDateLabel?: string | null;
	} = {},
): Promise<ReorderSummaryTimelineResult> {
	const normalized = normalizePastedTimelineBullets(summary);
	const strippedFuture = remountFutureDatedTimelineBulletsInSummary(
		normalized.summary,
		options.eventDateLabel,
	);
	const expanded = expandCompoundReelectionBulletsInSummary(
		strippedFuture.summary,
		options.personName,
	);
	const promoted = promoteInlineDatedClaimsToTimeline(expanded.summary);
	const deterministic = reorderSummaryTimelineNewestFirst(promoted.summary);
	if (
		normalized.changed ||
		strippedFuture.changed ||
		expanded.changed ||
		promoted.changed ||
		deterministic.changed
	) {
		return {
			summary: deterministic.summary,
			changed: true,
			method: 'deterministic',
			datedCount: Math.max(
				deterministic.datedCount,
				promoted.datedCount,
				normalized.datedCount,
			),
			alreadySorted:
				deterministic.alreadySorted &&
				!promoted.changed &&
				!normalized.changed &&
				!expanded.changed &&
				!strippedFuture.changed,
		};
	}

	const useOllama = options.useOllama !== false;
	if (useOllama && timelineNeedsOllamaReorder(deterministic.summary)) {
		return ollamaReorderTimelineSection(deterministic.summary, { model: options.model });
	}

	return {
		...deterministic,
		method: 'none',
	};
}

export type AppendOverviewTimelineBulletResult = {
	summary: string;
	changed: boolean;
	reason?: 'duplicate' | 'empty' | 'inserted' | 'created_section' | 'future_date';
};

/**
 * Append-only insert of one dated Overview ## Timeline bullet.
 * Inserts at body start then reorders newest-first so older peer/event
 * milestones land in chronological sequence (not always as the newest item).
 * Does not rewrite the lead or non-timeline sections. Skips duplicates by
 * normalized date label + claim text.
 */
export function appendOverviewTimelineBullet(
	summary: string,
	input: { dateLabel: string; claim: string; personName?: string | null },
): AppendOverviewTimelineBulletResult {
	const dateLabel = stripMd(String(input.dateLabel || '')).replace(/\s+/g, ' ').trim();
	const claim = sanitizeMilestoneClaim(
		stripMd(String(input.claim || ''))
			.replace(/\s+/g, ' ')
			.trim(),
		700,
	);
	if (!dateLabel || !claim || isJunkMilestoneClaim(claim)) {
		return { summary: String(summary || ''), changed: false, reason: 'empty' };
	}
	// Future deadlines / effective dates are regular prose, not Timeline milestones.
	if (isFutureTimelineDateLabel(dateLabel)) {
		return { summary: String(summary || ''), changed: false, reason: 'future_date' };
	}

	const compound = expandCompoundReelectionMilestone({
		dateLabel,
		claim,
		personName: input.personName,
	});
	if (compound) {
		const first = appendOverviewTimelineBullet(summary, {
			dateLabel: compound.primary.dateLabel,
			claim: compound.primary.claim,
		});
		const second = appendOverviewTimelineBullet(first.summary, {
			dateLabel: compound.reelect.dateLabel,
			claim: compound.reelect.claim,
		});
		return {
			summary: second.summary,
			changed: first.changed || second.changed,
			reason: first.changed || second.changed ? 'inserted' : second.reason || first.reason,
		};
	}

	const bullet = `- **${dateLabel}** — ${claim}`;
	const src = String(summary || '');
	const normKey = `${dateLabel.toLowerCase()}|${normalizeClaimForMatch(claim)}`;

	const lines = src.split(/\n/);
	const spans = findTimelineSectionSpans(lines);
	if (spans.length) {
		const span = spans[0]!;
		const body = lines.slice(span.bodyStart, span.bodyEnd);
		for (const line of body) {
			const m = line.trim().match(BULLET_RE);
			if (!m) continue;
			const dated = matchDatedBullet(m[1]!.trim());
			if (!dated) continue;
			const existingDate = stripMd(dated[1] || '').replace(/\s+/g, ' ').trim().toLowerCase();
			const existingClaim = stripMd(dated[2] || '').replace(/\s+/g, ' ').trim();
			const existingNorm = normalizeClaimForMatch(existingClaim);
			if (`${existingDate}|${existingNorm}` === normKey) {
				return { summary: src, changed: false, reason: 'duplicate' };
			}
			// Same calendar window (e.g. December 10, 2026 ↔ 2026-12-10) + claim overlap → duplicate.
			if (timelineDatesCompatible(existingDate, dateLabel) && claimsOverlap(existingClaim, claim)) {
				return { summary: src, changed: false, reason: 'duplicate' };
			}
		}
		const insertAt = span.bodyStart;
		const next = [...lines];
		// Keep a blank line after the heading when inserting at body start.
		if (insertAt > 0 && String(next[insertAt - 1] || '').trim() !== '') {
			next.splice(insertAt, 0, '', bullet);
		} else {
			next.splice(insertAt, 0, bullet);
		}
		// Ensure a blank line after the new bullet when the next line is non-empty prose/bullet.
		const afterIdx = next.indexOf(bullet) + 1;
		if (afterIdx < next.length && String(next[afterIdx] || '').trim() !== '') {
			next.splice(afterIdx, 0, '');
		}
		const joined = next.join('\n');
		const ordered = reorderSummaryTimelineNewestFirst(joined);
		return { summary: ordered.summary, changed: true, reason: 'inserted' };
	}

	const lead = src.trim();
	const next = lead
		? `${lead}\n\n## Timeline\n\n${bullet}\n`
		: `## Timeline\n\n${bullet}\n`;
	const ordered = reorderSummaryTimelineNewestFirst(next);
	return { summary: ordered.summary, changed: true, reason: 'created_section' };
}

export type MergeOverviewTimelineMilestone = {
	dateLabel: string;
	claim: string;
};

export type MergeOverviewTimelineResult = {
	summary: string;
	changed: boolean;
	appended: number;
	upgraded: number;
	skipped: number;
};

function normalizeClaimForMatch(s: string): string {
	return stripMd(String(s || ''))
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.replace(/[.\u2026]+$/g, '')
		.trim();
}

function claimsOverlap(a: string, b: string): boolean {
	const left = normalizeClaimForMatch(a);
	const right = normalizeClaimForMatch(b);
	if (!left || !right) return false;
	if (left === right) return true;
	const aHead = left.slice(0, Math.min(48, left.length));
	const bHead = right.slice(0, Math.min(48, right.length));
	if (aHead && bHead && (left.includes(bHead) || right.includes(aHead))) return true;
	// Same-event paraphrase guard: shared distinctive tokens (Administrador, peptides, BORME…).
	const stop = new Set([
		'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'was', 'were', 'are', 'is',
		'of', 'in', 'on', 'to', 'a', 'an', 'as', 'by', 'or', 'at', 'after', 'before', 'between',
		'following', 'including', 'stated', 'record', 'date', 'start',
	]);
	const tokens = (s: string) =>
		new Set(
			s
				.split(/[^a-z0-9áéíóúñü]+/i)
				.map((w) => w.toLowerCase())
				.filter((w) => w.length >= 5 && !stop.has(w)),
		);
	const ta = tokens(left);
	const tb = tokens(right);
	if (!ta.size || !tb.size) return false;
	let shared = 0;
	for (const w of ta) if (tb.has(w)) shared += 1;
	const minSize = Math.min(ta.size, tb.size);
	return shared >= 2 && shared / minSize >= 0.34;
}

function claimIsRicher(incoming: string, existing: string): boolean {
	const next = stripMd(String(incoming || '')).replace(/\s+/g, ' ').trim();
	const prior = stripMd(String(existing || '')).replace(/\s+/g, ' ').trim();
	const nextL = normalizeClaimForMatch(next);
	const priorL = normalizeClaimForMatch(prior);
	if (!nextL || nextL === priorL) return false;
	if (next.length >= prior.length + 24) return true;
	if (nextL.includes(priorL) && next.length > prior.length + 8) return true;
	return false;
}

/** True when date labels refer to the same event window (exact, shared year, or one range contains the other). */
function timelineDatesCompatible(a: string, b: string): boolean {
	const left = stripMd(String(a || '')).replace(/\s+/g, ' ').trim().toLowerCase();
	const right = stripMd(String(b || '')).replace(/\s+/g, ' ').trim().toLowerCase();
	if (!left || !right) return false;
	if (left === right) return true;
	const yearsA = left.match(/\b(?:1[6-9]|20)\d{2}\b/g) || [];
	const yearsB = right.match(/\b(?:1[6-9]|20)\d{2}\b/g) || [];
	if (!yearsA.length || !yearsB.length) return false;
	// Exact ISO day match already handled by equality; allow year-only vs full date / range.
	if (yearsA.length === 1 && yearsB.length === 1 && yearsA[0] === yearsB[0]) {
		const dayA = /^\d{4}-\d{2}-\d{2}$/.test(left);
		const dayB = /^\d{4}-\d{2}-\d{2}$/.test(right);
		// Two different full days in the same year are distinct events.
		if (dayA && dayB && left !== right) return false;
		return true;
	}
	// Ranges like 2012–2013 vs 2013
	const setA = new Set(yearsA);
	const setB = new Set(yearsB);
	for (const y of setA) {
		if (setB.has(y)) return true;
	}
	return false;
}

/**
 * Merge dated milestones into Overview ## Timeline without rewriting unrelated
 * bullets: append net-new events, upgrade same-date overlapping bullets when the
 * incoming claim is clearly richer, then sort newest-first (deterministic only).
 */
export function mergeOverviewTimelineMilestones(
	summary: string,
	milestones: MergeOverviewTimelineMilestone[],
	options: { personName?: string | null; eventDateLabel?: string | null } = {},
): MergeOverviewTimelineResult {
	let nextSum = stripThinStubPlaceholderFromSummary(String(summary || ''));
	const strippedFuture = remountFutureDatedTimelineBulletsInSummary(
		nextSum,
		options.eventDateLabel,
	);
	nextSum = strippedFuture.summary;
	const preExpanded = expandCompoundReelectionBulletsInSummary(nextSum, options.personName);
	nextSum = preExpanded.summary;
	let appended = preExpanded.expanded;
	let upgraded = 0;
	let skipped = strippedFuture.removed;

	const expandedIncoming: MergeOverviewTimelineMilestone[] = [];
	for (const raw of milestones) {
		const dateLabel = stripMd(String(raw.dateLabel || '')).replace(/\s+/g, ' ').trim();
		const claim = sanitizeMilestoneClaim(
			stripMd(String(raw.claim || ''))
				.replace(/\s+/g, ' ')
				.trim(),
			400,
		);
		if (!dateLabel || !claim || isJunkMilestoneClaim(claim)) {
			skipped += 1;
			continue;
		}
		if (isFutureTimelineDateLabel(dateLabel)) {
			skipped += 1;
			continue;
		}
		const compound = expandCompoundReelectionMilestone({
			dateLabel,
			claim,
			personName: options.personName,
		});
		if (compound) {
			if (!isFutureTimelineDateLabel(compound.reelect.dateLabel)) {
				expandedIncoming.push(compound.primary, compound.reelect);
			} else {
				expandedIncoming.push(compound.primary);
			}
		} else {
			expandedIncoming.push({ dateLabel, claim });
		}
	}

	for (const raw of expandedIncoming) {
		const dateLabel = raw.dateLabel;
		const claim = raw.claim;

		const lines = nextSum.split(/\n/);
		const spans = findTimelineSectionSpans(lines);
		if (!spans.length) {
			const created = appendOverviewTimelineBullet(nextSum, {
				dateLabel,
				claim,
				personName: options.personName,
			});
			if (created.changed) {
				nextSum = created.summary;
				appended += 1;
			} else {
				skipped += 1;
			}
			continue;
		}

		const span = spans[0]!;
		const dateKey = dateLabel.toLowerCase();
		let matchLine = -1;
		let matchClaim = '';
		let exactDup = false;

		for (let i = span.bodyStart; i < span.bodyEnd; i++) {
			const m = String(lines[i] || '')
				.trim()
				.match(BULLET_RE);
			if (!m) continue;
			const dated = matchDatedBullet(m[1]!.trim());
			if (!dated) continue;
			const existingDate = stripMd(dated[1] || '').replace(/\s+/g, ' ').trim().toLowerCase();
			const existingClaim = stripMd(dated[2] || '').replace(/\s+/g, ' ').trim();
			if (!timelineDatesCompatible(existingDate, dateKey)) continue;
			if (normalizeClaimForMatch(existingClaim) === normalizeClaimForMatch(claim)) {
				exactDup = true;
				matchLine = i;
				matchClaim = existingClaim;
				break;
			}
			if (claimsOverlap(existingClaim, claim)) {
				matchLine = i;
				matchClaim = existingClaim;
				break;
			}
		}

		if (exactDup) {
			skipped += 1;
			continue;
		}

		if (matchLine >= 0) {
			if (claimIsRicher(claim, matchClaim)) {
				const nextLines = [...lines];
				nextLines[matchLine] = `- **${dateLabel}** — ${claim}`;
				nextSum = nextLines.join('\n');
				upgraded += 1;
			} else {
				skipped += 1;
			}
			continue;
		}

		const inserted = appendOverviewTimelineBullet(nextSum, {
			dateLabel,
			claim,
			personName: options.personName,
		});
		if (inserted.changed) {
			nextSum = inserted.summary;
			appended += 1;
		} else {
			skipped += 1;
		}
	}

	if (appended + upgraded > 0 || preExpanded.changed || strippedFuture.changed) {
		const ordered = reorderSummaryTimelineNewestFirst(nextSum);
		if (ordered.changed) nextSum = ordered.summary;
	}

	return {
		summary: nextSum,
		changed: appended + upgraded > 0 || preExpanded.changed || strippedFuture.changed,
		appended,
		upgraded,
		skipped,
	};
}
