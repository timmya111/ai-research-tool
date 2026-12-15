/**
 * Pin land-deed (and other) timeline entries into Overview ## Timeline.
 *
 * - Manual: user pins from Timeline tab → summary bullet + metadata.summaryPinned
 * - Auto: counterparty name exact-matches a "strong" profile → same path
 *
 * Strong profile = non-trivial summary (≥ ~few paragraphs) AND
 * (at least one identifier OR an ownership link).
 */
import { getProfilesDb } from '@/lib/research/profiles/db';
import { normalizeText } from '@/lib/research/profiles/normalize';
import {
	appendOverviewTimelineBullet,
	parseTimelineDateLabel,
	reorderSummaryTimelineNewestFirst,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import { getProfile, updateProfileFields } from '@/lib/research/profiles/store';

const MIN_STRONG_SUMMARY_CHARS = 600;
const DEED_GENERIC_SKIP = new Set(
	[
		'public',
		'usa',
		'united states',
		'united states of america',
		'unknown',
		'none',
		'state',
		'county',
		'city',
		'trust',
		'bank',
		'grantor',
		'grantee',
		'et al',
		'et ux',
		'et vir',
		'the public',
		'various',
		'self',
		'owner',
		'estate',
		'heirs',
		'state of oklahoma',
		'oklahoma',
		// Bare acronym only — full "farm service agency" may match government:farm-service-agency-fsa.
		'fsa',
		'investment company',
		'investment companies',
		'holding company',
		'financial corporation',
		'national association',
		'limited partnership',
		'limited liability company',
	].map((s) => normalizeText(s)),
);

export type StrongProfileHit = {
	id: string;
	slug: string;
	name: string;
	profileType: string;
};

export type PinTimelineToSummaryResult = {
	ok: boolean;
	changed: boolean;
	reason?: string;
	summaryPinned?: boolean;
	claim?: string;
	matchedProfile?: StrongProfileHit | null;
};

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
	try {
		return JSON.parse(String(raw || '')) as T;
	} catch {
		return fallback;
	}
}

