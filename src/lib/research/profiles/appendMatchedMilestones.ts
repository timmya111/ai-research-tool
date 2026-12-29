/**
 * Continuous timeline append: when new dated evidence strongly matches an
 * existing entity profile, write Timeline rail + Overview ## Timeline bullet;
 * medium-confidence matches go to timeline_milestone_candidates for triage.
 */
import { getProfilesDb } from '@/lib/research/profiles/db';
import {
	isIsoDateAfterLocalToday,
	normalizeIsoDate,
	normalizeText,
	sha256Key,
} from '@/lib/research/profiles/normalize';
import {
	appendOverviewTimelineBullet,
	parseTimelineDateLabel,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import {
	isJunkMilestoneClaim,
	sanitizeMilestoneClaim,
} from '@/lib/research/profiles/claimSanitize';
import {
	getProfile,
	getProfileDetail,
	updateProfileFields,
	upsertProfileLink,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';
import type {
	DatePrecision,
	ProfileType,
	TimelineMatchConfidence,
	TimelineMilestoneCandidateStatus,
} from '@/lib/research/profiles/types';

const PROFILE_NAME_STOP = new Set(
	[
		'united states',
		'new york',
		'washington',
		'los angeles',
		'san francisco',
		'hong kong',
		'great britain',
		'north america',
		'south america',
		'department of',
		'ministry of',
		'the company',
		'inc',
		'llc',
		'ltd',
		'corp',
		'group',
		'company',
		// Bare geo / demonym aliases that collide with news prose
		'texas',
		'california',
		'florida',
		'ohio',
		'georgia',
		'virginia',
		'colorado',
		'arizona',
		'michigan',
		'illinois',
		'pennsylvania',
		'oklahoma',
		'america',
		'american',
		'europe',
		'asia',
		'africa',
		'china',
		'india',
		'japan',
		'korea',
		'france',
		'germany',
		'england',
		'britain',
		'canada',
		'mexico',
		'australia',
		'london',
		'paris',
		'tokyo',
		'chicago',
		'houston',
		'dallas',
		'austin',
		'boston',
		'miami',
		'seattle',
		'denver',
		'atlanta',
	].map((s) => s.toLowerCase()),
);

/** Aliases shorter than this never count as high-confidence name hits. */
const MIN_HIGH_NAME_LEN = 8;
const MIN_NAME_LEN = 5;

export type NotableProfileRef = {
	id: string;
	slug: string;
	name: string;
	profileType: ProfileType | string;
	status?: string | null;
	identifiers?: Array<{ scheme: string; value: string }>;
	aliases?: string[];
};

export type MilestoneEvidence = {
	eventDate?: string | null;
	dateLabel?: string | null;
	datePrecision?: DatePrecision | string | null;
	title: string;
	summary?: string | null;
	sourceCorpus: string;
	sourceUrl?: string | null;
	sourceRecordId?: string | null;
	evidenceText?: string | null;
	historicEventProfileId?: string | null;
};

export type ScoredProfileMatch = {
	profile: NotableProfileRef;
	confidence: TimelineMatchConfidence;
	score: number;
	signals: string[];
	rationale: string;
};

export type AppendMilestoneResult = {
	ok: boolean;
	profileId: string;
	timelineEntryId?: string;
	overviewChanged?: boolean;
	linkId?: string;
	skipped?: 'duplicate_overview' | 'no_profile' | 'no_date';
};

export type IngestMilestoneDisposition =
	| { action: 'appended'; result: AppendMilestoneResult; match: ScoredProfileMatch }
	| { action: 'proposed'; candidateId: string | null; match: ScoredProfileMatch }
	| { action: 'skipped'; reason: string; match?: ScoredProfileMatch };

function normalizeName(s: string): string {
	return String(s || '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s&.-]/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-phrase name hit in haystack (avoids bare "Inc" / geo-alias false positives). */
export function haystackIncludesName(
	haystack: string,
	name: string,
	opts?: { minLen?: number },
): boolean {
	const needle = normalizeName(name);
	const minLen = opts?.minLen ?? MIN_NAME_LEN;
	if (needle.length < minLen) return false;
	if (PROFILE_NAME_STOP.has(needle)) return false;
	// Single-token geo-ish aliases under 10 chars stay medium/low only via stop list above.
	const hay = normalizeName(haystack);
	if (!hay.includes(needle)) return false;
	const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`, 'iu');
	return re.test(hay);
}

/**
 * Tickers that are common English words (or months) — bare whole-word hits
 * false-positive on news prose (`allies are…`, `air force`, `main street`).
 * Keep uppercase; compare with symbol.toUpperCase().
 */
const AMBIGUOUS_WORD_TICKERS = new Set(
	[
		'ARE',
		'AIR',
		'ALL',
		'AND',
		'ANY',
		'ARM',
		'ART',
		'BAD',
		// Bank of East Asia acronym — matches personal "Don & Bea Trust" / Beatrice nicknames on OKCR
		'BEA',
		'BIG',
		'BIT',
		'BOX',
		'BUS',
		'BUY',
		'CAN',
		'CAR',
		'CUT',
		'DAY',
		'EAR',
		'EAT',
		'FAR',
		'FEW',
		'FIT',
		'FLY',
		'FOR',
		'FUN',
		'GAS',
		'GUN',
		'HAS',
		'HER',
		'HIS',
		'HIT',
		'HOT',
		'ICE',
		'ITS',
		'JOB',
		'KEY',
		'LAB',
		'LAW',
		'LAY',
		'LED',
		'LEG',
		'LIE',
		'LOT',
		'LOW',
		'MAIN',
		'MAN',
		'MAP',
		'MEN',
		'MET',
		'MID',
		'NET',
		'NEW',
		'NOR',
		'NOT',
		'NOV',
		'NOW',
		'ODD',
		'OFF',
		'OIL',
		'OLD',
		'ONE',
		'OUR',
		'OUT',
		'OWN',
		'PAY',
		'PER',
		'PUT',
		'RED',
		'RUN',
		'SAY',
		'SEA',
		'SEE',
		'SET',
		'SHE',
		// SET:SINGER — occupation word ("South Korean singer") + case captions ("Singer v. …")
		'SINGER',
		// SET:NOBLE — bare US ticker/name collision with Noble Energy / Noble Corporation / OK Noble County
		'NOBLE',
		'SIR',
		'SIT',
		'SIX',
		'SKY',
		'SON',
		'SUN',
		'TAX',
		'TEN',
		'THE',
		'TOO',
		'TOP',
		'TRY',
		'TWO',
		'USE',
		'VIA',
		'WAR',
		'WAY',
		'WELL',
		'WHO',
		'WHY',
		'WIN',
		'YES',
		'YET',
		'YOU',
		// months often abbreviated in prose / dates
		'JAN',
		'FEB',
		'MAR',
		'APR',
		'MAY',
		'JUN',
		'JUL',
		'AUG',
		'SEP',
		'OCT',
		'DEC',
	].map((s) => s.toUpperCase()),
);

/** True when bare word-boundary ticker matching is unsafe. */
export function tickerNeedsStrongContext(symbol: string): boolean {
	const sym = String(symbol || '').trim();
	if (!sym) return true;
	if (sym.length <= 2) return true;
	// Pure numeric / year-like tickers (e.g. SABIC Tadawul:2010) false-positive on
	// every "2010-*" peer milestone when matched by bare year boundary.
	if (/^\d{3,5}$/.test(sym)) return true;
	return AMBIGUOUS_WORD_TICKERS.has(sym.toUpperCase());
}

/**
 * Ticker symbol hit. Short symbols (1–2 chars, e.g. AT&T → T) and common-word
 * tickers (ARE, AIR, WELL, MAIN, …) must appear with exchange / $ / (T)
 * context — bare letter boundaries false-positive on prose (`are`, `air`,
 * contractions like `can't`) and HTML entities (`&rsquo;t`).
 */
export function haystackIncludesTicker(haystack: string, rawTicker: string): boolean {
	const raw = String(rawTicker || '').trim();
	if (!raw) return false;
	const hay = String(haystack || '');
	const symbol = (raw.includes(':') ? raw.split(':').pop() : raw) || raw;
	const escSym = escapeRegExp(symbol);
	const escRaw = escapeRegExp(raw);

	if (tickerNeedsStrongContext(symbol)) {
		const strong = [
			new RegExp(`\\$${escSym}\\b`, 'i'),
			new RegExp(`\\(${escSym}\\)`, 'i'),
			new RegExp(
				`\\b(?:NYSE|NASDAQ|AMEX|Tadawul|TADAWUL|SET|BKK|BK|LSE|HKEX|TYO|SSE|SZSE)\\s*[:\\-]?\\s*\\(?${escSym}\\)?\\b`,
				'i',
			),
			// Bloomberg / Yahoo Thailand feed forms: SINGER TB · SINGER.BK
			new RegExp(`\\b${escSym}\\s*(?:TB|\\.BK)\\b`, 'i'),
			new RegExp(`\\bTicker\\s*[:\\s]+\\(?${escSym}\\)?\\b`, 'i'),
			// Full qualified form stored on the profile (e.g. US:NYSE:T / Tadawul:2010)
			...(raw !== symbol ? [new RegExp(`\\b${escRaw}\\b`, 'i')] : []),
		];
		return strong.some((re) => re.test(hay));
	}

	const re = new RegExp(
		`(?:^|[^A-Za-z0-9])(?:NYSE|NASDAQ|AMEX|Ticker)?[:\\s]*\\(?${escSym}\\)?(?:$|[^A-Za-z0-9])`,
		'i',
	);
	return re.test(hay) || hay.includes(`$${symbol}`) || hay.includes(`(${symbol})`);
}

function precisionRank(p: string | null | undefined): number {
	const v = String(p || '').toLowerCase();
	if (v === 'day') return 3;
	if (v === 'month') return 2;
	if (v === 'year') return 1;
	return 0;
}

export function resolveEventDate(input: MilestoneEvidence): {
	eventDate: string | null;
	datePrecision: DatePrecision;
	dateLabel: string | null;
} {
	if (input.dateLabel) {
		const parsed = parseTimelineDateLabel(input.dateLabel);
		if (parsed.eventDate) {
			const iso = normalizeIsoDate(parsed.eventDate);
			return {
				eventDate: iso.date,
				datePrecision: (input.datePrecision as DatePrecision) || iso.precision || 'day',
				dateLabel: String(input.dateLabel).trim(),
			};
		}
	}
	if (input.eventDate) {
		const iso = normalizeIsoDate(String(input.eventDate));
		if (iso.date) {
			return {
				eventDate: iso.date,
				datePrecision: (input.datePrecision as DatePrecision) || iso.precision || 'day',
				dateLabel: input.dateLabel || iso.date,
			};
		}
	}
	return { eventDate: null, datePrecision: 'day', dateLabel: null };
}

function formatDateLabel(eventDate: string, precision: DatePrecision): string {
	if (precision === 'year') return eventDate.slice(0, 4);
	if (precision === 'month' && /^\d{4}-\d{2}/.test(eventDate)) {
		const [y, m] = eventDate.split('-');
		const months = [
			'January',
			'February',
			'March',
			'April',
			'May',
			'June',
			'July',
			'August',
			'September',
			'October',
			'November',
			'December',
		];
		const mi = Number(m) - 1;
		if (mi >= 0 && mi < 12) return `${months[mi]} ${y}`;
	}
	if (/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
		const [y, m, d] = eventDate.split('-').map(Number);
		const months = [
			'January',
			'February',
			'March',
			'April',
			'May',
			'June',
			'July',
			'August',
			'September',
			'October',
			'November',
			'December',
		];
		return `${months[(m || 1) - 1]} ${d}, ${y}`;
	}
	return eventDate;
}

/**
 * Score how strongly evidence text matches a notable profile.
 * Prefer identifiers; unique pinned/public-ID names can be high.
 */
export function scoreProfileMatch(
	evidenceText: string,
	profile: NotableProfileRef,
	opts?: { ambiguousNameCount?: number },
): ScoredProfileMatch {
	const hay = String(evidenceText || '');
	const signals: string[] = [];
	let score = 0;

	for (const id of profile.identifiers || []) {
		const scheme = String(id.scheme || '').toLowerCase();
		const value = String(id.value || '').trim();
		if (!value) continue;
		if (scheme === 'ticker') {
			if (haystackIncludesTicker(hay, value)) {
				signals.push(`ticker:${value}`);
				score = Math.max(score, 0.95);
			}
		} else if (scheme === 'finra_crd') {
			if (new RegExp(`\\bCRD\\s*#?\\s*${escapeRegExp(value)}\\b`, 'i').test(hay) || hay.includes(value)) {
				// Require CRD context for bare numeric values
				if (new RegExp(`\\bCRD\\s*#?\\s*${escapeRegExp(value)}\\b`, 'i').test(hay)) {
					signals.push(`finra_crd:${value}`);
					score = Math.max(score, 0.97);
				}
			}
		} else if (scheme === 'sec_cik') {
			if (new RegExp(`\\bCIK\\s*#?\\s*0*${escapeRegExp(value.replace(/^0+/, ''))}\\b`, 'i').test(hay)) {
				signals.push(`sec_cik:${value}`);
				score = Math.max(score, 0.96);
			}
		} else if (scheme === 'url' || scheme === 'website') {
			try {
				const host = new URL(value).hostname.replace(/^www\./, '').toLowerCase();
				if (host.length >= 5 && hay.toLowerCase().includes(host)) {
					signals.push(`url_host:${host}`);
					score = Math.max(score, 0.9);
				}
			} catch {
				/* ignore */
			}
		}
	}

	const primaryName = profile.name;
	const aliases = (profile.aliases || []).filter(Boolean);
	let nameHit: string | null = null;
	let nameHitLen = 0;
	// Prefer primary legal/display name over short aliases.
	if (haystackIncludesName(hay, primaryName, { minLen: MIN_NAME_LEN })) {
		nameHit = primaryName;
		nameHitLen = normalizeName(primaryName).length;
		signals.push(`name:${normalizeName(primaryName)}`);
	} else {
		for (const n of aliases) {
			// Short aliases need higher bar — never alone for high confidence.
			if (!haystackIncludesName(hay, n, { minLen: MIN_HIGH_NAME_LEN })) continue;
			nameHit = n;
			nameHitLen = normalizeName(n).length;
			signals.push(`alias:${normalizeName(n)}`);
			break;
		}
	}

	const ambiguous = (opts?.ambiguousNameCount || 0) > 1;
	const isPerson = profile.profileType === 'person';
	const hasPersonCrd = (profile.identifiers || []).some((i) => i.scheme === 'finra_crd');
	const notableStatus = profile.status === 'pinned';
	const hasPublicId = (profile.identifiers || []).some((i) =>
		['ticker', 'sec_cik', 'finra_crd', 'wikidata'].includes(String(i.scheme || '').toLowerCase()),
	);

	if (nameHit) {
		const strongName = nameHitLen >= MIN_HIGH_NAME_LEN;
		if (ambiguous || (isPerson && !hasPersonCrd)) {
			score = Math.max(score, 0.55);
		} else if (
			strongName &&
			(notableStatus || hasPublicId || ['government', 'structure', 'region'].includes(String(profile.profileType)))
		) {
			score = Math.max(score, 0.88);
		} else if (strongName) {
			score = Math.max(score, 0.6);
		} else {
			// Short primary name alone → medium at best
			score = Math.max(score, 0.52);
		}
	}

	let confidence: TimelineMatchConfidence = 'low';
	if (score >= 0.85) confidence = 'high';
	else if (score >= 0.5) confidence = 'medium';

	const rationale = signals.length
		? `Matched via ${signals.slice(0, 4).join(', ')} (score=${score.toFixed(2)})`
		: 'No strong identifier or name match';

	return { profile, confidence, score, signals, rationale };
}

/** Resolve which notable profiles appear in evidence; attach ambiguity counts for names. */
export function resolveCandidateProfiles(
	evidenceText: string,
	notable: NotableProfileRef[],
): ScoredProfileMatch[] {
	const hay = String(evidenceText || '');
	if (!hay.trim() || !notable.length) return [];

	// Pre-count name collisions among notable set that hit this haystack
	const nameHits = new Map<string, number>();
	for (const p of notable) {
		const names = [p.name, ...(p.aliases || [])];
		for (const n of names) {
			if (!haystackIncludesName(hay, n)) continue;
			const key = normalizeName(n);
			nameHits.set(key, (nameHits.get(key) || 0) + 1);
		}
	}

	const out: ScoredProfileMatch[] = [];
	const seen = new Set<string>();
	for (const p of notable) {
		if (seen.has(p.id)) continue;
		const names = [p.name, ...(p.aliases || [])];
		let amb = 0;
		for (const n of names) {
			const key = normalizeName(n);
			amb = Math.max(amb, nameHits.get(key) || 0);
		}
		const scored = scoreProfileMatch(hay, p, { ambiguousNameCount: amb });
		if (scored.confidence === 'low') continue;
		seen.add(p.id);
		out.push(scored);
	}
	out.sort((a, b) => b.score - a.score);
	return out;
}

export function appendMilestoneToProfile(
	profileId: string,
	evidence: MilestoneEvidence,
	opts?: { matchSignals?: string[]; skipOverview?: boolean; linkHistoricEvent?: boolean },
): AppendMilestoneResult {
	const profile = getProfile(profileId);
	if (!profile) return { ok: false, profileId, skipped: 'no_profile' };

	let resolved = resolveEventDate(evidence);
	if (!resolved.eventDate) return { ok: false, profileId, skipped: 'no_date' };
	// Future deadlines remount onto the generating historic event's date.
	if (isIsoDateAfterLocalToday(resolved.eventDate)) {
		const heId = evidence.historicEventProfileId ? String(evidence.historicEventProfileId) : '';
		const he = heId ? getProfile(heId) : null;
		const heDate = he?.startDate ? normalizeIsoDate(String(he.startDate)).date : null;
		if (heDate && !isIsoDateAfterLocalToday(heDate)) {
			resolved = {
				eventDate: heDate,
				datePrecision: (normalizeIsoDate(heDate).precision as DatePrecision) || 'day',
				dateLabel: heDate,
			};
		} else {
			return { ok: false, profileId, skipped: 'future_date' };
		}
	}

	const rawTitle = String(evidence.title || '').trim().slice(0, 400) || 'Untitled milestone';
	const title = sanitizeMilestoneClaim(rawTitle, 400);
	if (!title || isJunkMilestoneClaim(title)) {
		return { ok: false, profileId, skipped: 'junk_claim' };
	}
	const summary = sanitizeMilestoneClaim(String(evidence.summary || '').trim(), 2000) || title;
	// Thai SET:NOBLE / similar: refuse ticker-only peer mirrors and county land filings.
	{
		const meta =
			typeof profile.metadataJson === 'object' && profile.metadataJson
				? (profile.metadataJson as Record<string, unknown>)
				: {};
		const skipPeer =
			meta.tickerPeerMilestoneSkip === true ||
			meta.landDeedAssociateSkip === true ||
			meta.okcrCountyDeedSkip === true;
		if (skipPeer) {
			const signals = opts?.matchSignals || [];
			const onlyTicker =
				signals.length > 0 && signals.every((s) => String(s).startsWith('ticker:'));
			const countyFiling =
				/\b(?:County|Filing|I-\d{4}-\d+|MERGER|MISC)\b/i.test(`${title}\n${summary}`) ||
				/\b(?:Grantor|Grantee)\b/i.test(`${title}\n${summary}`);
			if (onlyTicker || countyFiling) {
				return { ok: false, profileId, skipped: 'ticker_peer_fence' };
			}
		}
	}
	// Prefer ISO-style Overview labels so Dec 10, 2026 and 2026-12-10 dedupe together.
	const dateLabel =
		formatDateLabel(resolved.eventDate, resolved.datePrecision) ||
		resolved.dateLabel ||
		String(evidence.dateLabel || '').trim();
	const corpus = String(evidence.sourceCorpus || 'matched-milestone').trim() || 'matched-milestone';

	const timelineEntryId = upsertTimelineEntry({
		profileId: profile.id,
		eventDate: resolved.eventDate,
		datePrecision: resolved.datePrecision,
		title,
		summary,
		angle: 'general',
		entryKind: 'milestone',
		confidence: 0.9,
		sourceCorpus: corpus,
		sourceRecordId: evidence.sourceRecordId || null,
		metadata: {
			sourceUrl: evidence.sourceUrl || null,
			historicEventProfileId: evidence.historicEventProfileId || null,
			matchSignals: opts?.matchSignals || [],
			appendedVia: 'appendMatchedMilestones',
		},
		dedupeHint: title,
	});

	let overviewChanged = false;
	if (!opts?.skipOverview) {
		const appended = appendOverviewTimelineBullet(profile.summary || '', {
			dateLabel,
			claim: title,
			personName: profile.name,
		});
		if (appended.changed) {
			updateProfileFields(
				profile.id,
				{
					summary: appended.summary,
					// Left-rail purple until the user opens the card (new Overview bullet only).
					metadata: { leftRailUnreadAt: new Date().toISOString() },
				},
				undefined,
				{ sourceCorpus: corpus, sourceRecordId: evidence.sourceRecordId || null },
			);
			overviewChanged = true;
			syncSummaryTimelineToEntries(profile.id, { mirrorToRelated: false });
		}
		// Duplicates must not re-purple on reload / re-fan-out.
	} else if (timelineEntryId) {
		// Rail-only append still counts as an update for the purple left-rail pin.
		updateProfileFields(
			profile.id,
			{ metadata: { leftRailUnreadAt: new Date().toISOString() } },
			undefined,
			{ sourceCorpus: corpus, sourceRecordId: evidence.sourceRecordId || null },
		);
	}

	let linkId: string | undefined;
	if (
		opts?.linkHistoricEvent !== false &&
		evidence.historicEventProfileId &&
		evidence.historicEventProfileId !== profile.id
	) {
		linkId = upsertProfileLink({
			fromProfileId: profile.id,
			toProfileId: evidence.historicEventProfileId,
			relationType: 'mentioned_in',
			roleLabel: 'Named in article / historic event',
			startDate: resolved.eventDate,
			status: 'observed',
			confidence: 0.85,
			angle: 'corporate',
			sourceCorpus: corpus,
			sourceRecordId: evidence.sourceRecordId || null,
			evidenceNote: evidence.sourceUrl || title,
			dedupeHint: 'matched-milestone-event',
		});
	}

	return {
		ok: true,
		profileId: profile.id,
		timelineEntryId,
		overviewChanged,
		linkId,
	};
}

export function upsertTimelineMilestoneCandidate(input: {
	profileId: string;
	historicEventProfileId?: string | null;
	eventDate?: string | null;
	datePrecision?: string | null;
	title: string;
	summary?: string | null;
	score: number;
	rationale: string;
	evidence?: Record<string, unknown>;
	sourceCorpus: string;
	sourceUrl?: string | null;
	status?: TimelineMilestoneCandidateStatus;
}): string | null {
	const db = getProfilesDb();
	const profileId = String(input.profileId || '').trim();
	if (!profileId) return null;
	const exists = Boolean(db.prepare('SELECT 1 AS ok FROM profiles WHERE id = ?').get(profileId));
	if (!exists) return null;

	const title = String(input.title || '').trim().slice(0, 400);
	if (!title) return null;
	const dedupeKey = sha256Key([
		profileId,
		input.sourceCorpus,
		input.eventDate || 'nodate',
		title,
		input.sourceUrl || '',
	]);
	const now = new Date().toISOString();
	const existing = db
		.prepare('SELECT id, status FROM timeline_milestone_candidates WHERE dedupe_key = ?')
		.get(dedupeKey) as { id?: string; status?: string } | undefined;

	if (existing?.id) {
		const prev = String(existing.status || 'proposed');
		if (prev === 'accepted' || prev === 'dismissed') {
			return String(existing.id);
		}
		db.prepare(
			`UPDATE timeline_milestone_candidates
       SET score = ?, rationale = ?, evidence_json = ?, summary = CASE WHEN length(?) > length(summary) THEN ? ELSE summary END,
           updated_at = ?
       WHERE id = ?`,
		).run(
			Math.max(0, Math.min(1, Number(input.score.toFixed(3)))),
			String(input.rationale || '').slice(0, 1000),
			JSON.stringify(input.evidence || {}),
			String(input.summary || '').slice(0, 2000),
			String(input.summary || '').slice(0, 2000),
			now,
			String(existing.id),
		);
		return String(existing.id);
	}

	const id = crypto.randomUUID();
	db.prepare(
		`INSERT INTO timeline_milestone_candidates(
       id, dedupe_key, profile_id, historic_event_profile_id, event_date, date_precision,
       title, summary, score, status, rationale, evidence_json, source_corpus, source_url,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		dedupeKey,
		profileId,
		input.historicEventProfileId || null,
		input.eventDate || null,
		input.datePrecision || 'day',
		title,
		String(input.summary || '').slice(0, 2000),
		Math.max(0, Math.min(1, Number(input.score.toFixed(3)))),
		input.status || 'proposed',
		String(input.rationale || '').slice(0, 1000),
		JSON.stringify(input.evidence || {}),
		input.sourceCorpus,
		input.sourceUrl || null,
		now,
		now,
	);
	return id;
}

export type TimelineMilestoneCandidateRow = {
	id: string;
	profileId: string;
	historicEventProfileId: string | null;
	eventDate: string | null;
	datePrecision: string;
	title: string;
	summary: string;
	score: number;
	status: TimelineMilestoneCandidateStatus;
	rationale: string;
	evidence: Record<string, unknown>;
	sourceCorpus: string;
	sourceUrl: string | null;
	createdAt: string;
	updatedAt: string;
	profileName?: string;
	profileSlug?: string;
};

export function listTimelineMilestoneCandidates(opts?: {
	status?: TimelineMilestoneCandidateStatus | 'all';
	profileId?: string;
	limit?: number;
	offset?: number;
}): { total: number; candidates: TimelineMilestoneCandidateRow[] } {
	const db = getProfilesDb();
	const limit = Math.max(1, Math.min(250, Number(opts?.limit ?? 50)));
	const offset = Math.max(0, Number(opts?.offset ?? 0));
	const status = opts?.status || 'proposed';
	const profileId = opts?.profileId ? String(opts.profileId).trim() : '';

	const where: string[] = [];
	const params: unknown[] = [];
	if (status !== 'all') {
		where.push('c.status = ?');
		params.push(status);
	}
	if (profileId) {
		where.push('c.profile_id = ?');
		params.push(profileId);
	}
	const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
	const totalRow = db
		.prepare(`SELECT COUNT(*) AS n FROM timeline_milestone_candidates c ${whereSql}`)
		.get(...params) as { n?: number };
	const rows = db
		.prepare(
			`SELECT c.*, p.name AS profile_name, p.slug AS profile_slug
       FROM timeline_milestone_candidates c
       LEFT JOIN profiles p ON p.id = c.profile_id
       ${whereSql}
       ORDER BY c.score DESC, c.created_at DESC
       LIMIT ? OFFSET ?`,
		)
		.all(...params, limit, offset) as Array<Record<string, unknown>>;

	return {
		total: Number(totalRow?.n || 0),
		candidates: rows.map((r) => ({
			id: String(r.id),
			profileId: String(r.profile_id),
			historicEventProfileId: r.historic_event_profile_id ? String(r.historic_event_profile_id) : null,
			eventDate: r.event_date ? String(r.event_date) : null,
			datePrecision: String(r.date_precision || 'day'),
			title: String(r.title || ''),
			summary: String(r.summary || ''),
			score: Number(r.score || 0),
			status: String(r.status || 'proposed') as TimelineMilestoneCandidateStatus,
			rationale: String(r.rationale || ''),
			evidence: (() => {
				try {
					return JSON.parse(String(r.evidence_json || '{}')) as Record<string, unknown>;
				} catch {
					return {};
				}
			})(),
			sourceCorpus: String(r.source_corpus || ''),
			sourceUrl: r.source_url ? String(r.source_url) : null,
			createdAt: String(r.created_at || ''),
			updatedAt: String(r.updated_at || ''),
			profileName: r.profile_name ? String(r.profile_name) : undefined,
			profileSlug: r.profile_slug ? String(r.profile_slug) : undefined,
		})),
	};
}

export function getTimelineMilestoneCandidate(id: string): TimelineMilestoneCandidateRow | null {
	const db = getProfilesDb();
	const r = db
		.prepare(
			`SELECT c.*, p.name AS profile_name, p.slug AS profile_slug
       FROM timeline_milestone_candidates c
       LEFT JOIN profiles p ON p.id = c.profile_id
       WHERE c.id = ?`,
		)
		.get(String(id || '').trim()) as Record<string, unknown> | undefined;
	if (!r?.id) return null;
	return {
		id: String(r.id),
		profileId: String(r.profile_id),
		historicEventProfileId: r.historic_event_profile_id ? String(r.historic_event_profile_id) : null,
		eventDate: r.event_date ? String(r.event_date) : null,
		datePrecision: String(r.date_precision || 'day'),
		title: String(r.title || ''),
		summary: String(r.summary || ''),
		score: Number(r.score || 0),
		status: String(r.status || 'proposed') as TimelineMilestoneCandidateStatus,
		rationale: String(r.rationale || ''),
		evidence: (() => {
			try {
				return JSON.parse(String(r.evidence_json || '{}')) as Record<string, unknown>;
			} catch {
				return {};
			}
		})(),
		sourceCorpus: String(r.source_corpus || ''),
		sourceUrl: r.source_url ? String(r.source_url) : null,
		createdAt: String(r.created_at || ''),
		updatedAt: String(r.updated_at || ''),
		profileName: r.profile_name ? String(r.profile_name) : undefined,
		profileSlug: r.profile_slug ? String(r.profile_slug) : undefined,
	};
}

export function updateTimelineMilestoneCandidateStatus(
	id: string,
	status: TimelineMilestoneCandidateStatus,
): boolean {
	const db = getProfilesDb();
	const now = new Date().toISOString();
	const result = db
		.prepare(
			`UPDATE timeline_milestone_candidates SET status = ?, updated_at = ? WHERE id = ?`,
		)
		.run(status, now, String(id || '').trim());
	return Number(result.changes || 0) > 0;
}

/**
 * Route one milestone to append (high) or propose (medium). Year-only dates
 * without ID-backed signals drop to medium even if name score was high.
 */
export function ingestMatchedMilestone(
	evidence: MilestoneEvidence,
	match: ScoredProfileMatch,
): IngestMilestoneDisposition {
	let resolved = resolveEventDate(evidence);
	if (!resolved.eventDate) {
		return { action: 'skipped', reason: 'no_parseable_date', match };
	}
	// New-event fan-out: future deadline text stamps with the event's own date.
	if (isIsoDateAfterLocalToday(resolved.eventDate)) {
		const heId = evidence.historicEventProfileId ? String(evidence.historicEventProfileId) : '';
		const he = heId ? getProfile(heId) : null;
		const heDate = he?.startDate ? normalizeIsoDate(String(he.startDate)).date : null;
		if (heDate && !isIsoDateAfterLocalToday(heDate)) {
			resolved = {
				eventDate: heDate,
				datePrecision: (normalizeIsoDate(heDate).precision as DatePrecision) || 'day',
				dateLabel: heDate,
			};
		} else {
			return { action: 'skipped', reason: 'future_date', match };
		}
	}

	let confidence = match.confidence;
	const idBacked = match.signals.some((s) =>
		s.startsWith('ticker:') || s.startsWith('finra_crd:') || s.startsWith('sec_cik:') || s.startsWith('url_host:'),
	);
	if (precisionRank(resolved.datePrecision) <= 1 && !idBacked && confidence === 'high') {
		confidence = 'medium';
	}

	const payload: MilestoneEvidence = {
		...evidence,
		eventDate: resolved.eventDate,
		dateLabel: resolved.dateLabel,
		datePrecision: resolved.datePrecision,
	};

	if (confidence === 'high') {
		const result = appendMilestoneToProfile(match.profile.id, payload, {
			matchSignals: match.signals,
			linkHistoricEvent: true,
		});
		return { action: 'appended', result, match: { ...match, confidence } };
	}

	if (confidence === 'medium') {
		const candidateId = upsertTimelineMilestoneCandidate({
			profileId: match.profile.id,
			historicEventProfileId: evidence.historicEventProfileId || null,
			eventDate: resolved.eventDate,
			datePrecision: resolved.datePrecision,
			title: evidence.title,
			summary: evidence.summary || null,
			score: match.score,
			rationale: match.rationale,
			evidence: {
				signals: match.signals,
				sourceUrl: evidence.sourceUrl || null,
				dateLabel: resolved.dateLabel,
			},
			sourceCorpus: evidence.sourceCorpus,
			sourceUrl: evidence.sourceUrl || null,
		});
		return { action: 'proposed', candidateId, match: { ...match, confidence } };
	}

	return { action: 'skipped', reason: 'low_confidence', match };
}

/** Accept a proposed candidate: append to profile, mark accepted. */
export function acceptTimelineMilestoneCandidate(id: string): {
	ok: boolean;
	error?: string;
	result?: AppendMilestoneResult;
} {
	const row = getTimelineMilestoneCandidate(id);
	if (!row) return { ok: false, error: 'not_found' };
	if (row.status === 'accepted') return { ok: true, result: { ok: true, profileId: row.profileId } };
	if (row.status === 'dismissed') return { ok: false, error: 'already_dismissed' };

	const result = appendMilestoneToProfile(row.profileId, {
		eventDate: row.eventDate,
		datePrecision: row.datePrecision,
		title: row.title,
		summary: row.summary,
		sourceCorpus: row.sourceCorpus || 'timeline-milestone-accept',
		sourceUrl: row.sourceUrl,
		historicEventProfileId: row.historicEventProfileId,
	}, {
		matchSignals: Array.isArray(row.evidence.signals) ? (row.evidence.signals as string[]) : [],
		linkHistoricEvent: true,
	});
	updateTimelineMilestoneCandidateStatus(row.id, 'accepted');
	return { ok: true, result };
}

export function dismissTimelineMilestoneCandidate(id: string): { ok: boolean; error?: string } {
	const row = getTimelineMilestoneCandidate(id);
	if (!row) return { ok: false, error: 'not_found' };
	updateTimelineMilestoneCandidateStatus(row.id, 'dismissed');
	return { ok: true };
}

/**
 * Load notable profiles for matching.
 * Priority: ticker → sec_cik → pinned → finra_crd/wikidata → gov/region/structure.
 * Within a tier prefer shorter brand names so "Tesla" is not buried under long
 * FINRA legal strings when the pool is capped (thousands of pinned firms).
 * Structures/regions only enter when pinned or they carry a public ID (avoids
 * scanning the ~750k bridge/dam corpus).
 */
export function loadNotableProfilesForMatching(limit = 2500): NotableProfileRef[] {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`
		WITH id_flags AS (
		  SELECT profile_id,
		    MAX(CASE WHEN scheme = 'ticker' THEN 1 ELSE 0 END) AS has_ticker,
		    MAX(CASE WHEN scheme = 'sec_cik' THEN 1 ELSE 0 END) AS has_cik,
		    MAX(CASE WHEN scheme IN ('finra_crd', 'wikidata') THEN 1 ELSE 0 END) AS has_other_id,
		    MAX(CASE WHEN scheme IN ('ticker', 'sec_cik', 'wikidata', 'finra_crd', 'usgs_event') THEN 1 ELSE 0 END) AS has_any_public
		  FROM profile_identifiers
		  WHERE scheme IN ('ticker', 'sec_cik', 'wikidata', 'finra_crd', 'usgs_event')
		  GROUP BY profile_id
		)
		SELECT p.id, p.slug, p.name, p.profile_type, p.status
		FROM profiles p
		LEFT JOIN id_flags f ON f.profile_id = p.id
		WHERE p.profile_type IN ('firm', 'person', 'region', 'structure', 'government', 'nonprofit', 'education')
		  AND length(trim(p.name)) >= 5
		  AND (
		    p.status = 'pinned'
		    OR COALESCE(f.has_any_public, 0) = 1
		    OR p.profile_type = 'government'
		    OR (
		      p.profile_type IN ('region', 'structure')
		      AND (p.status = 'pinned' OR COALESCE(f.has_any_public, 0) = 1)
		    )
		  )
		ORDER BY
		  CASE WHEN COALESCE(f.has_ticker, 0) = 1 THEN 0 ELSE 1 END,
		  CASE WHEN COALESCE(f.has_cik, 0) = 1 THEN 0 ELSE 1 END,
		  CASE p.status WHEN 'pinned' THEN 0 ELSE 1 END,
		  CASE WHEN COALESCE(f.has_other_id, 0) = 1 THEN 0 ELSE 1 END,
		  CASE p.profile_type
		    WHEN 'firm' THEN 0
		    WHEN 'person' THEN 1
		    WHEN 'government' THEN 2
		    WHEN 'nonprofit' THEN 3
		    WHEN 'education' THEN 4
		    ELSE 5
		  END,
		  length(p.name) ASC
		LIMIT ?
		`,
		)
		.all(limit) as Array<{
		id: string;
		slug: string;
		name: string;
		profile_type: string;
		status: string;
	}>;

	const out: NotableProfileRef[] = [];
	const idStmt = db.prepare(
		`SELECT scheme, value FROM profile_identifiers WHERE profile_id = ? AND scheme IN ('ticker','sec_cik','finra_crd','url','wikidata') LIMIT 12`,
	);
	const aliasStmt = db.prepare(
		`SELECT alias FROM profile_aliases WHERE profile_id = ? AND lower(coalesce(alias_kind,'name')) IN ('name','other_name','former_name','legal_name','aka') LIMIT 8`,
	);
	for (const r of rows) {
		const identifiers = (idStmt.all(r.id) as Array<{ scheme: string; value: string }>).map((i) => ({
			scheme: i.scheme,
			value: i.value,
		}));
		const aliases = (aliasStmt.all(r.id) as Array<{ alias: string }>).map((a) => a.alias);
		out.push({
			id: r.id,
			slug: r.slug,
			name: r.name,
			profileType: r.profile_type,
			status: r.status,
			identifiers,
			aliases,
		});
	}
	return out;
}

/**
 * When a historic_event / news card is created: match mentioned entities in the
 * article text, link them (`mentioned_in`), and append a dated milestone onto
 * each matched profile Timeline (append-only Overview bullet + timeline_entries).
 */
export function fanOutHistoricEventToRelatedProfiles(eventProfileId: string): {
	ok: boolean;
	links: number;
	appended: number;
	proposed: number;
	skipped?: string;
} {
	const detail = getProfileDetail(eventProfileId);
	if (!detail?.profile) return { ok: false, links: 0, appended: 0, proposed: 0, skipped: 'not_found' };
	const p = detail.profile;
	if (p.profileType !== 'historic_event') {
		return { ok: false, links: 0, appended: 0, proposed: 0, skipped: 'not_historic_event' };
	}

	const articleBody = `${p.name}\n${(p.summary || '').split(/\n##\s+(?:Local Wikipedia cross-check|Source articles)\b/i)[0] || ''}`;
	const meta = (p.metadata || {}) as { sourceUrl?: string; corpora?: string[] };
	const sourceUrl =
		detail.identifiers.find((i) => i.scheme === 'url')?.value ||
		(typeof meta.sourceUrl === 'string' ? meta.sourceUrl : null);

	let appended = 0;
	let proposed = 0;
	let links = 0;

	const evidence: MilestoneEvidence = {
		title: p.name.slice(0, 400),
		summary: articleBody.replace(/\s+/g, ' ').trim().slice(0, 2000),
		eventDate: p.startDate,
		dateLabel: p.startDate,
		sourceCorpus:
			(Array.isArray(meta.corpora) && meta.corpora[0] ? String(meta.corpora[0]) : null) ||
			'historic-event-fanout',
		sourceUrl,
		evidenceText: articleBody.slice(0, 8000),
		historicEventProfileId: p.id,
	};

	const notable = loadNotableProfilesForMatching(2500);
	const matches = resolveCandidateProfiles(
		[evidence.title, evidence.summary || '', evidence.evidenceText || ''].join('\n'),
		notable,
	);
	for (const m of matches.slice(0, 12)) {
		const d = ingestMatchedMilestone(evidence, m);
		if (d.action === 'appended') appended += 1;
		else if (d.action === 'proposed') proposed += 1;
	}

	if (articleBody.trim().length >= 30) {
		const GENERIC_SKIP = new Set([
			'united states',
			'united kingdom',
			'european union',
			'new york',
			'los angeles',
			'white house',
			'supreme court',
			'government',
			'company',
			'companies',
			'president',
		]);
		const candNorms = new Set<string>();
		const phraseRe =
			/\b[A-Z][A-Za-z0-9&.'’-]*(?:\s+(?:of|for|the|and|&|in|on|de|la|del|van|von|[A-Z][A-Za-z0-9&.'’-]*)){0,6}\b/g;
		let pm: RegExpExecArray | null;
		while ((pm = phraseRe.exec(articleBody)) !== null) {
			const rawPhrase = pm[0].trim();
			const words = rawPhrase.split(/\s+/).filter(Boolean);
			const maxLen = Math.min(words.length, 6);
			for (let start = 0; start < words.length; start += 1) {
				if (!/^[A-Z]/.test(words[start]!)) continue;
				for (let len = 1; len <= maxLen - start; len += 1) {
					const slice = words
						.slice(start, start + len)
						.join(' ')
						.replace(/[.,;:!?]+$/, '')
						.trim();
					if (len === 1 && slice.length < 6) continue;
					if (slice.length < 5) continue;
					const norm = normalizeText(slice);
					if (!norm || norm.length < 5 || GENERIC_SKIP.has(norm)) continue;
					candNorms.add(norm);
				}
			}
		}
		if (candNorms.size > 0) {
			const db = getProfilesDb();
			const normArr = [...candNorms].slice(0, 260);
			const placeholders = normArr.map(() => '?').join(',');
			const matched = new Map<
				string,
				{ id: string; name: string; profileType: string; matchedTerm: string }
			>();
			const byName = db
				.prepare(
					`SELECT id, name, profile_type, normalized_name
           FROM profiles
           WHERE id != ? AND status IN ('active','pinned')
             AND profile_type IN ('firm','government','nonprofit','education','medical_hospital','person')
             AND normalized_name IN (${placeholders})
           LIMIT 40`,
				)
				.all(p.id, ...normArr) as Array<{
				id: string;
				name: string;
				profile_type: string;
				normalized_name: string;
			}>;
			for (const r of byName) {
				if (!matched.has(r.id)) {
					matched.set(r.id, {
						id: r.id,
						name: r.name,
						profileType: r.profile_type,
						matchedTerm: r.name,
					});
				}
			}
			const byAlias = db
				.prepare(
					`SELECT p.id, p.name, p.profile_type, pa.alias
           FROM profile_aliases pa
           JOIN profiles p ON p.id = pa.profile_id
           WHERE p.id != ? AND p.status IN ('active','pinned')
             AND p.profile_type IN ('firm','government','nonprofit','education','medical_hospital','person')
             AND pa.alias_kind IN ('name','other_name','former_name','legal_name')
             AND pa.normalized_alias IN (${placeholders})
           LIMIT 40`,
				)
				.all(p.id, ...normArr) as Array<{ id: string; name: string; profile_type: string; alias: string }>;
			for (const r of byAlias) {
				if (!matched.has(r.id)) {
					matched.set(r.id, {
						id: r.id,
						name: r.name,
						profileType: r.profile_type,
						matchedTerm: r.alias,
					});
				}
			}

			for (const hit of matched.values()) {
				const esc = hit.matchedTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const wb = new RegExp(`(?:^|[^A-Za-z0-9])${esc}(?:[^A-Za-z0-9]|$)`);
				if (!wb.test(articleBody)) continue;
				upsertProfileLink({
					fromProfileId: hit.id,
					toProfileId: p.id,
					relationType: 'mentioned_in',
					roleLabel: `Named in article (${hit.profileType.replace(/_/g, ' ')})`,
					startDate: p.startDate,
					status: 'observed',
					confidence: 0.9,
					angle: 'corporate',
					sourceCorpus: 'historic-event-fanout',
					evidenceNote: `Matched "${hit.matchedTerm}" in ${p.name}`,
					dedupeHint: `event-fanout|${p.id}`,
				});
				links += 1;
				const result = appendMilestoneToProfile(
					hit.id,
					{
						title: p.name.slice(0, 180),
						summary: articleBody.replace(/\s+/g, ' ').trim().slice(0, 420),
						eventDate: p.startDate,
						dateLabel: p.startDate,
						sourceCorpus: 'historic-event-fanout',
						sourceUrl,
						historicEventProfileId: p.id,
					},
					{ matchSignals: [`name:${hit.matchedTerm}`], linkHistoricEvent: true },
				);
				if (result.ok && !result.skipped) appended += 1;
			}
		}
	}

	return { ok: true, links, appended, proposed };
}
