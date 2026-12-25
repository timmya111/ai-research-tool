/**
 * Build Overview ## Timeline from existing timeline_entries + profile dates when
 * the summary has no Timeline section yet. Does not replace an existing Timeline.
 */
import { getProfilesDb } from '@/lib/research/profiles/db';
import { isOklahomaCountyMultiGrantorBoilerplate } from '@/lib/research/profiles/landDeedLinkGuards';
import { getProfileDetail, updateProfileFields } from '@/lib/research/profiles/store';
import { syncSummaryTimelineToEntries } from '@/lib/research/profiles/syncSummaryTimeline';
import {
	isJunkMilestoneClaim,
	isScheduleARoleLead,
	sanitizeLeadText,
	sanitizeMilestoneClaim,
	stripNestedOverviewMarkup,
} from '@/lib/research/profiles/claimSanitize';

const MAX_BULLETS = 14;

export type OverviewTimelineComposeResult = {
	ok: boolean;
	profileId: string;
	reason: string;
	upgraded: boolean;
	milestoneCount: number;
};

function hasTimelineHeading(summary: string): boolean {
	// Match ## or ### Timeline — curated pastes often use h3; never treat h3 as missing.
	return /^#{1,3}\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b/im.test(String(summary || ''));
}

function isJunk(text: string): boolean {
	const t = String(text || '');
	if (t.length < 12) return true;
	if (/Affidavit|OKCR filing|Instrument:\s*I-\d|Screenshot/i.test(t)) return true;
	if (/^Born:/i.test(t)) return true;
	if (isJunkMilestoneClaim(t)) return true;
	if (/#{1,3}\s+(?:Timeline|Sources)\b|Current Profile Summary\s*:/i.test(t)) return true;
	return false;
}

function isLand(angle: string | null, title: string): boolean {
	if (String(angle || '').toLowerCase() === 'land_records') return true;
	return (
		/\b(?:DEED|DEED OF TRUST|RELEASE(?: OF LIEN)?|WARRANTY DEED|QUITCLAIM)\b/i.test(title) &&
		/\b(?:County|Grantee|Grantor)\b/i.test(title)
	);
}

function isoDate(raw: string | null | undefined): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(s)) return s.slice(0, 10);
	const m = s.match(/\b((?:1[6-9]|20)\d{2}-\d{2}-\d{2})\b/);
	if (m) return m[1]!;
	const y = s.match(/\b((?:1[6-9]|20)\d{2})\b/);
	return y ? y[1]! : null;
}

