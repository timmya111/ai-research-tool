/**
 * Mirror person employment / registration spans onto timeline_entries so the
 * Timeline tab can render career chapters that nest exams & disclosures.
 */

import { getProfilesDb, withProfilesTransaction } from '@/lib/research/profiles/db';
import { isLandDeedBusinessTie } from '@/lib/research/profiles/landDeedLinkGuards';
import { normalizeIsoDate, sha256Key } from '@/lib/research/profiles/normalize';
import { upsertTimelineEntry } from '@/lib/research/profiles/store';
import type { ProfileRelationType, ProfileType } from '@/lib/research/profiles/types';

const EMPLOYMENT_RELS = new Set([
	'employed_by',
	'registered_at',
	'alumni_or_faculty',
	'affiliated_with',
	'business_tie',
]);

const ORG_TYPES = new Set([
	'firm',
	'education',
	'nonprofit',
	'medical_hospital',
	'government',
]);

const SPAN_CORPUS = 'employment-span';
/** @deprecated Prefer EMPLOYMENT_START_KIND / EMPLOYMENT_END_KIND point milestones. */
const SPAN_KIND = 'employment_span';
const EMPLOYMENT_START_KIND = 'employment_start';
const EMPLOYMENT_END_KIND = 'employment_end';
const EMPLOYMENT_CURRENT_KIND = 'employment_current';
const NON_THIN_SUMMARY_LEN = 40;

type EmpRow = {
	linkId: string;
	orgProfileId: string;
	orgName: string;
	orgSlug: string | null;
	orgType: ProfileType;
	relationType: ProfileRelationType;
	roleLabel: string | null;
	startDate: string | null;
	endDate: string | null;
	evidenceNote: string;
	sourceCorpus: string;
};

function parseIso(raw: string | null | undefined): string | null {
	if (!raw) return null;
	return normalizeIsoDate(raw).date || (/^\d{4}$/.test(raw.trim()) ? raw.trim() : null);
}

function isCurrentEmp(role: string | null, note: string, endDate: string | null): boolean {
	if (/current/i.test(role || '') || /status=current/i.test(note)) return true;
	if (/previous|former/i.test(role || '') || /status=previous/i.test(note) || endDate) return false;
	return !endDate;
}

function branchFromNote(note: string): string | null {
	const m = note.match(/branch=([^;]+)/i);
	return m ? m[1]!.trim() : null;
}

function firmCrdFromNote(note: string): string | null {
	const m = note.match(/firmCrd=(\d+)/i);
	return m ? m[1]!.trim() : null;
}

function roleAtOrg(orgName: string, relationType: string, roleLabel?: string | null): string {
	const role = String(roleLabel || '').trim();
	if (role) return `${role} at ${orgName}`;
	const verb =
		relationType === 'registered_at' ? 'Registered at'
		: relationType === 'alumni_or_faculty' ? 'At'
		: relationType === 'affiliated_with' ? 'Affiliated with'
		: 'Employed at';
	return `${verb} ${orgName}`;
}

function startMilestoneTitle(
	orgName: string,
	relationType: string,
	roleLabel?: string | null,
): string {
	const role = String(roleLabel || '').trim();
	if (role) return `Started as ${role} at ${orgName}`;
	if (relationType === 'registered_at') return `Registered at ${orgName}`;
	if (relationType === 'alumni_or_faculty') return `Joined ${orgName}`;
	if (relationType === 'affiliated_with') return `Affiliated with ${orgName}`;
	return `Joined ${orgName}`;
}

function endMilestoneTitle(
	orgName: string,
	relationType: string,
	roleLabel?: string | null,
): string {
	const role = String(roleLabel || '').trim();
	if (role) return `Ended as ${role} at ${orgName}`;
	if (relationType === 'registered_at') return `Left registration at ${orgName}`;
	return `Left ${orgName}`;
}

function currentMilestoneTitle(
	orgName: string,
	relationType: string,
	roleLabel?: string | null,
): string {
	return `Current · ${roleAtOrg(orgName, relationType, roleLabel)}`;
}

