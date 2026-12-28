/**
 * Deterministic CRD baseline Timeline from BrokerCheck / FINRA data already
 * on the profile (employment links, exam timeline rows, firm approved/formed
 * dates). No Ollama. Idempotent.
 */
import { getProfilesDb } from '@/lib/research/profiles/db';
import { syncEmploymentSpansToTimeline } from '@/lib/research/profiles/employmentTimeline';
import { getProfileDetail, updateProfileFields } from '@/lib/research/profiles/store';
import {
	mergeOverviewTimelineMilestones,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import {
	isScheduleARoleLead,
	sanitizeLeadText,
	sanitizeMilestoneClaim,
	stripNestedOverviewMarkup,
} from '@/lib/research/profiles/claimSanitize';

const MAX_BULLETS = 18;
const MAX_LAND_BULLETS = 6;
const STUB_SUMMARY_LEN = 40;

export type CrdBaselineResult = {
	ok: boolean;
	profileId: string;
	profileType: string | null;
	crd: string | null;
	reason: string;
	employmentSpansSynced: number;
	milestonesUsed: number;
	landMilestonesUsed: number;
	summaryUpgraded: boolean;
};

type Milestone = {
	date: string;
	text: string;
	kind: 'employment' | 'exam' | 'firm_date' | 'disclosure' | 'land' | 'other';
	sortKey: string;
};

function hasTimelineHeading(summary: string): boolean {
	return /^##\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b/im.test(String(summary || ''));
}

function extractLead(summary: string): string {
	const src = String(summary || '').trim();
	if (!src) return '';
	const cut = src.search(/^##\s+/m);
	const head = stripNestedOverviewMarkup(cut > 0 ? src.slice(0, cut) : src);
	if (isScheduleARoleLead(head)) return '';
	const parts = head.split(/(?<=[.!?])\s+/).filter((p) => p.length > 20);
	let lead = parts.slice(0, 3).join(' ');
	if (lead.length > 700) lead = `${lead.slice(0, 697)}…`;
	return lead || head.slice(0, 400);
}

function isoDate(raw: string | null | undefined): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(s)) return s.slice(0, 10);
	const m = s.match(/\b((?:1[6-9]|20)\d{2}-\d{2}-\d{2})\b/);
	return m ? m[1]! : null;
}

function getFinraCrd(profileId: string): string | null {
	const db = getProfilesDb();
	const row = db
		.prepare(
			`SELECT value FROM profile_identifiers
       WHERE profile_id = ? AND scheme = 'finra_crd'
       LIMIT 1`,
		)
		.get(profileId) as { value?: string } | undefined;
	const v = String(row?.value || '').replace(/\D/g, '');
	return v || null;
}

function loadEmploymentMilestones(profileId: string): Milestone[] {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT event_date, end_date, title, summary, entry_kind, angle, metadata_json
       FROM timeline_entries
       WHERE profile_id = ?
         AND event_date IS NOT NULL
         AND (
           entry_kind = 'employment'
           OR metadata_json LIKE '%"kind":"employment_span"%'
           OR metadata_json LIKE '%"kind": "employment_span"%'
         )
       ORDER BY event_date DESC`,
		)
		.all(profileId) as Array<{
		event_date: string;
		end_date: string | null;
		title: string;
		summary: string;
		entry_kind: string;
		angle: string;
		metadata_json: string;
	}>;

	const out: Milestone[] = [];
	for (const r of rows) {
		const start = isoDate(r.event_date);
		if (!start) continue;
		const end = isoDate(r.end_date);
		const title = String(r.title || '').trim();
		const summary = String(r.summary || '').trim();
		const text = [title, summary && !title.includes(summary.slice(0, 24)) ? summary : null]
			.filter(Boolean)
			.join(' · ')
			.slice(0, 220);
		if (text.length < 12) continue;
		out.push({
			date: start,
			text,
			kind: 'employment',
			sortKey: `${start}|${end || 'present'}|${title}`,
		});
	}
	return out;
}

function loadFinraTimelineMilestones(profileId: string): Milestone[] {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT event_date, title, summary, entry_kind, angle
       FROM timeline_entries
       WHERE profile_id = ?
         AND event_date IS NOT NULL
         AND entry_kind != 'employment'
         AND (
           angle = 'regulatory_finra'
           OR source_corpus IN ('finra-brokercheck', 'finra-visualizer', 'finra-disclosures')
           OR title LIKE 'FINRA Exam%'
           OR title LIKE 'FINRA Registration%'
           OR title LIKE 'BrokerCheck%'
         )
       ORDER BY event_date DESC`,
		)
		.all(profileId) as Array<{
		event_date: string;
		title: string;
		summary: string;
		entry_kind: string;
		angle: string;
	}>;

	const out: Milestone[] = [];
	for (const r of rows) {
		const date = isoDate(r.event_date);
		if (!date) continue;
		const title = String(r.title || '').trim();
		if (!title || /^Born:/i.test(title)) continue;
		const summary = String(r.summary || '').trim();
		const text = (summary && summary.length > 20 && !title.includes(summary.slice(0, 20))
			? `${title}: ${summary}`
			: title
		).slice(0, 220);
		const kind: Milestone['kind'] =
			/Exam Passed/i.test(title) ? 'exam'
			: /disclosure/i.test(title) ? 'disclosure'
			: /Approved|Formed|status/i.test(title) ? 'firm_date'
			: 'other';
		out.push({ date, text, kind, sortKey: `${date}|${title}` });
	}
	return out;
}