function extractLead(summary: string, name: string): string {
	const src = String(summary || '').trim();
	if (!src) return `${name}.`;
	const cut = src.search(/^#{1,3}\s+/m);
	const head = stripNestedOverviewMarkup(cut > 0 ? src.slice(0, cut) : src);
	if (isScheduleARoleLead(head)) return `${name}.`;
	const parts = head.split(/(?<=[.!?])\s+/).filter((p) => p.length > 20);
	let lead = parts.slice(0, 3).join(' ');
	if (lead.length > 700) lead = `${lead.slice(0, 697)}…`;
	return sanitizeLeadText(lead || head.slice(0, 400) || `${name}.`, name);
}

/** Timeline-tab-grade land bullet: title + Grantor/Grantee + Legal when present. */
function formatLandMilestoneText(title: string, summary: string, geoLabel: string): string {
	const t = String(title || '').trim();
	const body = String(summary || '').replace(/\s+/g, ' ').trim();
	const parties = body.match(/Grantor:\s*[^.]+?→\s*Grantee:\s*[^.]+/i)?.[0]?.trim();
	const legal = body.match(/Legal:\s*[^.]{3,200}/i)?.[0]?.trim()?.replace(/\.$/, '');
	if (t && (parties || legal)) {
		return [t, parties, legal].filter(Boolean).join(' — ').slice(0, 420);
	}
	if (t && /:\s*\S+/.test(t) && /\((?:Grantee|Grantor)\)/i.test(t)) {
		return t.slice(0, 320);
	}
	const geo = String(geoLabel || '').trim();
	const county = t.match(/^([^:]+County)/i)?.[1]?.trim();
	const place = geo || county || 'County land record';
	const instrument =
		t.match(/\b(DEED OF TRUST|RELEASE OF LIEN|WARRANTY DEED|QUITCLAIM|RELEASE|DEED|LIEN|MEMORANDUM|AGREEMENT|FILING)\b/i)?.[1]?.toUpperCase() ||
		'FILING';
	const role =
		/\(Grantee\)/i.test(t) || /^Grantee:/i.test(body) ? 'as buyer / grantee'
		: /\(Grantor\)/i.test(t) || /^Grantor:/i.test(body) ? 'as seller / grantor'
		: null;
	return [place, instrument.replace(/_/g, ' '), role].filter(Boolean).join(' — ').slice(0, 240);
}

type Milestone = { date: string; text: string; land: boolean };

function loadMilestones(
	profileId: string,
	name: string,
	summary: string,
	startDate: string | null,
	endDate: string | null,
	meta: Record<string, unknown>,
	profileType?: string | null,
): Milestone[] {
	const db = getProfilesDb();
	const rows = db
		.prepare(
			`SELECT event_date, title, summary, angle, entry_kind, geo_label
       FROM timeline_entries
       WHERE profile_id = ?
         AND event_date IS NOT NULL
         AND title NOT LIKE 'Born:%'
       ORDER BY event_date DESC
       LIMIT 400`,
		)
		.all(profileId) as Array<{
		event_date: string;
		title: string;
		summary: string;
		angle: string | null;
		entry_kind: string | null;
		geo_label: string | null;
	}>;

	const out: Milestone[] = [];
	for (const r of rows) {
		const date = isoDate(r.event_date);
		if (!date) continue;
		const title = String(r.title || '').trim();
		// Skip thin stubs synced from Overview — prefer real land_records filings.
		if (String(r.angle || '').toLowerCase() === 'general' && String(r.entry_kind || '') === 'observation') {
			continue;
		}
		const land = isLand(r.angle, title);
		if (land && isOklahomaCountyMultiGrantorBoilerplate(String(r.summary || ''), title)) {
			continue;
		}
		let text = title;
		if (land) {
			text = formatLandMilestoneText(title, String(r.summary || ''), String(r.geo_label || ''));
		} else {
			const body = sanitizeMilestoneClaim(String(r.summary || ''), 240);
			const cleanTitle = sanitizeMilestoneClaim(title, 160);
			if (body && body.length > 20 && cleanTitle && !cleanTitle.toLowerCase().includes(body.slice(0, 24).toLowerCase())) {
				text = `${cleanTitle}: ${body}`;
			} else {
				text = body || cleanTitle || title;
			}
			text = sanitizeMilestoneClaim(text, 240);
		}
		if (!text || isJunk(text)) continue;
		out.push({ date, text, land });
	}

	const start =
		isoDate(startDate) ||
		isoDate(meta.birthDate as string) ||
		isoDate(meta.dateOfBirth as string) ||
		isoDate(meta.finraApprovedDate as string) ||
		isoDate(meta.finraFormedDate as string);
	const end =
		isoDate(endDate) ||
		isoDate(meta.deathDate as string) ||
		isoDate(meta.finraFirmStatusDate as string);
	const isPerson = String(profileType || '').toLowerCase() === 'person';
	if (start) {
		out.push({
			date: start.slice(0, 10),
			text: isPerson
				? `${name} born (${start.slice(0, 10)})`
				: `${name} formation / start date on record`,
			land: false,
		});
	}
	if (end) {
		out.push({
			date: end.slice(0, 10),
			text: isPerson
				? `${name} died (${end.slice(0, 10)})`
				: `${name} end / termination date on record`,
			land: false,
		});
	}

	const land = out.filter((m) => m.land);
	const nonLand = out.filter((m) => !m.land);
	// Ignore weak geo stubs (e.g. "Collin County, TX") so land filings can seed the rail.
	const usefulNonLand = nonLand.filter((m) => {
		const t = m.text.trim();
		if (/^(?:[A-Za-z .'-]+\s+)?County(?:,\s*[A-Z]{2})?(?:\s*:\s*(?:[A-Za-z .'-]+\s+)?County(?:,\s*[A-Z]{2})?)*$/i.test(t)) {
			return false;
		}
		if (/\bCounty\b/i.test(t) && t.length < 48) return false;
		return t.length >= 24;
	});
	// Prefer real corp/career milestones. High-volume land hubs (debt buyers / judgment
	// filers) must not flood Overview ## Timeline — those rows stay on the Timeline tab footer.
	const pool =
		usefulNonLand.length >= 1 && land.length >= 10 ? usefulNonLand
		: usefulNonLand.length >= 2 || (usefulNonLand.length >= 1 && land.length < 3) ? usefulNonLand
		: land.length > 0 ? land
		: out;
	const allLand = pool.length > 0 && pool.every((m) => m.land);
	if (allLand) {
		// Land-only rails: keep newest distinct filings (year-collapse leaves one bullet).
		const seen = new Set<string>();
		const list: Milestone[] = [];
		for (const m of [...pool].sort((a, b) => b.date.localeCompare(a.date))) {
			const key = `${m.date}|${m.text.slice(0, 48).toLowerCase()}`;
			if (seen.has(key)) continue;
			seen.add(key);
			list.push(m);
			if (list.length >= MAX_BULLETS) break;
		}
		return list;
	}
	const byYear = new Map<string, Milestone>();
	for (const m of pool) {
		const y = m.date.slice(0, 4);
		const prev = byYear.get(y);
		if (!prev || m.text.length > prev.text.length + 20) byYear.set(y, m);
	}
	return [...byYear.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_BULLETS);
}