function stripMd(s: string): string {
	return String(s || '')
		.replace(/\*\*/g, '')
		.replace(/__/g, '')
		.replace(/`+/g, '')
		.trim();
}

/** Split OKCR party blobs into candidate name segments (no sliding partial pairs). */
export function splitDeedPartySegments(raw: string): string[] {
	const s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s || s === '—') return [];
	const parts: string[] = [];
	for (const chunk of s.split(/\s*;\s*/)) {
		const c = chunk.trim();
		if (!c) continue;
		if (/,/.test(c) && !/\b(?:LLC|INC|TRUST|BANK|CORP)\b/i.test(c)) {
			parts.push(c);
			continue;
		}
		parts.push(c);
		const toks = c.split(/\s+/).filter(Boolean);
		const isOrg = /\b(?:LLC|INC|TRUST|BANK|CORP|COMPANY|CORPORATION|LP|LLP|PLLC|NA|ASSOCIATION|SOCIETY|AGENCY)\b/i.test(c);
		// Person-style LAST FIRST [MI] LAST FIRST… — emit each person, never mid-phrase pairs.
		if (!isOrg && /^[A-Z0-9 .'\-/&]+$/.test(c) && toks.length >= 2) {
			let i = 0;
			while (i + 1 < toks.length) {
				const person = [toks[i]!, toks[i + 1]!];
				let j = i + 2;
				if (j < toks.length && (toks[j]!.length <= 2 || /^(JR|SR|II|III|IV|V)\.?$/i.test(toks[j]!))) {
					person.push(toks[j]!);
					j += 1;
				}
				parts.push(person.join(' '));
				i = j;
			}
		}
	}
	return [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
}

export function extractDeedSides(summary: string): { grantor: string; grantee: string } {
	const body = String(summary || '');
	let grantor = '';
	let grantee = '';
	const arrow = body.match(/Grantor:\s*(.+?)\s*→\s*Grantee:\s*(.+)/i);
	if (arrow) {
		grantor = arrow[1]!.trim();
		grantee = arrow[2]!.split(/\n/)[0]!.trim();
		return { grantor, grantee };
	}
	const mg = body.match(/^Grantor:\s*(.+)$/im);
	const mr = body.match(/^Grantee:\s*(.+)$/im);
	if (mg) grantor = mg[1]!.trim();
	if (mr) grantee = mr[1]!.trim();
	return { grantor, grantee };
}

function partyKeysForMatch(raw: string): string[] {
	const keys: string[] = [];
	const push = (seg: string, opts?: { allowShort?: boolean }) => {
		const n = normalizeText(seg);
		if (!n || n.length < 5) return;
		if (DEED_GENERIC_SKIP.has(n)) return;
		if (/\bcounty\b/.test(n) || /\bdist(?:rict)?\s+court\b/.test(n)) return;
		const toks = n.split(/\s+/);
		if (toks.length < 2 && n.length < 10) return;
		// Reject bare 2-token fragments that are only "capital one"/"first national" style
		// unless the whole raw party equals that fragment.
		if (!opts?.allowShort && toks.length === 2 && n.length < 14) {
			const whole = normalizeText(raw);
			if (whole !== n) return;
		}
		keys.push(n);
		if (seg.includes(',')) {
			const [a, b] = seg.split(',', 2);
			const inv = normalizeText(`${a} ${b}`);
			if (inv && inv.length >= 5 && !DEED_GENERIC_SKIP.has(inv)) keys.push(inv);
		}
	};

	const whole = String(raw || '').trim();
	if (whole) push(whole, { allowShort: true });
	for (const seg of splitDeedPartySegments(raw)) {
		// Prefer full segments; person splits must be 2–4 tokens and not a county/court.
		const toks = seg.split(/\s+/).filter(Boolean);
		if (toks.length >= 2 && toks.length <= 4) push(seg);
		else if (toks.length > 4) push(seg, { allowShort: true });
	}
	return [...new Set(keys)];
}

export function isStrongProfileRow(row: {
	summaryLen: number;
	hasIdentifier: number | boolean;
	hasOwnershipLink: number | boolean;
}): boolean {
	if (Number(row.summaryLen || 0) < MIN_STRONG_SUMMARY_CHARS) return false;
	return Boolean(row.hasIdentifier) || Boolean(row.hasOwnershipLink);
}

/** Build normalizeText(name|alias) → strong profile map (multi-hit keys omitted). */
export function buildStrongProfileNameIndex(opts?: { limit?: number }): Map<string, StrongProfileHit> {
	const db = getProfilesDb();
	// Prefer identifier-anchored profiles (fast join) then ownership-linked ones.
	const limit = Math.max(1_000, Math.min(120_000, opts?.limit ?? 40_000));
	const withIds = db
		.prepare(
			`
      SELECT DISTINCT p.id, p.slug, p.name, p.profile_type AS profileType,
             length(COALESCE(p.summary, '')) AS summaryLen
      FROM profiles p
      JOIN profile_identifiers pi ON pi.profile_id = p.id
      WHERE p.profile_type IN ('person','firm','organization','government','structure')
        AND length(COALESCE(p.summary, '')) >= ?
      LIMIT ?
    `,
		)
		.all(MIN_STRONG_SUMMARY_CHARS, limit) as Array<{
		id: string;
		slug: string;
		name: string;
		profileType: string;
		summaryLen: number;
	}>;

	const withOwn = db
		.prepare(
			`
      SELECT DISTINCT p.id, p.slug, p.name, p.profile_type AS profileType,
             length(COALESCE(p.summary, '')) AS summaryLen
      FROM profiles p
      JOIN profile_links pl
        ON (pl.from_profile_id = p.id OR pl.to_profile_id = p.id)
       AND lower(pl.relation_type) IN ('owned_by','owns','subsidiary_of','parent_of','controlling_person')
      WHERE p.profile_type IN ('person','firm','organization','government','structure')
        AND length(COALESCE(p.summary, '')) >= ?
      LIMIT ?
    `,
		)
		.all(MIN_STRONG_SUMMARY_CHARS, Math.min(20_000, limit)) as Array<{
		id: string;
		slug: string;
		name: string;
		profileType: string;
		summaryLen: number;
	}>;

	const byId = new Map<string, (typeof withIds)[number]>();
	for (const r of [...withIds, ...withOwn]) {
		if (!byId.has(r.id)) byId.set(r.id, r);
	}
	const strong = [...byId.values()];
	const collisions = new Set<string>();
	const index = new Map<string, StrongProfileHit>();

	const addKey = (key: string, hit: StrongProfileHit) => {
		if (!key || key.length < 5 || DEED_GENERIC_SKIP.has(key)) return;
		if (collisions.has(key)) return;
		const prev = index.get(key);
		if (prev && prev.id !== hit.id) {
			index.delete(key);
			collisions.add(key);
			return;
		}
		index.set(key, hit);
	};

	for (const r of strong) {
		const hit: StrongProfileHit = {
			id: r.id,
			slug: r.slug,
			name: r.name,
			profileType: r.profileType,
		};
		addKey(normalizeText(r.name), hit);
	}

	const idList = strong.map((r) => r.id);
	const chunk = 500;
	for (let i = 0; i < idList.length; i += chunk) {
		const slice = idList.slice(i, i + chunk);
		const placeholders = slice.map(() => '?').join(',');
		const aliases = db
			.prepare(
				`
        SELECT profile_id AS profileId, alias, normalized_alias AS normalizedAlias
        FROM profile_aliases
        WHERE profile_id IN (${placeholders})
          AND lower(COALESCE(alias_kind, 'name')) IN ('name','other_name','former_name','formerly','aka','legal_name')
      `,
			)
			.all(...slice) as Array<{ profileId: string; alias: string; normalizedAlias: string | null }>;
		for (const a of aliases) {
			const base = byId.get(a.profileId);
			if (!base) continue;
			addKey(String(a.normalizedAlias || '').trim() || normalizeText(a.alias), {
				id: base.id,
				slug: base.slug,
				name: base.name,
				profileType: base.profileType,
			});
		}
	}

	return index;
}

function formatPinClaim(input: {
	title: string;
	summary: string;
	eventDate: string | null;
	matchedName?: string | null;
}): { dateLabel: string; claim: string } {
	const metaCounty =
		String(input.title || '').match(/·\s*([^:]+\sCounty)\s*:/i)?.[1]?.trim() ||
		String(input.summary || '').match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+County)\b/)?.[1] ||
		'';
	const docType =
		String(input.summary || '').match(/^Type:\s*(.+)$/im)?.[1]?.trim() ||
		String(input.title || '').match(/:\s*(.+?)\s+I-\d{4}-/i)?.[1]?.trim() ||
		'Filing';
	const instrument =
		String(input.title || '').match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		String(input.summary || '').match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		'';
	const { grantor, grantee } = extractDeedSides(input.summary);
	const parties =
		grantor || grantee ?
			`${grantor || '—'} → ${grantee || '—'}`
		:	stripMd(input.title).slice(0, 160);
	const matchBit = input.matchedName ? ` · matched **${stripMd(input.matchedName)}**` : '';
	const instBit = instrument ? ` (\`${instrument}\`)` : '';
	const countyBit = metaCounty ? `${metaCounty} · ` : '';
	const claim = `${countyBit}${docType}${instBit}${matchBit}: ${parties}`.replace(/\s+/g, ' ').trim().slice(0, 400);

	let dateLabel = input.eventDate || '';
	if (/^\d{4}-\d{2}-\d{2}$/.test(dateLabel)) {
		const [y, m, d] = dateLabel.split('-').map(Number);
		const months = [
			'',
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
		dateLabel = `${months[m!]} ${d}, ${y}`;
	} else if (!dateLabel) {
		dateLabel = 'Undated';
	}
	return { dateLabel, claim };
}

function removeOverviewTimelineBullet(
	summary: string,
	opts: { dateLabel?: string; claim?: string; instrument?: string },
): { summary: string; changed: boolean } {
	const src = String(summary || '');
	const lines = src.split('\n');
	const claimNorm = normalizeText(opts.claim || '');
	const inst = String(opts.instrument || '')
		.trim()
		.toUpperCase();
	const dateNorm = stripMd(opts.dateLabel || '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim();

	let removed = false;
	const next = lines.filter((line) => {
		const m = line.trim().match(/^[-*•]\s+(.+)$/);
		if (!m) return true;
		const body = m[1]!;
		const dated = body.match(/^(?:\*\*)?(.+?)(?:\*\*)?\s*[—–:\-]\s*(.+)$/);
		if (!dated) return true;
		const d = stripMd(dated[1] || '')
			.toLowerCase()
			.replace(/\s+/g, ' ')
			.trim();
		const c = dated[2] || '';
		if (inst && c.toUpperCase().includes(inst) && (!dateNorm || d === dateNorm || d.includes(dateNorm.slice(0, 4)))) {
			removed = true;
			return false;
		}
		if (claimNorm && normalizeText(c).includes(claimNorm.slice(0, 48))) {
			removed = true;
			return false;
		}
		return true;
	});
	if (!removed) return { summary: src, changed: false };
	return { summary: next.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n', changed: true };
}

function loadTimelineEntry(entryId: string) {
	const db = getProfilesDb();
	return db
		.prepare(
			`
      SELECT id, profile_id AS profileId, event_date AS eventDate, title, summary,
             angle, metadata_json AS metadataJson, dedupe_key AS dedupeKey,
             source_corpus AS sourceCorpus, source_record_id AS sourceRecordId
      FROM timeline_entries WHERE id = ?
    `,
		)
		.get(entryId) as
		| {
				id: string;
				profileId: string;
				eventDate: string | null;
				title: string;
				summary: string;
				angle: string;
				metadataJson: string;
				dedupeKey: string;
				sourceCorpus: string;
				sourceRecordId: string | null;
		  }
		| undefined;
}

function writeEntryMetadata(entryId: string, meta: Record<string, unknown>) {
	const db = getProfilesDb();
	db.prepare(`UPDATE timeline_entries SET metadata_json = ? WHERE id = ?`).run(JSON.stringify(meta), entryId);
}

/** Replace ## Land Deeds bulk list with a short Timeline-tab pointer. */
export function replaceLandDeedsWithTimelinePointer(
	summary: string,
	opts: { instrumentCount?: number; countyCount?: number } = {},
): { summary: string; changed: boolean } {
	const countBit =
		opts.instrumentCount != null ?
			`${opts.instrumentCount.toLocaleString()} instruments${opts.countyCount != null ? ` across ${opts.countyCount} counties` : ''}`
		:	'county recorder filings';
	const md = [
		'## Land Deeds',
		'',
		`Oklahoma county recorder filings (${countBit}, via OKCountyRecords) live on the **Timeline** tab.`,
		`Pin any filing from Timeline to add it here under ## Timeline. Filings whose grantor/grantee match a strong existing profile are promoted automatically.`,
		'',
	].join('\n');

	const prev = String(summary || '');
	if (/^##\s+Land Deeds\b/im.test(prev)) {
		const next = prev.replace(/^##\s+Land Deeds\b[\s\S]*?(?=^##\s+|\Z)/im, md + '\n');
		return { summary: next.trim() + '\n', changed: next.trim() !== prev.trim() };
	}
	if (/^##\s+Timeline\b/im.test(prev)) {
		const next = prev.replace(/(^##\s+Timeline\b)/im, `${md}\n$1`);
		return { summary: next.trim() + '\n', changed: true };
	}
	return { summary: `${prev.trim()}\n\n${md}`.trim() + '\n', changed: true };
}

export function pinTimelineEntryToSummary(
	profileIdOrSlug: string,
	entryId: string,
	opts: {
		matchedProfile?: StrongProfileHit | null;
		source?: 'manual' | 'strong_profile_match';
		dryRun?: boolean;
	} = {},
): PinTimelineToSummaryResult {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) return { ok: false, changed: false, reason: 'profile_not_found' };
	const entry = loadTimelineEntry(entryId);
	if (!entry) return { ok: false, changed: false, reason: 'entry_not_found' };
	if (entry.profileId !== profile.id) return { ok: false, changed: false, reason: 'entry_wrong_profile' };

	const prevMeta = safeJsonParse<Record<string, unknown>>(entry.metadataJson, {});
	if (prevMeta.summaryPinned === true && opts.source === 'strong_profile_match') {
		return { ok: true, changed: false, reason: 'already_pinned', summaryPinned: true };
	}

	const matched = opts.matchedProfile || null;
	const { dateLabel, claim } = formatPinClaim({
		title: entry.title,
		summary: entry.summary,
		eventDate: entry.eventDate,
		matchedName: matched?.name || (typeof prevMeta.matchedProfileName === 'string' ? prevMeta.matchedProfileName : null),
	});

	if (opts.dryRun) {
		return { ok: true, changed: true, reason: 'dry_run', claim, matchedProfile: matched, summaryPinned: true };
	}

	const appended = appendOverviewTimelineBullet(profile.summary || '', { dateLabel, claim });
	const instrument =
		String(entry.title || '').match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		String(entry.summary || '').match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		'';

	const nextMeta: Record<string, unknown> = {
		...prevMeta,
		summaryPinned: true,
		summaryPinSource: opts.source || 'manual',
		summaryPinClaim: claim,
		summaryPinDateLabel: dateLabel,
		summaryPinInstrument: instrument || null,
		summaryPinnedAt: new Date().toISOString(),
	};
	if (matched) {
		nextMeta.matchedProfileId = matched.id;
		nextMeta.matchedProfileSlug = matched.slug;
		nextMeta.matchedProfileName = matched.name;
	}

	writeEntryMetadata(entry.id, nextMeta);
	if (appended.changed) {
		updateProfileFields(profile.id, { summary: appended.summary });
		try {
			syncSummaryTimelineToEntries(profile.id, { summary: appended.summary, mirrorToRelated: false });
		} catch {
			/* best-effort */
		}
	}

	return {
		ok: true,
		changed: appended.changed || prevMeta.summaryPinned !== true,
		reason: appended.reason || 'pinned',
		claim,
		matchedProfile: matched,
		summaryPinned: true,
	};
}

export function unpinTimelineEntryFromSummary(
	profileIdOrSlug: string,
	entryId: string,
): PinTimelineToSummaryResult {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) return { ok: false, changed: false, reason: 'profile_not_found' };
	const entry = loadTimelineEntry(entryId);
	if (!entry) return { ok: false, changed: false, reason: 'entry_not_found' };
	if (entry.profileId !== profile.id) return { ok: false, changed: false, reason: 'entry_wrong_profile' };

	const prevMeta = safeJsonParse<Record<string, unknown>>(entry.metadataJson, {});
	const claim = typeof prevMeta.summaryPinClaim === 'string' ? prevMeta.summaryPinClaim : '';
	const dateLabel = typeof prevMeta.summaryPinDateLabel === 'string' ? prevMeta.summaryPinDateLabel : '';
	const instrument =
		(typeof prevMeta.summaryPinInstrument === 'string' && prevMeta.summaryPinInstrument) ||
		String(entry.title || '').match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		'';

	const removed = removeOverviewTimelineBullet(profile.summary || '', { dateLabel, claim, instrument });
	const nextMeta = { ...prevMeta };
	delete nextMeta.summaryPinned;
	delete nextMeta.summaryPinSource;
	delete nextMeta.summaryPinClaim;
	delete nextMeta.summaryPinDateLabel;
	delete nextMeta.summaryPinInstrument;
	delete nextMeta.summaryPinnedAt;
	writeEntryMetadata(entry.id, nextMeta);

	if (removed.changed) {
		updateProfileFields(profile.id, { summary: removed.summary });
		try {
			syncSummaryTimelineToEntries(profile.id, { summary: removed.summary, mirrorToRelated: false });
		} catch {
			/* best-effort */
		}
	}

	return {
		ok: true,
		changed: removed.changed || prevMeta.summaryPinned === true,
		reason: removed.changed ? 'unpinned' : 'cleared_flag',
		summaryPinned: false,
	};
}

export type AutoPromoteDeedsResult = {
	scanned: number;
	matched: number;
	pinned: number;
	skippedAlready: number;
	strongIndexSize: number;
	samples: Array<{ entryId: string; instrument: string; matchedName: string; claim: string }>;
};

/**
 * Scan land_records on a profile; pin filings whose counterparty matches a strong profile.
 */
export function autoPromoteMatchedDeedsToSummary(
	profileIdOrSlug: string,
	opts: { limit?: number; dryRun?: boolean; strongIndex?: Map<string, StrongProfileHit> } = {},
): AutoPromoteDeedsResult {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) {
		return { scanned: 0, matched: 0, pinned: 0, skippedAlready: 0, strongIndexSize: 0, samples: [] };
	}
	const db = getProfilesDb();
	const index = opts.strongIndex || buildStrongProfileNameIndex();
	// Exclude the viewing profile itself from matches
	for (const [k, v] of [...index.entries()]) {
		if (v.id === profile.id) index.delete(k);
	}

	const limit = Math.max(1, Math.min(100_000, opts.limit ?? 50_000));
	const rows = db
		.prepare(
			`
      SELECT id, title, summary, event_date AS eventDate, metadata_json AS metadataJson
      FROM timeline_entries
      WHERE profile_id = ? AND angle = 'land_records'
      ORDER BY event_date DESC, title ASC
      LIMIT ?
    `,
		)
		.all(profile.id, limit) as Array<{
		id: string;
		title: string;
		summary: string;
		eventDate: string | null;
		metadataJson: string;
	}>;

	let matched = 0;
	let pinned = 0;
	let skippedAlready = 0;
	const samples: AutoPromoteDeedsResult['samples'] = [];

	for (const row of rows) {
		const meta = safeJsonParse<Record<string, unknown>>(row.metadataJson, {});
		const { grantor, grantee } = extractDeedSides(row.summary);
		const subjectNorm = normalizeText(profile.name);
		const candidates = [
			...partyKeysForMatch(grantor),
			...partyKeysForMatch(grantee),
		].filter((k) => k !== subjectNorm);

		let hit: StrongProfileHit | null = null;
		for (const key of candidates) {
			const found = index.get(key);
			if (!found) continue;
			const nameToks = normalizeText(found.name).split(/\s+/).filter(Boolean);
			const keyToks = key.split(/\s+/).filter(Boolean);
			// Avoid partial hits: 2-token key must not match a much longer firm/person name
			// unless the key equals the full normalized profile name.
			if (keyToks.length <= 2 && nameToks.length >= keyToks.length + 1 && key !== normalizeText(found.name)) {
				continue;
			}
			hit = found;
			break;
		}
		if (!hit) continue;
		matched += 1;
		if (meta.summaryPinned === true) {
			skippedAlready += 1;
			continue;
		}
		const res = pinTimelineEntryToSummary(profile.id, row.id, {
			matchedProfile: hit,
			source: 'strong_profile_match',
			dryRun: opts.dryRun,
		});
		if (res.changed || res.reason === 'dry_run') {
			pinned += 1;
			if (samples.length < 12) {
				samples.push({
					entryId: row.id,
					instrument:
						String(row.title).match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() || '',
					matchedName: hit.name,
					claim: res.claim || '',
				});
			}
		} else if (res.reason === 'already_pinned') {
			skippedAlready += 1;
		}
	}

	if (!opts.dryRun && pinned > 0) {
		const latest = getProfile(profile.id);
		if (latest?.summary) {
			const reordered = reorderSummaryTimelineNewestFirst(latest.summary);
			if (reordered.changed) {
				updateProfileFields(profile.id, { summary: reordered.summary });
				try {
					syncSummaryTimelineToEntries(profile.id, {
						summary: reordered.summary,
						mirrorToRelated: false,
					});
				} catch {
					/* best-effort */
				}
			}
		}
	}

	return {
		scanned: rows.length,
		matched,
		pinned,
		skippedAlready,
		strongIndexSize: index.size,
		samples,
	};
}

/** Pretty date helper used by callers that only have ISO. */
export function isoToTimelineDateLabel(iso: string | null | undefined): string {
	const parsed = parseTimelineDateLabel(String(iso || ''));
	if (parsed.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.eventDate)) {
		const { dateLabel } = formatPinClaim({
			title: '',
			summary: '',
			eventDate: parsed.eventDate,
		});
		return dateLabel;
	}
	return String(iso || 'Undated');
}