function orgSummaryBlurb(orgProfileId: string): string | null {
	const db = getProfilesDb();
	const row = db
		.prepare(`SELECT name, summary, slug FROM profiles WHERE id = ?`)
		.get(orgProfileId) as { name?: string; summary?: string; slug?: string } | undefined;
	if (!row) return null;
	const summary = String(row.summary || '').trim();
	if (summary.length < NON_THIN_SUMMARY_LEN) return null;
	// First paragraph / lead, strip markdown emphasis for the blurb.
	const lead = summary
		.split(/\n\n+/)[0]
		.replace(/\*\*/g, '')
		.replace(/^#+\s*/gm, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (lead.length < NON_THIN_SUMMARY_LEN) return null;
	return lead.length > 420 ? `${lead.slice(0, 417)}…` : lead;
}

function milestoneSummary(input: {
	phase: 'start' | 'end' | 'current';
	start: string;
	end: string | null;
	location: string | null;
	firmCrd: string | null;
	role: string | null;
	orgBlurb: string | null;
}): string {
	const parts: string[] = [];
	if (input.phase === 'start') parts.push(`Tenure began ${input.start}`);
	else if (input.phase === 'end') parts.push(`Tenure ended ${input.end || ''}`.trim());
	else parts.push(`Current tenure (since ${input.start})`);
	if (input.role) parts.push(input.role);
	if (input.location) parts.push(input.location);
	if (input.firmCrd) parts.push(`Firm CRD# ${input.firmCrd}`);
	if (input.orgBlurb) parts.push(input.orgBlurb);
	return parts.join(' · ');
}

function loadEmploymentRows(profileId: string): EmpRow[] {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT
         pl.id AS link_id,
         pl.relation_type,
         pl.role_label,
         pl.start_date,
         pl.end_date,
         pl.evidence_note,
         pl.source_corpus,
         pl.angle,
         pl.from_profile_id,
         pl.to_profile_id,
         pf.name AS from_name,
         pf.slug AS from_slug,
         pf.profile_type AS from_type,
         pt.name AS to_name,
         pt.slug AS to_slug,
         pt.profile_type AS to_type
       FROM profile_links pl
       JOIN profiles pf ON pf.id = pl.from_profile_id
       JOIN profiles pt ON pt.id = pl.to_profile_id
       WHERE pl.from_profile_id = ? OR pl.to_profile_id = ?`,
		)
		.all(profileId, profileId) as Array<Record<string, unknown>>;

	const out: EmpRow[] = [];
	for (const r of rows) {
		const fromId = String(r.from_profile_id || '');
		const isOut = fromId === profileId;
		const peerId = isOut ? String(r.to_profile_id || '') : String(r.from_profile_id || '');
		const peerName = isOut ? String(r.to_name || '') : String(r.from_name || '');
		const peerSlug = isOut ? (r.to_slug ? String(r.to_slug) : null) : r.from_slug ? String(r.from_slug) : null;
		const peerType = (isOut ? String(r.to_type || '') : String(r.from_type || '')) as ProfileType;
		const relationType = String(r.relation_type || '') as ProfileRelationType;
		if (!ORG_TYPES.has(peerType)) continue;
		if (!EMPLOYMENT_RELS.has(relationType)) continue;
		const roleLabel = r.role_label != null ? String(r.role_label) : null;
		const sourceCorpus = String(r.source_corpus || '');
		const angle = r.angle != null ? String(r.angle) : null;
		if (isLandDeedBusinessTie({ relationType, roleLabel, sourceCorpus, angle })) continue;
		// Prefer firm registrations / jobs over loose affiliations when undated noise
		out.push({
			linkId: String(r.link_id || ''),
			orgProfileId: peerId,
			orgName: peerName || 'Unknown organization',
			orgSlug: peerSlug,
			orgType: peerType,
			relationType,
			roleLabel,
			startDate: r.start_date != null ? String(r.start_date) : null,
			endDate: r.end_date != null ? String(r.end_date) : null,
			evidenceNote: String(r.evidence_note || ''),
			sourceCorpus,
		});
	}
	return out;
}

function existingEmploymentSpanSignature(profileId: string): string {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT dedupe_key
       FROM timeline_entries
       WHERE profile_id = ?
         AND entry_kind = 'employment'
         AND (
           source_corpus = ?
           OR metadata_json LIKE '%"kind":"employment_span"%'
           OR metadata_json LIKE '%"kind": "employment_span"%'
           OR metadata_json LIKE '%"kind":"employment_start"%'
           OR metadata_json LIKE '%"kind": "employment_start"%'
           OR metadata_json LIKE '%"kind":"employment_end"%'
           OR metadata_json LIKE '%"kind": "employment_end"%'
           OR metadata_json LIKE '%"kind":"employment_current"%'
           OR metadata_json LIKE '%"kind": "employment_current"%'
         )
       ORDER BY dedupe_key`,
		)
		.all(profileId, SPAN_CORPUS) as Array<{ dedupe_key: string }>;
	return rows.map((r) => String(r.dedupe_key || '')).join('\n');
}