/**
 * If Overview has no ## Timeline yet, build lead + Timeline from timeline_entries
 * and profile dates. Leaves existing Timeline content untouched.
 */
export function ensureOverviewTimelineCompose(
	profileIdOrSlug: string,
	opts?: { force?: boolean; upgradeLandDetail?: boolean },
): OverviewTimelineComposeResult {
	const detail = getProfileDetail(profileIdOrSlug);
	if (!detail?.profile?.id) {
		return { ok: false, profileId: String(profileIdOrSlug || ''), reason: 'not-found', upgraded: false, milestoneCount: 0 };
	}
	const profile = detail.profile;
	const profileId = profile.id;
	const summary = String(profile.summary || '');
	const meta = (profile.metadata || {}) as Record<string, unknown>;

	const force = Boolean(opts?.force || opts?.upgradeLandDetail);
	// `force: true` allows CAD light-context (and similar) to compose Overview Timeline
	// without clearing summaryLocked on the CAD lead.
	if (!force && (meta.summaryLocked === true || meta.summaryLocked === '1')) {
		return { ok: true, profileId, reason: 'summary-locked', upgraded: false, milestoneCount: 0 };
	}
	if (hasTimelineHeading(summary) && !force) {
		return { ok: true, profileId, reason: 'already-has-timeline', upgraded: false, milestoneCount: 0 };
	}
	// When upgrading land detail, only rewrite rails that are land-composed / land-looking.
	if (hasTimelineHeading(summary) && opts?.upgradeLandDetail && !opts?.force) {
		const mode = String(meta.overviewTimelineComposedMode || '');
		const tl = summary.split(/^#{1,3}\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b.*$/im)[1] || '';
		const bullets = tl.split(/\n/).filter((ln) => /^-\s+\*\*/.test(ln));
		const landish = bullets.filter((ln) =>
			/\b(?:DEED|RELEASE|FILING|LIEN|County)\b/i.test(ln) &&
			/(?:grantee|grantor|buyer|seller|FILING|DEED|RELEASE)/i.test(ln),
		).length;
		const looksLand = mode === 'entries-land' || (bullets.length > 0 && landish >= Math.ceil(bullets.length * 0.7));
		if (!looksLand) {
			return { ok: true, profileId, reason: 'not-land-timeline', upgraded: false, milestoneCount: 0 };
		}
	}

	const milestones = loadMilestones(
		profileId,
		profile.name,
		summary,
		profile.startDate,
		profile.endDate,
		meta,
		profile.profileType,
	);
	if (milestones.length < 1) {
		return {
			ok: true,
			profileId,
			reason: summary.trim() ? 'no-milestones' : 'empty',
			upgraded: false,
			milestoneCount: 0,
		};
	}

	const landOnly = milestones.every((m) => m.land);
	const lead = sanitizeLeadText(extractLead(summary, profile.name), profile.name);
	const bullets = milestones
		.map((m) => {
			const claim = sanitizeMilestoneClaim(String(m.text || ''), 400);
			if (!claim || isJunkMilestoneClaim(claim)) return null;
			return `- **${m.date}** — ${claim}`;
		})
		.filter((line): line is string => Boolean(line));
	const sources = landOnly
		? ['County deed / land-record corpora', `Timeline synthesized ${new Date().toISOString().slice(0, 10)}`]
		: ['Profile timeline entries / dated records', `Timeline synthesized ${new Date().toISOString().slice(0, 10)}`];
	const nextSummary = `${lead}\n\n## Timeline\n\n${bullets.join('\n')}\n\n### Sources\n${sources.map((s) => `- ${s}`).join('\n')}\n`;

	updateProfileFields(
		profileId,
		{
			summary: nextSummary,
			metadata: {
				...meta,
				overviewTimelineComposedAt: new Date().toISOString(),
				overviewTimelineComposedCount: milestones.length,
				overviewTimelineComposedMode: landOnly ? 'entries-land' : 'entries-dates',
				overviewTimelineLandDetail: landOnly ? true : undefined,
			},
		},
		undefined,
		{ sourceCorpus: 'overview-timeline-compose' },
	);
	try {
		syncSummaryTimelineToEntries(profileId, { summary: nextSummary });
	} catch {
		/* best-effort */
	}

	return {
		ok: true,
		profileId,
		reason: 'upgraded',
		upgraded: true,
		milestoneCount: milestones.length,
	};
}
