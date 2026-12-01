/**
 * Field-level provenance for profile metadata merges and timeline dedupe hits.
 * Losing scalar values are retained under metadata.fieldSources[key].alternates
 * instead of being silently dropped.
 */

import type { DatePrecision } from '@/lib/research/profiles/types';

export type FieldSourceAlternate = {
	value: unknown;
	corpus?: string | null;
	sourceRecordId?: string | null;
	updatedAt: string;
	priority?: number;
	fromProfileId?: string | null;
};

export type FieldSourceEntry = {
	value: unknown;
	corpus?: string | null;
	sourceRecordId?: string | null;
	updatedAt: string;
	priority?: number;
	fromProfileId?: string | null;
	alternates?: FieldSourceAlternate[];
};

/** Keys that union as string arrays on merge. */
export const METADATA_ARRAY_UNION_KEYS = new Set([
	'corpora',
	'categoryTags',
	'identifyingKeywords',
	'wikipediaCategories',
	'sourceUrls',
	'sourceRecordIds',
	'alternateSourceRecordIds',
]);

/** Keys managed by the merge helper itself — never treat as user scalars. */
const INTERNAL_META_KEYS = new Set(['fieldSources']);

/** Tracking / syndication query params stripped before URL identity. */
const TRACKING_QUERY_RE =
	/^(utm_|fbclid|gclid|mc_|at_|icid$|ref$|referrer$|source$|campaign$|cmpid$|ncid$|sr_share$|share$|smid$|sref$|ocid$|ns_mchannel$|ns_campaign$|ns_source$|ns_linkname$)/i;

/** Corpus authority for non-manual scalar collisions (higher wins). */
export function corpusPriority(corpus?: string | null): number {
	const c = String(corpus || '')
		.trim()
		.toLowerCase();
	if (!c) return 30;
	if (c === 'manual' || c.startsWith('manual:') || c === 'user') return 100;
	if (c.includes('finra') || c.includes('brokercheck') || c.includes('visualizer')) return 90;
	if (c.includes('wikipedia') || c.includes('kiwix') || c.includes('wikidata')) return 70;
	if (c.includes('propublica') || c.includes('nominatim') || c.includes('free-org') || c.includes('irs'))
		return 60;
	if (c.includes('knowledge') || c.includes('research-drive') || c.includes('bryan')) return 50;
	if (c.includes('news_rss') || c.startsWith('news_rss:')) return 40;
	return 30;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function valuesEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a == null || b == null) return a == null && b == null;
	if (typeof a === 'object' || typeof b === 'object') {
		try {
			return JSON.stringify(a) === JSON.stringify(b);
		} catch {
			return false;
		}
	}
	return String(a) === String(b);
}

function isEmptyScalar(v: unknown): boolean {
	if (v == null) return true;
	if (typeof v === 'string') return !v.trim();
	if (Array.isArray(v)) return v.length === 0;
	if (typeof v === 'object') return Object.keys(v as object).length === 0;
	return false;
}

/** Higher = more complete / useful for the key. */
export function scalarCompleteness(key: string, value: unknown): number {
	if (isEmptyScalar(value)) return 0;
	if (typeof value === 'string') {
		const s = value.trim();
		let score = Math.min(s.length, 500);
		if (/url|website|homepage|link/i.test(key)) {
			try {
				const u = new URL(s.includes('://') ? s : `https://${s}`);
				if (![...u.searchParams.keys()].some((k) => TRACKING_QUERY_RE.test(k))) score += 50;
				if (u.protocol === 'https:') score += 10;
			} catch {
				/* ignore */
			}
		}
		if (/date|ingestedat|updatedat|enrichedat/i.test(key) && /^\d{4}(-\d{2}(-\d{2})?)?/.test(s)) {
			score += s.length >= 10 ? 30 : s.length >= 7 ? 15 : 5;
		}
		return score;
	}
	if (typeof value === 'number' || typeof value === 'boolean') return 10;
	if (Array.isArray(value)) return value.length * 5;
	return 5;
}

/**
 * Canonicalize a URL for identity / slug hashing:
 * lowercase host, strip hash, strip tracking query params, strip trailing slash.
 */