function plannedPointDedupeHint(
	phase: 'start' | 'end' | 'current',
	orgProfileId: string,
	start: string,
	end: string | null,
	relationType: string,
): string {
	return ['employment', phase, orgProfileId, start, end || 'present', relationType].join(':');
}

/** Must match upsertTimelineEntry dedupe_key hashing for employment point milestones. */
function plannedPointDedupeKey(profileId: string, eventDate: string, dedupeHint: string): string {
	return sha256Key([profileId, SPAN_CORPUS, eventDate || 'nodate', dedupeHint]);
}

/**
 * Replace employment timeline rows for a person from their org links.
 * Writes two point milestones per tenure: start + end (or current).
 * Skips the write transaction when planned points already match existing rows
 * (avoids multi-second SQLite locks on every Timeline tab open).
 */
function shouldSkipEmploymentSpanSync(profileId: string): boolean {
	const db = getProfilesDb();
	const row = db
		.prepare(`SELECT metadata_json FROM profiles WHERE id = ?`)
		.get(profileId) as { metadata_json?: string } | undefined;
	if (!row?.metadata_json) return false;
	try {
		const meta = JSON.parse(String(row.metadata_json || '{}')) as Record<string, unknown>;
		if (meta.skipEmploymentSpanSync === true) return true;
		const employment = (meta.employment || {}) as Record<string, unknown>;
		const semantics = String(employment.startDateSemantics || '');
		// Curated first_observed tenures already have a single employment timeline row;
		// auto start+current milestones would duplicate and inflate Timeline counts.
		if (semantics === 'first_observed_signature_block' || semantics === 'first_observed') {
			return true;
		}
	} catch {
		return false;
	}
	return false;
}

function clearEmploymentSpanRows(profileId: string): number {
	const db = getProfilesDb();
	const del = db
		.prepare(
			`DELETE FROM timeline_entries
         WHERE profile_id = ?
           AND entry_kind = 'employment'
           AND (
             source_corpus = ?
             OR metadata_json LIKE '%"kind":"employment_span"%'
             OR metadata_json LIKE '%"kind": "employment_span"%'
             OR metadata_json LIKE '%"kind":"employment_start"%'
             OR metadata_json LIKE '%"kind": "employment_start"%'
             OR metadata_json LIKE '%"kind":"employment_end"%'
             OR metadata_json LIKE '%"kind": "employment_end"%'
             OR metadata_json LIKE '%"kind":"employment_current"%'
             OR metadata_json LIKE '%"kind": "employment_current"%'
           )`,
		)
		.run(profileId, SPAN_CORPUS);
	return Number(del.changes || 0);
}