/** Compact county deed labels already on timeline_entries (angle=land_records). */
function loadLandRecordMilestones(profileId: string, max = MAX_LAND_BULLETS * 4): Milestone[] {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT event_date, title, summary, geo_label, source_corpus
       FROM timeline_entries
       WHERE profile_id = ?
         AND event_date IS NOT NULL
         AND angle = 'land_records'
       ORDER BY event_date DESC
       LIMIT ?`,
		)
		.all(profileId, max) as Array<{
		event_date: string;
		title: string;
		summary: string;
		geo_label: string | null;
		source_corpus: string;
	}>;

	const out: Milestone[] = [];
	const seenYear = new Set<string>();
	for (const r of rows) {
		const date = isoDate(r.event_date);
		if (!date) continue;
		const title = String(r.title || '').trim();
		const body = String(r.summary || '').trim();
		const geo = String(r.geo_label || '').trim();
		const countyFromTitle = title.match(/^([^:]+County)/i)?.[1]?.trim();
		const projectCounty = title.match(/^\[([^\]]+)\]/)?.[1]?.trim();
		const place = geo || countyFromTitle || projectCounty || 'County land record';
		const instrument =
			title.match(
				/\b(DEED OF TRUST|RELEASE OF LIEN|WARRANTY DEED|QUITCLAIM|RELEASE|DEED|REL MTG|MTG|WD|POW ATTY|JUDG|MEMO OF LEAS)\b/i,
			)?.[1]?.toUpperCase() || 'FILING';
		let role: string | null = null;
		if (/\(Grantee\)/i.test(title) || /^Grantee:/i.test(body)) role = 'as buyer / grantee';
		else if (/\(Grantor\)/i.test(title) || /^Grantor:/i.test(body)) role = 'as seller / grantor';
		const text = [place, instrument.replace(/_/g, ' '), role].filter(Boolean).join(' — ').slice(0, 180);
		if (text.length < 12) continue;
		const y = date.slice(0, 4);
		if (seenYear.has(y)) continue;
		seenYear.add(y);
		out.push({ date, text, kind: 'land', sortKey: `${date}|land|${place}` });
		if (out.length >= MAX_LAND_BULLETS) break;
	}
	return out;
}

function seedFirmDateMilestones(profile: {
	name: string;
	startDate?: string | null;
	endDate?: string | null;
	metadata?: Record<string, unknown>;
}): Milestone[] {
	const meta = profile.metadata || {};
	const name = profile.name || 'Firm';
	const out: Milestone[] = [];
	const approved = isoDate(String(meta.finraApprovedDate || '')) || isoDate(profile.startDate);
	const formed = isoDate(String(meta.finraFormedDate || ''));
	const statusDate = isoDate(String(meta.finraFirmStatusDate || '')) || isoDate(profile.endDate);
	const status = meta.finraFirmStatus ? String(meta.finraFirmStatus) : null;

	if (approved) {
		out.push({
			date: approved,
			text: `FINRA registration approved — ${name}`,
			kind: 'firm_date',
			sortKey: `${approved}|approved`,
		});
	}
	if (formed && formed !== approved) {
		out.push({
			date: formed,
			text: `Formed — ${name}${meta.finraFormedState ? ` (${String(meta.finraFormedState)})` : ''}`,
			kind: 'firm_date',
			sortKey: `${formed}|formed`,
		});
	}
	if (statusDate && statusDate !== approved) {
		out.push({
			date: statusDate,
			text: status
				? `FINRA firm status ${String(status).toUpperCase()} — ${name}`
				: `FINRA firm status date on record — ${name}`,
			kind: 'firm_date',
			sortKey: `${statusDate}|status`,
		});
	}
	return out;
}

function buildPersonLead(
	name: string,
	crd: string,
	meta: Record<string, unknown>,
	employment: Milestone[],
): string {
	const bc = meta.finraBcScope ? String(meta.finraBcScope) : null;
	const ia = meta.finraIaScope ? String(meta.finraIaScope) : null;
	const current = employment.find((m) => /\(current\)/i.test(m.text) || /→ Present/i.test(m.text));
	const parts = [
		`${name} (FINRA CRD# ${crd})`,
		bc ? `BrokerCheck ${bc}` : null,
		ia && ia !== 'NotInScope' ? `IA ${ia}` : null,
		current ? current.text.replace(/^Registered at /i, 'Current: ').replace(/ \(current\)/i, '') : null,
		employment.length ? `${employment.length} dated firm registration${employment.length === 1 ? '' : 's'} on record` : null,
	].filter(Boolean);
	return `${parts.join(' · ')}.`;
}