export function canonicalizeUrl(raw: string): string {
	let s = String(raw || '').trim();
	if (!s) return '';
	// Undo common feed HTML / double-encoding so tracking keys are visible to URLSearchParams.
	s = s
		.replace(/&amp;/gi, '&')
		.replace(/amp%3B/gi, '')
		.replace(/%26amp%3B/gi, '&')
		.replace(/[?&]amp;/gi, (m) => (m.startsWith('?') ? '?' : '&'));
	try {
		const withProto = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
		const url = new URL(withProto);
		url.hash = '';
		const host = url.hostname.toLowerCase().replace(/^www\./, '');
		url.hostname = host;
		for (const k of [...url.searchParams.keys()]) {
			const key = k.replace(/^amp;?/i, '');
			if (TRACKING_QUERY_RE.test(k) || TRACKING_QUERY_RE.test(key)) {
				url.searchParams.delete(k);
			}
		}
		// Drop empty search
		const q = url.searchParams.toString();
		url.search = q ? `?${q}` : '';
		let out = url.toString();
		// Prefer no trailing slash on path (keep root /)
		if (url.pathname.length > 1 && out.endsWith('/')) out = out.replace(/\/$/, '');
		return out;
	} catch {
		return s.replace(/\/+$/, '');
	}
}

/** Host-stripped form used by profile_identifiers url dedupe. */
export function normalizeUrlForDedupe(raw: string): string {
	const canon = canonicalizeUrl(raw);
	return canon
		.replace(/^https?:\/\//i, '')
		.replace(/^www\./i, '')
		.replace(/\/+$/, '')
		.toLowerCase();
}

/** Light stopword set for cross-feed story clustering (grouping only — never hard-drop). */
const STORY_STOPWORDS = new Set([
	'a',
	'an',
	'the',
	'and',
	'or',
	'of',
	'to',
	'in',
	'on',
	'for',
	'with',
	'as',
	'at',
	'by',
	'from',
	'is',
	'are',
	'was',
	'were',
	'be',
	'been',
	'being',
	'that',
	'this',
	'these',
	'those',
	'it',
	'its',
	'into',
	'over',
	'after',
	'before',
	'about',
	'vs',
	'via',
	'new',
	'says',
	'say',
	'report',
	'reports',
	'update',
]);

/** Secondary cross-feed story key: stopword-stripped title tokens + date bucket. */
export function storyClusterKey(title: string, eventDate?: string | null): string {
	const rawDate = String(eventDate || '')
		.trim()
		.replace(/[^\d-]/g, '');
	// Bucket to YYYY-MM-DD when present, else YYYY-MM / YYYY / nodate
	const dateBucket =
		rawDate.length >= 10 ? rawDate.slice(0, 10)
		: rawDate.length >= 7 ? rawDate.slice(0, 7)
		: rawDate.length >= 4 ? rawDate.slice(0, 4)
		: 'nodate';
	const tokens = String(title || '')
		.toLowerCase()
		.replace(/['']/g, '')
		.replace(/(\d)\.(\d)/g, '$1 $2') // 5.0 → 5 0 so magnitude numbers stay
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter((t) => (t.length > 1 || /^\d+$/.test(t)) && !STORY_STOPWORDS.has(t));
	const normTitle = tokens.slice(0, 16).join(' ').slice(0, 120);
	return `${dateBucket}|${normTitle || 'untitled'}`;
}

function readExistingFieldSources(meta: Record<string, unknown>): Record<string, FieldSourceEntry> {
	const raw = meta.fieldSources;
	if (!isPlainObject(raw)) return {};
	const out: Record<string, FieldSourceEntry> = {};
	for (const [k, v] of Object.entries(raw)) {
		if (!isPlainObject(v) || !('value' in v)) continue;
		out[k] = {
			value: v.value,
			corpus: v.corpus != null ? String(v.corpus) : null,
			sourceRecordId: v.sourceRecordId != null ? String(v.sourceRecordId) : null,
			updatedAt: String(v.updatedAt || ''),
			priority: typeof v.priority === 'number' ? v.priority : undefined,
			fromProfileId: v.fromProfileId != null ? String(v.fromProfileId) : null,
			alternates: Array.isArray(v.alternates)
				? (v.alternates as FieldSourceAlternate[]).filter((a) => a && 'value' in a)
				: undefined,
		};
	}
	return out;
}

function unionStringArrays(a: unknown, b: unknown): string[] {
	const left = Array.isArray(a) ? a.map(String) : a != null && a !== '' ? [String(a)] : [];
	const right = Array.isArray(b) ? b.map(String) : b != null && b !== '' ? [String(b)] : [];
	return [...new Set([...left, ...right].map((s) => s.trim()).filter(Boolean))];
}

function pickScalarWinner(
	key: string,
	keepVal: unknown,
	mergeVal: unknown,
	opts: {
		preferKeep: boolean;
		keepCorpus?: string | null;
		mergeCorpus?: string | null;
		keepEntry?: FieldSourceEntry | null;
		mergeEntry?: FieldSourceEntry | null;
	},
): { winner: 'keep' | 'merge'; value: unknown } {
	const keepEmpty = isEmptyScalar(keepVal);
	const mergeEmpty = isEmptyScalar(mergeVal);
	if (keepEmpty && !mergeEmpty) return { winner: 'merge', value: mergeVal };
	if (mergeEmpty && !keepEmpty) return { winner: 'keep', value: keepVal };
	if (keepEmpty && mergeEmpty) return { winner: 'keep', value: keepVal };
	if (valuesEqual(keepVal, mergeVal)) return { winner: 'keep', value: keepVal };

	if (opts.preferKeep) return { winner: 'keep', value: keepVal };

	const keepPri =
		opts.keepEntry?.priority ??
		corpusPriority(opts.keepEntry?.corpus ?? opts.keepCorpus);
	const mergePri =
		opts.mergeEntry?.priority ??
		corpusPriority(opts.mergeEntry?.corpus ?? opts.mergeCorpus);
	if (mergePri > keepPri) return { winner: 'merge', value: mergeVal };
	if (keepPri > mergePri) return { winner: 'keep', value: keepVal };

	const keepComp = scalarCompleteness(key, keepVal);
	const mergeComp = scalarCompleteness(key, mergeVal);
	if (mergeComp > keepComp) return { winner: 'merge', value: mergeVal };
	return { winner: 'keep', value: keepVal };
}

function pushAlternate(
	entry: FieldSourceEntry,
	alt: FieldSourceAlternate,
	maxAlternates = 8,
): FieldSourceEntry {
	const list = [...(entry.alternates || [])];
	const dup = list.some((a) => valuesEqual(a.value, alt.value));
	if (!dup && !valuesEqual(entry.value, alt.value)) {
		list.unshift(alt);
	}
	return { ...entry, alternates: list.slice(0, maxAlternates) };
}

/**
 * Fold two prior fieldSources entries (e.g. equal current values from different merges).
 * Prefer keep-side as the primary entry; absorb merge-side alternates and differing values.
 */
function foldFieldSourceEntries(
	keepEntry: FieldSourceEntry | undefined,
	mergeEntry: FieldSourceEntry | undefined,
	now: string,
	explicitValue?: unknown,
): FieldSourceEntry | undefined {
	if (!keepEntry && !mergeEntry) return undefined;
	if (keepEntry && !mergeEntry) return keepEntry;
	if (!keepEntry && mergeEntry) return mergeEntry;

	const keep = keepEntry!;
	const merge = mergeEntry!;
	const value =
		explicitValue !== undefined ? explicitValue
		: !isEmptyScalar(keep.value) ? keep.value
		: merge.value;

	let entry: FieldSourceEntry = {
		value,
		corpus: keep.corpus ?? merge.corpus ?? null,
		sourceRecordId: keep.sourceRecordId ?? merge.sourceRecordId ?? null,
		updatedAt: keep.updatedAt || merge.updatedAt || now,
		priority: keep.priority ?? merge.priority,
		fromProfileId: keep.fromProfileId ?? merge.fromProfileId ?? null,
		alternates: keep.alternates ? [...keep.alternates] : undefined,
	};

	if (!valuesEqual(merge.value, value) && !isEmptyScalar(merge.value)) {
		entry = pushAlternate(entry, {
			value: merge.value,
			corpus: merge.corpus,
			sourceRecordId: merge.sourceRecordId,
			updatedAt: merge.updatedAt || now,
			priority: merge.priority,
			fromProfileId: merge.fromProfileId,
		});
	}
	if (merge.alternates?.length) {
		for (const a of merge.alternates) entry = pushAlternate(entry, a);
	}
	return entry;
}

export type MergeMetadataOptions = {
	/** When true, non-empty keep scalars win regardless of corpus priority. */
	preferKeep?: boolean;
	/** When 'incoming', treat `merge` as the intentional patch (updateProfileFields / upsert). */
	prefer?: 'keep' | 'incoming';
	keepCorpus?: string | null;
	mergeCorpus?: string | null;
	keepProfileId?: string | null;
	mergeProfileId?: string | null;
	keepSourceRecordId?: string | null;
	mergeSourceRecordId?: string | null;
	now?: string;
};

/**
 * Merge two metadata objects with per-scalar provenance.
 * Array-union keys are combined; scalar collisions keep a winner and stash the loser in fieldSources.
 */
export function mergeMetadataWithProvenance(
	keepMeta: Record<string, unknown>,
	mergeMeta: Record<string, unknown>,
	opts: MergeMetadataOptions = {},
): Record<string, unknown> {
	const now = opts.now || new Date().toISOString();
	/** 'keep' | 'incoming' | 'ranked' (corpus priority + completeness). */
	const mode: 'keep' | 'incoming' | 'ranked' =
		opts.prefer === 'incoming'
			? 'incoming'
			: opts.prefer === 'keep' || opts.preferKeep === true
				? 'keep'
				: 'ranked';
	const preferKeep = mode === 'keep';
	const keepFS = readExistingFieldSources(keepMeta);
	const mergeFS = readExistingFieldSources(mergeMeta);
	const nextFS: Record<string, FieldSourceEntry> = { ...keepFS };

	const keys = new Set([
		...Object.keys(keepMeta),
		...Object.keys(mergeMeta),
		...Object.keys(keepFS),
		...Object.keys(mergeFS),
	]);

	const out: Record<string, unknown> = {};

	for (const key of keys) {
		if (INTERNAL_META_KEYS.has(key)) continue;

		const keepVal = keepMeta[key];
		const mergeVal = mergeMeta[key];
		const hasKeep = key in keepMeta;
		const hasMerge = key in mergeMeta;

		if (METADATA_ARRAY_UNION_KEYS.has(key)) {
			const united = unionStringArrays(keepVal, mergeVal);
			if (united.length) out[key] = united;
			continue;
		}

		if (!hasKeep && !hasMerge) {
			// fieldSources-only key from prior merges — fold both sides' provenance
			const foldedOnly = foldFieldSourceEntries(keepFS[key], mergeFS[key], now);
			if (foldedOnly) {
				nextFS[key] = foldedOnly;
				if (!isEmptyScalar(foldedOnly.value)) out[key] = foldedOnly.value;
			}
			continue;
		}
		if (hasKeep && !hasMerge) {
			out[key] = keepVal;
			if (keepFS[key]) nextFS[key] = keepFS[key];
			continue;
		}
		if (!hasKeep && hasMerge) {
			out[key] = mergeVal;
			const entry: FieldSourceEntry = {
				value: mergeVal,
				corpus: mergeFS[key]?.corpus ?? opts.mergeCorpus ?? null,
				sourceRecordId: mergeFS[key]?.sourceRecordId ?? opts.mergeSourceRecordId ?? null,
				updatedAt: now,
				priority: mergeFS[key]?.priority ?? corpusPriority(opts.mergeCorpus),
				fromProfileId: opts.mergeProfileId ?? null,
				alternates: mergeFS[key]?.alternates,
			};
			// Preserve keep-side alternates if any orphaned FS entry existed
			nextFS[key] = keepFS[key]
				? foldFieldSourceEntries(keepFS[key], entry, now) || entry
				: entry;
			continue;
		}

		// Both sides present
		if (valuesEqual(keepVal, mergeVal)) {
			out[key] = keepVal;
			const folded = foldFieldSourceEntries(keepFS[key], mergeFS[key], now, keepVal);
			if (folded) nextFS[key] = folded;
			else if (keepFS[key]) nextFS[key] = keepFS[key];
			continue;
		}

		let pick: { winner: 'keep' | 'merge'; value: unknown };
		if (mode === 'incoming') {
			pick = { winner: 'merge', value: mergeVal };
		} else {
			pick = pickScalarWinner(key, keepVal, mergeVal, {
				preferKeep,
				keepCorpus: opts.keepCorpus,
				mergeCorpus: opts.mergeCorpus,
				keepEntry: keepFS[key],
				mergeEntry: mergeFS[key],
			});
		}
		out[key] = pick.value;

		const winnerIsKeep = pick.winner === 'keep';
		const winnerEntry: FieldSourceEntry = {
			value: pick.value,
			corpus: winnerIsKeep
				? (keepFS[key]?.corpus ?? opts.keepCorpus ?? null)
				: (mergeFS[key]?.corpus ?? opts.mergeCorpus ?? null),
			sourceRecordId: winnerIsKeep
				? (keepFS[key]?.sourceRecordId ?? opts.keepSourceRecordId ?? null)
				: (mergeFS[key]?.sourceRecordId ?? opts.mergeSourceRecordId ?? null),
			updatedAt: now,
			priority: winnerIsKeep
				? (keepFS[key]?.priority ?? corpusPriority(opts.keepCorpus))
				: (mergeFS[key]?.priority ?? corpusPriority(opts.mergeCorpus)),
			fromProfileId: winnerIsKeep ? opts.keepProfileId ?? null : opts.mergeProfileId ?? null,
			alternates: winnerIsKeep ? keepFS[key]?.alternates : mergeFS[key]?.alternates,
		};
		const loserAlt: FieldSourceAlternate = {
			value: winnerIsKeep ? mergeVal : keepVal,
			corpus: winnerIsKeep
				? (mergeFS[key]?.corpus ?? opts.mergeCorpus ?? null)
				: (keepFS[key]?.corpus ?? opts.keepCorpus ?? null),
			sourceRecordId: winnerIsKeep
				? (mergeFS[key]?.sourceRecordId ?? opts.mergeSourceRecordId ?? null)
				: (keepFS[key]?.sourceRecordId ?? opts.keepSourceRecordId ?? null),
			updatedAt: now,
			priority: winnerIsKeep
				? (mergeFS[key]?.priority ?? corpusPriority(opts.mergeCorpus))
				: (keepFS[key]?.priority ?? corpusPriority(opts.keepCorpus)),
			fromProfileId: winnerIsKeep ? opts.mergeProfileId ?? null : opts.keepProfileId ?? null,
		};
		nextFS[key] = pushAlternate(winnerEntry, loserAlt);
		// Also fold the loser's prior alternates
		const loserAlts = winnerIsKeep ? mergeFS[key]?.alternates : keepFS[key]?.alternates;
		if (loserAlts?.length) {
			for (const a of loserAlts) nextFS[key] = pushAlternate(nextFS[key], a);
		}
	}

	if (Object.keys(nextFS).length) out.fieldSources = nextFS;
	return out;
}

/**
 * Shallow-merge timeline metadata_json on dedupe_key conflict.
 * Unions multi-value provenance lists; keeps longer strings; records scalar conflicts under alternates.
 */
export function mergeTimelineMetadata(
	existing: Record<string, unknown>,
	incoming: Record<string, unknown>,
	opts: {
		existingSourceRecordId?: string | null;
		incomingSourceRecordId?: string | null;
		incomingCorpus?: string | null;
		now?: string;
	} = {},
): Record<string, unknown> {
	const now = opts.now || new Date().toISOString();
	const listKeys = new Set([
		'sourceUrls',
		'sourceRecordIds',
		'alternateSourceRecordIds',
		'corpora',
		'sourceKinds',
	]);

	const out: Record<string, unknown> = { ...existing };
	const alternates: Record<string, unknown[]> = isPlainObject(existing.alternates)
		? { ...(existing.alternates as Record<string, unknown[]>) }
		: {};

	for (const [key, incVal] of Object.entries(incoming || {})) {
		if (key === 'alternates' || key === 'fieldSources') continue;
		const curVal = out[key];

		if (listKeys.has(key) || (Array.isArray(curVal) && Array.isArray(incVal))) {
			out[key] = unionStringArrays(curVal, incVal);
			continue;
		}

		if (isEmptyScalar(curVal) && !isEmptyScalar(incVal)) {
			out[key] = incVal;
			continue;
		}
		if (isEmptyScalar(incVal)) continue;
		if (valuesEqual(curVal, incVal)) continue;

		if (typeof curVal === 'string' && typeof incVal === 'string') {
			// Prefer longer non-tracking URL / richer label
			const preferInc =
				scalarCompleteness(key, incVal) > scalarCompleteness(key, curVal);
			if (preferInc) {
				const prev = alternates[key] || [];
				prev.push(curVal);
				alternates[key] = prev.slice(-8);
				out[key] = incVal;
			} else {
				const prev = alternates[key] || [];
				prev.push(incVal);
				alternates[key] = prev.slice(-8);
			}
			continue;
		}

		const prev = alternates[key] || [];
		prev.push(incVal);
		alternates[key] = prev.slice(-8);
	}

	// Multi-source provenance lists
	const recordIds = unionStringArrays(
		out.sourceRecordIds,
		[
			opts.existingSourceRecordId,
			opts.incomingSourceRecordId,
			out.sourceRecordId,
			incoming.sourceRecordId,
		].filter(Boolean),
	);
	if (recordIds.length) out.sourceRecordIds = recordIds;

	const urls = unionStringArrays(out.sourceUrls, [
		out.sourceUrl,
		incoming.sourceUrl,
	]);
	if (urls.length) out.sourceUrls = urls;

	if (opts.incomingCorpus || out.sourceCorpus) {
		out.corpora = unionStringArrays(
			out.corpora,
			[opts.incomingCorpus, out.sourceCorpus].filter(
				(v) => v != null && String(v).trim() && String(v) !== 'undefined',
			),
		);
	}

	if (Object.keys(alternates).length) out.alternates = alternates;
	out.lastDedupeHitAt = now;
	return out;
}

/** Derive profile-level datePrecision for historic_event from start_date shape. */
export function datePrecisionFromStartDate(startDate: string | null | undefined): DatePrecision {
	const s = String(startDate || '').trim();
	if (!s) return 'unknown';

	// BCE / negative years → year precision when digits present
	const bce = s.match(/^(-?\d{1,6})\s*(?:BCE|BC|B\.C\.E\.|B\.C\.)?$/i);
	if (bce && /bce|bc/i.test(s)) return 'year';

	// Partial / sentinel zeros: YYYY-00-00 → year; YYYY-MM-00 → month
	const ymdZero = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (ymdZero) {
		const mm = ymdZero[2];
		const dd = ymdZero[3];
		if (mm === '00') return 'year';
		if (dd === '00') return 'month';
		return 'day';
	}

	const ymZero = s.match(/^(\d{4})-(\d{2})$/);
	if (ymZero) return ymZero[2] === '00' ? 'year' : 'month';

	if (/^\d{4}$/.test(s) || /^-?\d{1,6}$/.test(s)) return 'year';
	return 'unknown';
}

/** Truncate an ISO-ish date string to the given precision for display. */
export function truncateDateToPrecision(
	iso: string | null | undefined,
	precision?: string | null,
): string {
	const s = String(iso || '').trim();
	if (!s) return '';
	const p = String(precision || '').toLowerCase();
	if (p === 'year') return s.slice(0, 4);
	if (p === 'month') return s.length >= 7 ? s.slice(0, 7) : s.slice(0, 4);
	return s;
}