export function syncEmploymentSpansToTimeline(
	profileId: string,
	opts?: { force?: boolean },
): {
	written: number;
	skippedUndated: number;
	cleared: number;
	skippedUnchanged?: boolean;
} {
	const id = String(profileId || '').trim();
	if (!id) return { written: 0, skippedUndated: 0, cleared: 0 };

	if (!opts?.force && shouldSkipEmploymentSpanSync(id)) {
		const cleared = clearEmploymentSpanRows(id);
		return { written: 0, skippedUndated: 0, cleared, skippedUnchanged: cleared === 0 };
	}

	const rows = loadEmploymentRows(id);
	let skippedUndated = 0;
	type Planned = {
		row: EmpRow;
		start: string;
		end: string | null;
		isCurrent: boolean;
		phase: 'start' | 'end' | 'current';
		eventDate: string;
		dedupeHint: string;
	};
	const points: Planned[] = [];

	const seen = new Set<string>();
	for (const row of rows) {
		const start = parseIso(row.startDate);
		if (!start) {
			skippedUndated += 1;
			continue;
		}
		const end = parseIso(row.endDate);
		const isCurrent = isCurrentEmp(row.roleLabel, row.evidenceNote, end);
		const key = `${row.orgProfileId}|${start}|${end || ''}|${row.relationType}`;
		if (seen.has(key)) continue;
		seen.add(key);

		points.push({
			row,
			start,
			end,
			isCurrent,
			phase: 'start',
			eventDate: start,
			dedupeHint: plannedPointDedupeHint('start', row.orgProfileId, start, end, row.relationType),
		});

		if (isCurrent) {
			// Second milestone: current status, anchored on the start date so the
			// Timeline stays dated without inventing a moving "today" stamp.
			points.push({
				row,
				start,
				end: null,
				isCurrent: true,
				phase: 'current',
				eventDate: start,
				dedupeHint: plannedPointDedupeHint(
					'current',
					row.orgProfileId,
					start,
					null,
					row.relationType,
				),
			});
		} else if (end) {
			points.push({
				row,
				start,
				end,
				isCurrent: false,
				phase: 'end',
				eventDate: end,
				dedupeHint: plannedPointDedupeHint('end', row.orgProfileId, start, end, row.relationType),
			});
		}
	}

	if (!opts?.force) {
		const plannedSig = points
			.map((p) => plannedPointDedupeKey(id, p.eventDate, p.dedupeHint))
			.sort()
			.join('\n');
		const existingSig = existingEmploymentSpanSignature(id);
		if (plannedSig === existingSig) {
			return {
				written: points.length,
				skippedUndated,
				cleared: 0,
				skippedUnchanged: true,
			};
		}
	}

	let cleared = 0;
	let written = 0;

	withProfilesTransaction((db) => {
		const del = db
			.prepare(
				`DELETE FROM timeline_entries
         WHERE profile_id = ?
           AND entry_kind = 'employment'
           AND (
             source_corpus = ?
             OR metadata_json LIKE '%"kind":"employment_span"%'
             OR metadata_json LIKE '%"kind": "employment_span"%'
             OR metadata_json LIKE '%"kind":"employment_start"%'
             OR metadata_json LIKE '%"kind": "employment_start"%'
             OR metadata_json LIKE '%"kind":"employment_end"%'
             OR metadata_json LIKE '%"kind": "employment_end"%'
             OR metadata_json LIKE '%"kind":"employment_current"%'
             OR metadata_json LIKE '%"kind": "employment_current"%'
           )`,
			)
			.run(id, SPAN_CORPUS);
		cleared = Number(del.changes || 0);

		for (const point of points) {
			const location = branchFromNote(point.row.evidenceNote);
			const firmCrd = firmCrdFromNote(point.row.evidenceNote);
			const orgBlurb = orgSummaryBlurb(point.row.orgProfileId);
			const title =
				point.phase === 'start' ?
					startMilestoneTitle(point.row.orgName, point.row.relationType, point.row.roleLabel)
				: point.phase === 'end' ?
					endMilestoneTitle(point.row.orgName, point.row.relationType, point.row.roleLabel)
				:	currentMilestoneTitle(point.row.orgName, point.row.relationType, point.row.roleLabel);
			const summary = milestoneSummary({
				phase: point.phase,
				start: point.start,
				end: point.end,
				location,
				firmCrd,
				role: point.row.roleLabel,
				orgBlurb,
			});
			const kind =
				point.phase === 'start' ? EMPLOYMENT_START_KIND
				: point.phase === 'end' ? EMPLOYMENT_END_KIND
				: EMPLOYMENT_CURRENT_KIND;
			const precision =
				/^\d{4}-\d{2}-\d{2}/.test(point.eventDate) ? 'day'
				: /^\d{4}-\d{2}$/.test(point.eventDate) ? 'month'
				: 'year';

			upsertTimelineEntry(
				{
					profileId: id,
					eventDate: point.eventDate,
					endDate: null,
					datePrecision: precision,
					title,
					summary,
					angle: point.row.orgType === 'education' ? 'academic_research' : 'corporate',
					entryKind: 'employment',
					sourceCorpus: SPAN_CORPUS,
					geoLabel: location,
					dedupeHint: point.dedupeHint,
					metadata: {
						kind,
						linkId: point.row.linkId,
						orgProfileId: point.row.orgProfileId,
						orgSlug: point.row.orgSlug,
						orgName: point.row.orgName,
						orgType: point.row.orgType,
						relationType: point.row.relationType,
						roleLabel: point.row.roleLabel,
						firmCrd,
						isCurrent: point.isCurrent,
						tenureStart: point.start,
						tenureEnd: point.end,
						phase: point.phase,
					},
					confidence: 0.9,
				},
				db,
			);
			written += 1;
		}
	});

	return { written, skippedUndated, cleared };
}

/** True for legacy range spans only — start/end/current point milestones are false. */
export function isEmploymentSpanEntry(entry: {
	entryKind?: string | null;
	endDate?: string | null;
	metadata?: Record<string, unknown> | null;
}): boolean {
	const kind = String(entry.metadata?.kind || '');
	if (
		kind === EMPLOYMENT_START_KIND ||
		kind === EMPLOYMENT_END_KIND ||
		kind === EMPLOYMENT_CURRENT_KIND
	) {
		return false;
	}
	if (kind === SPAN_KIND) return true;
	// Legacy rows: employment entryKind stored as a start→end range card.
	if (String(entry.entryKind || '') === 'employment' && entry.endDate) return true;
	return false;
}