function buildFirmLead(name: string, crd: string, meta: Record<string, unknown>, summary: string): string {
	const existing = extractLead(summary);
	if (existing.length >= 40) return sanitizeLeadText(existing, name);
	const bc = meta.finraBcScope ? String(meta.finraBcScope) : null;
	const approved = meta.finraApprovedDate ? String(meta.finraApprovedDate).slice(0, 10) : null;
	const parts = [
		`${name} (FINRA CRD# ${crd})`,
		bc ? `BrokerCheck ${bc}` : null,
		approved ? `Approved ${approved}` : null,
	].filter(Boolean);
	return `${parts.join(' · ')}.`;
}

function selectMilestones(all: Milestone[], max = MAX_BULLETS): Milestone[] {
	const rank = (m: Milestone) =>
		(m.kind === 'employment' ? 6
		: m.kind === 'exam' ? 5
		: m.kind === 'firm_date' ? 5
		: m.kind === 'land' ? 3
		: m.kind === 'disclosure' ? 2
		: 1) + Math.min(2, Math.floor(m.text.length / 80));

	const employment: Milestone[] = [];
	const land: Milestone[] = [];
	const other: Milestone[] = [];
	for (const m of all) {
		if (m.kind === 'employment') employment.push(m);
		else if (m.kind === 'land') land.push(m);
		else other.push(m);
	}
	employment.sort((a, b) => b.date.localeCompare(a.date));
	land.sort((a, b) => b.date.localeCompare(a.date));

	const byYear = new Map<string, Milestone>();
	for (const m of other) {
		const y = m.date.slice(0, 4);
		const prev = byYear.get(y);
		if (!prev || rank(m) > rank(prev)) byYear.set(y, m);
	}

	// Reserve room for land deeds so employment rails do not crowd them out.
	const landKeep = land.slice(0, MAX_LAND_BULLETS);
	const finraBudget = Math.max(8, max - landKeep.length);
	const finra = [...employment, ...byYear.values()]
		.sort((a, b) => b.date.localeCompare(a.date))
		.slice(0, finraBudget);

	const merged = [...finra, ...landKeep].sort((a, b) => b.date.localeCompare(a.date));
	const seen = new Set<string>();
	const out: Milestone[] = [];
	for (const m of merged) {
		const key =
			m.kind === 'employment' || m.kind === 'land' ?
				m.sortKey
			:	`${m.date.slice(0, 4)}|${m.kind}|${m.text.slice(0, 40)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(m);
		if (out.length >= max) break;
	}
	return out;
}

/** Drop overview ### Sources / ## Sources blocks — provenance lives in Sources & Identifiers, not summary. */
function stripOverviewSourcesSections(text: string): string {
	const lines = String(text || '').split('\n');
	const out: string[] = [];
	let skipping = false;
	for (const line of lines) {
		if (/^#{2,3}\s+Sources\b/i.test(line)) {
			skipping = true;
			continue;
		}
		if (skipping) {
			if (/^#{1,3}\s+/.test(line)) {
				skipping = false;
			} else {
				continue;
			}
		}
		out.push(line);
	}
	return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function replaceOrAppendTimeline(
	summary: string,
	lead: string,
	bullets: string[],
	_opts?: { includeLandSources?: boolean },
): string {
	const src = String(summary || '');
	// Do not append ### Sources during CRD hydrate — BrokerCheck/CRD already land in identifiers.
	const body = `## Timeline\n\n${bullets.join('\n')}\n`;
	if (!hasTimelineHeading(src)) {
		const head = (extractLead(src) || lead).trim();
		return `${head}\n\n${body}`;
	}
	const lines = src.split('\n');
	const start = lines.findIndex((l) => /^##\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b/i.test(l));
	if (start < 0) {
		const head = (extractLead(src) || lead).trim();
		return `${head}\n\n${body}`;
	}
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (/^##\s+/.test(lines[i]!) && !/^##\s+Timeline/i.test(lines[i]!)) {
			end = i;
			break;
		}
		if (/^###\s+Sources\b/i.test(lines[i]!)) {
			// Consume stale ### Sources so it is not left after the Timeline rewrite.
			let j = i + 1;
			while (j < lines.length && !/^##\s+/.test(lines[j]!)) j++;
			end = j;
			break;
		}
	}
	const before = lines.slice(0, start).join('\n').trim() || lead.trim();
	const after = stripOverviewSourcesSections(lines.slice(end).join('\n').trim());
	return `${before}\n\n${body}${after ? `\n${after}\n` : ''}`;
}

/**
 * Ensure CRD profiles have employment-span timeline rows + summary ## Timeline
 * built from FINRA-dated signals and compact land-record milestones already on the card.
 */
export function ensureCrdBaselineTimeline(
	profileIdOrSlug: string,
	opts?: { force?: boolean },
): CrdBaselineResult {
	const empty = (extra: Partial<CrdBaselineResult>): CrdBaselineResult => ({
		ok: false,
		profileId: String(profileIdOrSlug || ''),
		profileType: null,
		crd: null,
		reason: 'not-found',
		employmentSpansSynced: 0,
		milestonesUsed: 0,
		landMilestonesUsed: 0,
		summaryUpgraded: false,
		...extra,
	});

	const detail = getProfileDetail(profileIdOrSlug);
	if (!detail?.profile?.id) return empty({ reason: 'not-found' });

	const profile = detail.profile;
	const profileId = profile.id;
	const crd = getFinraCrd(profileId);
	if (!crd) {
		return empty({
			ok: false,
			profileId,
			profileType: profile.profileType,
			crd: null,
			reason: 'no-finra-crd',
		});
	}

	const meta = (profile.metadata || {}) as Record<string, unknown>;
	if (meta.summaryLocked === true || meta.summaryLocked === '1') {
		return empty({
			ok: true,
			profileId,
			profileType: profile.profileType,
			crd,
			reason: 'summary-locked',
		});
	}

	let employmentSpansSynced = 0;
	if (profile.profileType === 'person') {
		try {
			const sync = syncEmploymentSpansToTimeline(profileId);
			employmentSpansSynced = sync.written;
		} catch {
			/* best-effort */
		}
	}

	const employment = profile.profileType === 'person' ? loadEmploymentMilestones(profileId) : [];
	const finraRows = loadFinraTimelineMilestones(profileId);
	const landRows = (profile.profileType === 'person' || profile.profileType === 'firm') ? loadLandRecordMilestones(profileId) : [];
	const firmSeeds =
		profile.profileType === 'firm'
			? seedFirmDateMilestones({
					name: profile.name,
					startDate: profile.startDate,
					endDate: profile.endDate,
					metadata: meta,
				})
			: [];

	const milestones = selectMilestones([...employment, ...finraRows, ...firmSeeds, ...landRows]);
	const landUsed = milestones.filter((m) => m.kind === 'land').length;
	if (milestones.length < 1) {
		return empty({
			ok: true,
			profileId,
			profileType: profile.profileType,
			crd,
			reason: 'no-milestones',
			employmentSpansSynced,
		});
	}

	const summary = String(profile.summary || '');
	const already = hasTimelineHeading(summary);
	const stub = summary.trim().length < STUB_SUMMARY_LEN;
	const timelineBulletCount = (summary.match(/^- \*\*[^*\n]+?\*\*/gm) || []).length;
	const hasTimelineContent = already && timelineBulletCount >= 1;

	// Existing Overview Timeline: ALWAYS merge append/upgrade only — never full-replace,
	// even when opts.force. Custom / non-FINRA bullets (agency, civic, curated cures) must
	// survive CRD API freshness refresh. Full compose only when Timeline is empty/missing.
	if (hasTimelineContent) {
		const merged = mergeOverviewTimelineMilestones(
			summary,
			milestones.map((m) => ({ dateLabel: m.date, claim: m.text.slice(0, 400) })),
			{ personName: profile.name },
		);
		updateProfileFields(
			profileId,
			{
				...(merged.changed ? { summary: merged.summary } : {}),
				metadata: {
					...meta,
					crdBaselineAt: new Date().toISOString(),
					crdBaselineMilestoneCount: Math.max(
						Number(meta.crdBaselineMilestoneCount || 0),
						milestones.length,
					),
					crdBaselineLandCount: landUsed,
					crdBaselineMode: landUsed > 0 ? 'finra-api+land' : 'finra-api',
					crdBaselineEmploymentSpans: employmentSpansSynced,
					crdBaselinePreserveCustomTimeline: true,
					...(merged.changed ?
						{
							crdBaselineMergedAt: new Date().toISOString(),
							crdBaselineAppendedCount: merged.appended,
							crdBaselineUpgradedCount: merged.upgraded,
						}
					:	{}),
				},
			},
			undefined,
			{ sourceCorpus: 'crd-baseline-timeline' },
		);
		if (merged.changed) {
			try {
				syncSummaryTimelineToEntries(profileId, { summary: merged.summary });
			} catch {
				/* best-effort */
			}
		}
		return {
			ok: true,
			profileId,
			profileType: profile.profileType,
			crd,
			reason: merged.changed ? 'merged' : 'keep-existing-timeline',
			employmentSpansSynced,
			milestonesUsed: milestones.length,
			landMilestonesUsed: landUsed,
			summaryUpgraded: merged.changed,
		};
	}

	const lead =
		profile.profileType === 'person'
			? stub || !summary.trim()
				? buildPersonLead(profile.name, crd, meta, employment)
				: extractLead(summary) || buildPersonLead(profile.name, crd, meta, employment)
			: buildFirmLead(profile.name, crd, meta, summary);

	const bullets = milestones
		.map((m) => {
			const text = sanitizeMilestoneClaim(m.text, 400);
			return text ? `- **${m.date}** — ${text}` : null;
		})
		.filter((line): line is string => Boolean(line));
	const nextSummary = replaceOrAppendTimeline(summary, sanitizeLeadText(lead, profile.name), bullets, {
		includeLandSources: landUsed > 0,
	});

	updateProfileFields(
		profileId,
		{
			summary: nextSummary,
			metadata: {
				...meta,
				crdBaselineAt: new Date().toISOString(),
				crdBaselineMilestoneCount: milestones.length,
				crdBaselineLandCount: landUsed,
				crdBaselineMode: landUsed > 0 ? 'finra-api+land' : 'finra-api',
				crdBaselineEmploymentSpans: employmentSpansSynced,
			},
		},
		undefined,
		{ sourceCorpus: 'crd-baseline-timeline' },
	);

	try {
		syncSummaryTimelineToEntries(profileId, { summary: nextSummary });
	} catch {
		/* best-effort */
	}

	return {
		ok: true,
		profileId,
		profileType: profile.profileType,
		crd,
		reason: 'upgraded',
		employmentSpansSynced,
		milestonesUsed: milestones.length,
		landMilestonesUsed: landUsed,
		summaryUpgraded: true,
	};
}
