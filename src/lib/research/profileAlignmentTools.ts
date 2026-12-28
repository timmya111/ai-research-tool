/**
 * Agent tool handlers for the unified Entity Profile & Cross-Source Alignment store
 * (.data/profiles/profiles.sqlite).
 */
import { ingestFirmDetailsFromVisualizer } from '@/lib/research/finraVisualizerMirror';
import { listAlignments, type AlignmentOrderMode, type AlignmentScoreSort } from '@/lib/research/profiles/align';
import {
	buildAlignmentScoringRulesBrief,
	formatAlignmentForGeminiReview,
} from '@/lib/research/profiles/alignmentGeminiExport';
import { enrichProfile } from '@/lib/research/profiles/enrich';
import {
	clampStartDateNotAfterToday,
	makeProfileSlug,
	normalizeLocationRecord,
} from '@/lib/research/profiles/normalize';
import { linkFirmOwnershipForProfile } from '@/lib/research/profiles/firmOwnershipLink';
import {
	addAlias,
	addIdentifier,
	addLocation,
	getProfile,
	getProfileDetail,
	getProfileStats,
	listProfiles,
	updateProfileFields,
	upsertProfile,
	upsertProfileLink,
	upsertSourceRecord,
} from '@/lib/research/profiles/store';
import { formatHistoricEventSummaryToTimeline } from '@/lib/research/profiles/historicEventTimeline';
import {
	ensureSummaryTimelineNewestFirst,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import {
	acceptTimelineMilestoneCandidate,
	dismissTimelineMilestoneCandidate,
	listTimelineMilestoneCandidates,
} from '@/lib/research/profiles/appendMatchedMilestones';
import { getProfileTimeline } from '@/lib/research/profiles/timeline';
import type { TimelineMilestoneCandidateStatus } from '@/lib/research/profiles/types';
import {
	formatVisualsForChat,
	readProfileVisuals,
	visualPublicUrl,
} from '@/lib/research/profiles/visuals';
import {
	LOCATION_ROLES,
	PROFILE_TYPES,
	type AliasKind,
	type AlignmentKind,
	type AlignmentStatus,
	type CautionTier,
	type IdentifierScheme,
	type LocationRole,
	type ProfileRelationType,
	type ProfileStatus,
	type ProfileType,
} from '@/lib/research/profiles/types';

const ALLOWED_IDENTIFIER_SCHEMES = new Set<IdentifierScheme>([
	'finra_crd',
	'sec_cik',
	'parent_sec_cik',
	'ticker',
	'irs_ein',
	'us_ssn',
	'us_itin',
	'national_tin',
	'national_id',
	'isni',
	'viaf',
	'npi',
	'cusip',
	'ror',
	'orcid',
	'wikidata',
	'dossier_slug',
	'source_id',
	'url',
	'us_passport',
	'driver_license',
]);


function normalizeIdentifierScheme(raw: string): IdentifierScheme | null {
	const k = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (!k) return null;
	if (ALLOWED_IDENTIFIER_SCHEMES.has(k as IdentifierScheme)) return k as IdentifierScheme;
	const map: Record<string, IdentifierScheme> = {
		ein: "irs_ein",
		fein: "irs_ein",
		tax_id: "irs_ein",
		cik: "sec_cik",
		crd: "finra_crd",
		brokercheck: "finra_crd",
		website: "url",
		web: "url",
		homepage: "url",
		site: "url",
		domain: "url",
		link: "url",
		stock: "ticker",
		symbol: "ticker",
		charity: "source_id",
		charity_number: "source_id",
		uk_charity: "source_id",
		charity_commission: "source_id",
		amuta: "source_id",
		edrpou: "source_id",
		reg_no: "source_id",
		registration: "source_id",
	};
	return map[k] || null;
}

const ALLOWED_RELATIONS = new Set<ProfileRelationType>([
	'owned_by',
	'business_tie',
	'affiliated_with',
	'employed_by',
	'funded_by',
	'family_or_associate',
	'alumni_or_faculty',
	'mentioned_in',
	'participated_in',
	'part_of_subject',
	'regulator_of',
	'location_overlap',
]);

const DEFAULT_UPSERT_CORPUS = 'chat-upsert-profile';

function resolveProfileType(raw: unknown, fallback: ProfileType = 'firm'): ProfileType {
	const t = String(raw || fallback).trim().toLowerCase();
	return PROFILE_TYPES.includes(t as ProfileType) ? (t as ProfileType) : fallback;
}

function resolveExistingProfile(nameOrSlug: string, profileType?: ProfileType) {
	const key = String(nameOrSlug || '').trim();
	if (!key) return null;
	const direct = getProfile(key);
	if (direct) return direct;
	if (profileType) {
		const typedSlug = makeProfileSlug(profileType, key);
		const byTyped = getProfile(typedSlug);
		if (byTyped) return byTyped;
	}
	// Exact name / alias only — never fall back to the first fuzzy search hit
	// (that previously overwrote unrelated firms like CapRock Exploration).
	const found = listProfiles({
		query: key,
		profileType: profileType || 'all',
		limit: 20,
	});
	const keyLow = key.toLowerCase();
	const exact = found.profiles.find(
		(p) =>
			p.slug === key ||
			p.name.trim().toLowerCase() === keyLow ||
			(p.alternateNames || []).some((a) => a.trim().toLowerCase() === keyLow),
	);
	return exact || null;
}

export type SearchProfilesToolArgs = {
	query?: string;
	slug?: string;
	profileType?: string;
	tag?: string;
	corpus?: string;
	geo?: string;
	status?: string;
	limit?: number;
};

export type GetProfileTimelineToolArgs = {
	profile?: string;
	from?: string;
	to?: string;
	angle?: string;
	corpus?: string;
	minGapDays?: number;
	detectGaps?: boolean;
	fillFromKnowledge?: boolean;
	limit?: number;
};

export type FindProfileAlignmentsToolArgs = {
	profile?: string;
	kind?: string;
	status?: string;
	cautionTier?: string;
	minScore?: number;
	/** Inclusive upper bound 0..1 — use with sort=score_asc for weakest / borderline review. */
	maxScore?: number;
	/** score_asc (weakest first) | score_desc (default when omitted: score_desc). */
	sort?: string;
	/** score_only | status_then_score (default status_then_score; Gemini review should pass score_only). */
	orderMode?: string;
	offset?: number;
	limit?: number;
	/** Include scoring / blocking rules brief in the result. */
	includeRules?: boolean;
	/** Shape rows with pct, matchingSignals, conflictOrPenaltyCues (default true). */
	reviewFormat?: boolean;
};

export async function searchProfilesTool(args: SearchProfilesToolArgs): Promise<{
	ok: boolean;
	result: Record<string, unknown>;
}> {
	try {
		const slug = String(args.slug || '').trim();
		if (slug) {
			const detail = getProfileDetail(slug);
			if (!detail) {
				return {
					ok: false,
					result: { ok: false, error: `No profile found for "${slug}". Try search_profiles with query instead.` },
				};
			}
			return {
				ok: true,
				result: {
					ok: true,
					mode: 'detail',
					profile: detail.profile,
					categoryTags: detail.categoryTags,
					employmentHistory: detail.employmentHistory.slice(0, 30),
					aliases: detail.aliases.slice(0, 20).map((a) => ({ alias: a.alias, kind: a.aliasKind })),
					identifiers: detail.identifiers.slice(0, 15).map((i) => ({ scheme: i.scheme, value: i.value })),
					locations: detail.locations.slice(0, 15).map((l) => ({ raw: l.raw, geoKey: l.geoKey, role: l.role })),
					links: detail.links.slice(0, 30).map((l) => ({
						direction: l.fromProfileId === detail.profile.id ? 'out' : 'in',
						relationType: l.relationType,
						roleLabel: l.roleLabel,
						peerName: l.fromProfileId === detail.profile.id ? l.toName : l.fromName,
						peerSlug: l.fromProfileId === detail.profile.id ? l.toSlug : l.fromSlug,
						peerType: l.fromProfileId === detail.profile.id ? l.toType : l.fromType,
						corpus: l.sourceCorpus,
						note: l.evidenceNote,
					})),
					alignments: detail.alignments.slice(0, 15).map((a) => ({
						id: a.id,
						kind: a.alignmentKind,
						score: a.score,
						cautionTier: a.cautionTier,
						status: a.status,
						peerName: a.leftProfileId === detail.profile.id ? a.rightName : a.leftName,
						peerSlug: a.leftProfileId === detail.profile.id ? a.rightSlug : a.leftSlug,
						rationale: a.rationale,
					})),
					counts: detail.counts,
				},
			};
		}

		const typeRaw = String(args.profileType || 'all').trim().toLowerCase();
		const profileType =
			typeRaw === 'all' || typeRaw === 'actors' || typeRaw === 'narratives'
				? typeRaw
				: PROFILE_TYPES.includes(typeRaw as ProfileType)
					? (typeRaw as ProfileType)
					: 'all';

		const tagRaw = String(args.tag || '').trim().toLowerCase();
		const tag = PROFILE_TYPES.includes(tagRaw as ProfileType) ? (tagRaw as ProfileType) : undefined;

		const limit = Math.max(1, Math.min(100, Math.floor(Number(args.limit ?? 15))));
		const { profiles, total } = listProfiles({
			query: args.query ? String(args.query) : undefined,
			profileType,
			tag,
			status: args.status ? (String(args.status) as ProfileStatus) : undefined,
			corpus: args.corpus ? String(args.corpus) : undefined,
			geo: args.geo ? String(args.geo) : undefined,
			limit,
		});

		// Compact list rows so surname/inventory queries fit the model tool-result budget
		// (otherwise only the first long summary survives truncation and chat "can't list").
		const compact = profiles.map((p) => ({
			slug: p.slug,
			profileType: p.profileType,
			name: p.name,
			status: p.status,
			startDate: p.startDate,
			endDate: p.endDate,
			primaryLocation: p.primaryLocation,
		}));
		// FTS often returns related people who only *mention* the token in summary/links.
		// names[] is reserved for true name/slug substring matches (inventory asks).
		const qLower = String(args.query || '')
			.trim()
			.toLowerCase();
		const qSlug = qLower.replace(/\s+/g, '-');
		const nameHits = qLower
			? compact.filter(
					(p) =>
						String(p.name || '')
							.toLowerCase()
							.includes(qLower) ||
						String(p.slug || '')
							.toLowerCase()
							.includes(qSlug),
				)
			: compact;
		const relatedAlsoReturned = Math.max(0, compact.length - nameHits.length);
		const profilesOrdered =
			nameHits.length > 0 && relatedAlsoReturned > 0
				? [
						...nameHits,
						...compact.filter(
							(p) => !nameHits.some((h) => h.slug === p.slug && h.name === p.name),
						),
					]
				: compact;
		return {
			ok: true,
			result: {
				ok: true,
				mode: 'search',
				total,
				returned: compact.length,
				truncated: total > compact.length,
				names: nameHits.map((p) => p.name),
				nameMatchCount: nameHits.length,
				relatedAlsoReturned,
				profiles: profilesOrdered,
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export async function getProfileTimelineTool(args: GetProfileTimelineToolArgs): Promise<{
	ok: boolean;
	result: Record<string, unknown>;
}> {
	try {
		const target = String(args.profile || '').trim();
		if (!target) {
			return {
				ok: false,
				result: { ok: false, error: 'profile (id or slug, e.g. historic_event:covid-19-pandemic-response) is required' },
			};
		}

		// Allow fuzzy name fallback if user didn't pass an exact slug/id
		let resolved = getProfileTimeline(target, {
			from: args.from,
			to: args.to,
			angle: args.angle,
			corpus: args.corpus,
			minGapDays: args.minGapDays,
			detectGaps: args.detectGaps !== false,
			fillFromKnowledge: args.fillFromKnowledge !== false,
			limit: Math.max(1, Math.min(80, Math.floor(Number(args.limit ?? 35)))),
		});

		if (!resolved) {
			const search = listProfiles({ query: target, limit: 1 });
			if (search.profiles[0]) {
				resolved = getProfileTimeline(search.profiles[0].id, {
					from: args.from,
					to: args.to,
					angle: args.angle,
					corpus: args.corpus,
					minGapDays: args.minGapDays,
					detectGaps: args.detectGaps !== false,
					fillFromKnowledge: args.fillFromKnowledge !== false,
					limit: Math.max(1, Math.min(80, Math.floor(Number(args.limit ?? 35)))),
				});
			}
		}

		if (!resolved) {
			return { ok: false, result: { ok: false, error: `No profile found matching "${target}"` } };
		}

		const visuals = readProfileVisuals((resolved.profile.metadata || {}) as Record<string, unknown>);
		const visualKey = resolved.profile.slug || resolved.profile.id;

		return {
			ok: true,
			result: {
				ok: true,
				profile: {
					id: resolved.profile.id,
					slug: resolved.profile.slug,
					name: resolved.profile.name,
					profileType: resolved.profile.profileType,
				},
				totalEntries: resolved.totalEntries,
				returnedEntries: resolved.entries.length,
				dateRange: resolved.dateRange,
				angleBreakdown: resolved.angleBreakdown,
				corpusBreakdown: resolved.corpusBreakdown,
				overlappingWindows: resolved.overlappingWindows.slice(0, 20),
				gaps: resolved.gaps.map((g) => ({
					fromDate: g.fromDate,
					toDate: g.toDate,
					gapDays: g.gapDays,
					before: `${g.beforeCorpus}: ${g.beforeEntryTitle.slice(0, 100)}`,
					after: `${g.afterCorpus}: ${g.afterEntryTitle.slice(0, 100)}`,
					fillLeadCount: g.fillLeads.length,
					fillLeads: g.fillLeads.slice(0, 5),
				})),
				entries: resolved.entries.map((e) => ({
					date: e.eventDate,
					angle: e.angle,
					corpus: e.sourceCorpus,
					kind: e.entryKind,
					title: e.title.slice(0, 180),
					summary: e.summary.slice(0, 260),
					geo: e.geoLabel,
					url: e.sourceUrl,
				})),
				visuals: visuals.map((v) => ({
					id: v.id,
					title: v.title,
					kind: v.kind,
					caption: v.caption,
					url: visualPublicUrl(visualKey, v.fileName),
					sourceUrl: v.sourceUrl,
					ocrText: v.ocrText ? v.ocrText.slice(0, 3000) : undefined,
					analysisSummary: v.analysisSummary,
					pdfSource: v.pdfSource,
					pdfPage: v.pdfPage,
				})),
				visualsContext: formatVisualsForChat(visuals, visualKey).slice(0, 12000) || undefined,
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export async function findProfileAlignmentsTool(args: FindProfileAlignmentsToolArgs): Promise<{
	ok: boolean;
	result: Record<string, unknown>;
}> {
	try {
		let profileId: string | undefined;
		if (args.profile) {
			const p = String(args.profile).trim();
			const detail = getProfileDetail(p);
			if (detail) {
				profileId = detail.profile.id;
			} else {
				const found = listProfiles({ query: p, limit: 1 });
				profileId = found.profiles[0]?.id;
			}
		}

		const limit = Math.max(1, Math.min(250, Math.floor(Number(args.limit ?? 20))));
		const offset = Math.max(0, Math.floor(Number(args.offset ?? 0)));
		const sort: AlignmentScoreSort =
			String(args.sort || '').trim() === 'score_asc' ? 'score_asc' : 'score_desc';
		const orderMode: AlignmentOrderMode =
			String(args.orderMode || '').trim() === 'score_only' ? 'score_only' : 'status_then_score';
		const includeRules = Boolean(args.includeRules);
		const reviewFormat = args.reviewFormat !== false;

		const res = listAlignments({
			profileId,
			alignmentKind: args.kind ? (String(args.kind) as AlignmentKind) : undefined,
			status: args.status ? (String(args.status) as AlignmentStatus) : undefined,
			cautionTier: args.cautionTier ? (String(args.cautionTier) as CautionTier) : undefined,
			minScore: typeof args.minScore === 'number' ? args.minScore : undefined,
			maxScore: typeof args.maxScore === 'number' ? args.maxScore : undefined,
			sort,
			orderMode,
			limit,
			offset,
		});

		const alignments = reviewFormat
			? res.alignments.map((a) => formatAlignmentForGeminiReview(a, { includeEvidence: true }))
			: res.alignments.map((a) => ({
					id: a.id,
					kind: a.alignmentKind,
					score: a.score,
					pct: Math.round(Math.max(0, Math.min(1, a.score)) * 100),
					cautionTier: a.cautionTier,
					status: a.status,
					left: {
						id: a.leftProfileId,
						name: a.leftName,
						slug: a.leftSlug,
						type: a.leftType,
					},
					right: a.rightProfileId
						? {
								id: a.rightProfileId,
								name: a.rightName,
								slug: a.rightSlug,
								type: a.rightType,
							}
						: null,
					rationale: a.rationale,
					evidence: a.evidence.slice(0, 8),
				}));

		const nextOffset = offset + alignments.length;
		const hasMore = nextOffset < res.total;

		return {
			ok: true,
			result: {
				ok: true,
				query: {
					sort,
					orderMode,
					status: args.status || null,
					kind: args.kind || null,
					cautionTier: args.cautionTier || null,
					minScore: typeof args.minScore === 'number' ? args.minScore : null,
					maxScore: typeof args.maxScore === 'number' ? args.maxScore : null,
					profileId: profileId || null,
					limit,
					offset,
				},
				total: res.total,
				returned: alignments.length,
				hasMore,
				nextOffset: hasMore ? nextOffset : null,
				alignments,
				...(includeRules ? { scoringRules: buildAlignmentScoringRulesBrief() } : {}),
				hint:
					'Chunk with limit/offset (max 250). Cloud Gemini: GET /api/gemini/alignments via tunnel (?summary=1 then follow nextUrl). Triage: triage_profile_alignment or POST /api/gemini/alignments.',
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export type TriageProfileAlignmentToolArgs = {
	action: string;
	id?: string;
	keepId?: string;
	mergeId?: string;
	preferKeep?: boolean;
	force?: boolean;
	autoMerge?: boolean;
	dryRun?: boolean;
	note?: string;
};

export async function triageProfileAlignmentTool(args: TriageProfileAlignmentToolArgs): Promise<{
	ok: boolean;
	result: Record<string, unknown>;
}> {
	try {
		const { applyAlignmentTriageAction } = await import('@/lib/research/profiles/alignmentTriage');
		const result = applyAlignmentTriageAction({
			action: String(args.action || '') as
				| 'accept'
				| 'confirm'
				| 'dismiss'
				| 'merge'
				| 'propose',
			id: args.id != null ? String(args.id) : undefined,
			keepId: args.keepId != null ? String(args.keepId) : undefined,
			mergeId: args.mergeId != null ? String(args.mergeId) : undefined,
			preferKeep: args.preferKeep,
			force: args.force,
			autoMerge: args.autoMerge,
			dryRun: args.dryRun,
			note: args.note != null ? String(args.note) : undefined,
		});
		return { ok: result.ok, result };
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export type ApplyGeminiAlignmentTriageToolArgs = {
	/** Raw paste (JSON string) or already-parsed alignment-triage.v1 object. */
	bundle?: unknown;
	/** Alias for bundle when the model passes `json` / `paste`. */
	json?: unknown;
	paste?: unknown;
	dryRun?: boolean;
	/** Cap how many recommendations to apply in one call (default 200, max 500). */
	limit?: number;
};

/**
 * Apply a Gemini-produced `alignment-triage.v1` recommendation bundle
 * (paste from cloud Gemini into local Ollama chat).
 */
export async function applyGeminiAlignmentTriageTool(
	args: ApplyGeminiAlignmentTriageToolArgs,
): Promise<{ ok: boolean; result: Record<string, unknown> }> {
	try {
		const { parseGeminiTriageBundle, ALIGNMENT_TRIAGE_SCHEMA_VERSION } = await import(
			'@/lib/research/profiles/geminiTriageSchema'
		);
		const { applyAlignmentTriageAction } = await import('@/lib/research/profiles/alignmentTriage');

		const raw = args.bundle ?? args.json ?? args.paste;
		const parsed = parseGeminiTriageBundle(raw);
		if (!parsed.ok) {
			return {
				ok: false,
				result: {
					ok: false,
					error: parsed.error,
					hint: `Paste a single JSON object with schemaVersion "${ALIGNMENT_TRIAGE_SCHEMA_VERSION}" and a recommendations[] array.`,
				},
			};
		}

		const dryRun = Boolean(args.dryRun);
		const limit = Math.max(1, Math.min(500, Number(args.limit) || 200));
		const recs = parsed.bundle.recommendations.slice(0, limit);
		const rowResults: Array<Record<string, unknown>> = [];
		let appliedCount = 0;
		let failedCount = 0;

		for (const rec of recs) {
			const pairLabel =
				rec.leftName || rec.rightName
					? `(${[rec.leftName, rec.rightName].filter(Boolean).join(' / ')})`
					: '';
			const note = [rec.rationale, pairLabel, rec.kind ? `kind=${rec.kind}` : '', typeof rec.pct === 'number' ? `pct=${rec.pct}` : '', typeof rec.confidence === 'number' ? `conf=${rec.confidence}` : '']
				.filter(Boolean)
				.join(' ')
				.slice(0, 2000);

			const out = applyAlignmentTriageAction({
				action: rec.action,
				id: rec.id,
				keepId: rec.keepId,
				mergeId: rec.mergeId,
				preferKeep: rec.preferKeep,
				force: rec.force,
				autoMerge: rec.action === 'accept' ? (rec.autoMerge ?? false) : rec.autoMerge,
				dryRun,
				note,
			});

			if (out.ok) appliedCount += 1;
			else failedCount += 1;

			rowResults.push({
				id: rec.id,
				action: rec.action,
				ok: out.ok,
				error: out.error,
				merged: out.merged,
				dryRun: out.dryRun,
				rationale: rec.rationale,
			});
		}

		return {
			ok: failedCount === 0,
			result: {
				ok: failedCount === 0,
				schemaVersion: ALIGNMENT_TRIAGE_SCHEMA_VERSION,
				dryRun,
				source: parsed.bundle.source || null,
				totalInBundle: parsed.bundle.recommendations.length,
				processed: recs.length,
				applied: appliedCount,
				failed: failedCount,
				results: rowResults,
				hint: dryRun
					? 'Re-run with dryRun=false to write. Prefer dryRun first on large bundles.'
					: 'Applied. Refresh /profiles/alignments to see updated statuses.',
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export type EnrichProfileToolArgs = {
	profile?: string;
	includeWikipedia?: boolean;
	includeBrokercheck?: boolean;
	includeKnowledge?: boolean;
	includeBryanUcc?: boolean;
};

export async function enrichProfileTool(args: EnrichProfileToolArgs): Promise<{
	ok: boolean;
	result: Record<string, unknown>;
}> {
	try {
		const target = String(args.profile || '').trim();
		if (!target) {
			return {
				ok: false,
				result: { ok: false, error: 'profile (id, slug, or name) is required' },
			};
		}

		let resolvedId = target;
		if (!getProfileDetail(target)) {
			const found = listProfiles({ query: target, limit: 1 });
			if (found.profiles[0]) {
				resolvedId = found.profiles[0].id;
			}
		}

		const report = await enrichProfile(resolvedId, {
			includeWikipedia: args.includeWikipedia !== false,
			includeBrokercheck: args.includeBrokercheck !== false,
			includeKnowledge: args.includeKnowledge !== false,
			includeBryanUcc: args.includeBryanUcc !== false,
		});

		if (!report) {
			return { ok: false, result: { ok: false, error: `No profile found matching "${target}"` } };
		}

		return {
			ok: true,
			result: {
				ok: true,
				report,
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export type UpsertProfileToolAlias = string | { alias: string; kind?: string };
export type UpsertProfileToolLocation = {
	raw: string;
	role?: string;
	city?: string;
	county?: string;
	state?: string;
	country?: string;
};
export type UpsertProfileToolIdentifier = { scheme: string; value: string };
export type UpsertProfileToolLink = {
	peerName?: string;
	peerSlug?: string;
	peerType?: string;
	relationType?: string;
	roleLabel?: string;
	startDate?: string | null;
	endDate?: string | null;
	note?: string;
	createPeerIfMissing?: boolean;
};

export type UpsertProfileToolArgs = {
	profileType?: string;
	name?: string;
	slug?: string;
	summary?: string;
	startDate?: string | null;
	endDate?: string | null;
	status?: string;
	aliases?: UpsertProfileToolAlias[];
	locations?: UpsertProfileToolLocation[];
	identifiers?: UpsertProfileToolIdentifier[];
	links?: UpsertProfileToolLink[];
	/** Object preferred; JSON strings from models are coerced. */
	metadata?: Record<string, unknown> | string | null;
	sourceCorpus?: string;
	createPeerIfMissing?: boolean;
	dryRun?: boolean;
};

const TIMELINE_SECTION_HEADING_RE =
	/^#{1,6}\s*(?:timeline|chronology|milestones?|key dates)\b/i;

function summaryHasTimelineSection(summary: string): boolean {
	return summary.split(/\r?\n/).some((line) => TIMELINE_SECTION_HEADING_RE.test(line.trim()));
}

/** Extract `## Timeline` / `### Timeline` (etc.) blocks from a summary. */
function extractTimelineSections(summary: string): string {
	const lines = String(summary || '').split(/\r?\n/);
	const out: string[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] || '';
		const heading = line.trim().match(/^(#{1,6})\s+(.*)$/);
		if (heading && TIMELINE_SECTION_HEADING_RE.test(line.trim())) {
			const level = heading[1]!.length;
			const block = [line];
			i += 1;
			while (i < lines.length) {
				const next = lines[i] || '';
				const nextHeading = next.trim().match(/^(#{1,6})\s+/);
				if (nextHeading && nextHeading[1]!.length <= level) break;
				block.push(next);
				i += 1;
			}
			while (block.length && !block[block.length - 1]!.trim()) block.pop();
			if (block.length) out.push(block.join('\n'));
			continue;
		}
		i += 1;
	}
	return out.join('\n\n').trim();
}

/**
 * Chat upserts often send a short lead-only summary and wipe Overview timeline rails.
 * When the incoming summary has no Timeline section, keep the existing one(s).
 */
function preserveTimelineSectionsInSummary(
	existingSummary: string | null | undefined,
	incomingSummary: string,
): string {
	const next = String(incomingSummary || '').trim();
	const prev = String(existingSummary || '');
	if (!next || !prev.trim()) return next;
	if (summaryHasTimelineSection(next) || !summaryHasTimelineSection(prev)) return next;
	const kept = extractTimelineSections(prev);
	if (!kept) return next;
	return `${next.replace(/\s+$/, '')}\n\n${kept}\n`;
}

function coerceUpsertMetadata(raw: unknown): Record<string, unknown> {
	if (!raw) return {};
	if (typeof raw === 'object' && !Array.isArray(raw)) {
		return { ...(raw as Record<string, unknown>) };
	}
	if (typeof raw === 'string') {
		const trimmed = raw.trim().replace(/\]+\s*$/, '');
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return { ...(parsed as Record<string, unknown>) };
			}
		} catch {
			/* ignore malformed metadata strings from models */
		}
	}
	return {};
}

/**
 * Create or update a canonical profile from chat (founding dates, status, aliases,
 * locations, identifiers, and predecessor/ownership links). Prefer searching first
 * with search_profiles so existing cards are updated instead of duplicated.
 */
export async function upsertProfileTool(args: UpsertProfileToolArgs): Promise<{
	ok: boolean;
	result: Record<string, unknown>;
}> {
	try {
		const corpus = String(args.sourceCorpus || DEFAULT_UPSERT_CORPUS).trim() || DEFAULT_UPSERT_CORPUS;
		const dryRun = Boolean(args.dryRun);
		const createPeersDefault = args.createPeerIfMissing !== false;

		const slugArg = args.slug ? String(args.slug).trim() : '';
		const nameArg = String(args.name || '').trim();
		// Resolve existing first (any type) so slug-only updates keep person/nonprofit/etc.
		// Do NOT default profileType to firm before lookup — that previously retyped people.
		const existingBySlug = slugArg
			? getProfile(slugArg) || resolveExistingProfile(slugArg)
			: null;
		let name = nameArg || existingBySlug?.name || '';
		if (!name) {
			return {
				ok: false,
				result: {
					ok: false,
					error: 'name is required (or pass slug of an existing profile to update locations/identifiers)',
				},
			};
		}

		const explicitType =
			args.profileType != null && String(args.profileType).trim() !== ''
				? resolveProfileType(args.profileType, 'firm')
				: null;
		const profileType: ProfileType =
			explicitType ||
			(existingBySlug?.profileType as ProfileType | undefined) ||
			'firm';

		const requestedSlug = slugArg
			? makeProfileSlug(profileType, slugArg)
			: makeProfileSlug(profileType, name);
		let existing =
			existingBySlug ||
			getProfile(requestedSlug) ||
			resolveExistingProfile(name, profileType) ||
			(slugArg ? resolveExistingProfile(slugArg, profileType) : null);
		// Never rename/hijack a different firm that only fuzzy-matched earlier.
		if (
			existing &&
			existing.slug !== requestedSlug &&
			existing.name.trim().toLowerCase() !== name.trim().toLowerCase()
		) {
			existing = null;
		}
		if (!nameArg && existing) {
			name = existing.name;
		}
		// Prefer explicit type; else keep existing card type on update; else firm on create.
		const finalProfileType: ProfileType =
			explicitType || (existing?.profileType as ProfileType | undefined) || profileType;

		const statusRaw = String(args.status || (existing ? existing.status : 'pinned')).trim().toLowerCase();
		const status = (['pinned', 'active', 'candidate', 'archived'].includes(statusRaw)
			? statusRaw
			: 'pinned') as ProfileStatus;

		const startDate =
			args.startDate === undefined
				? undefined
				: args.startDate === null || String(args.startDate).trim() === ''
					? null
					: String(args.startDate).trim();
		const endDate =
			args.endDate === undefined
				? undefined
				: args.endDate === null || String(args.endDate).trim() === ''
					? null
					: String(args.endDate).trim();

		const summaryRaw = args.summary != null ? String(args.summary).trim() : undefined;
		let summary: string | undefined;
		if (summaryRaw != null) {
			const existingSum = String(existing?.summary || "").trim();
			const isLikelyAdditiveNote =
				existingSum.length >= 120 &&
				summaryRaw.length < existingSum.length * 0.75 &&
				!existingSum.toLowerCase().includes(summaryRaw.slice(0, 60).toLowerCase());
			if (isLikelyAdditiveNote) {
				const timelineIdx = existingSum.search(/\n##\s+Timeline\b/i);
				const merged =
					timelineIdx >= 0
						? `${existingSum.slice(0, timelineIdx).trimEnd()}\n\n${summaryRaw}\n\n${existingSum.slice(timelineIdx).trimStart()}`
						: `${existingSum}\n\n${summaryRaw}`;
				summary = preserveTimelineSectionsInSummary(existing?.summary, merged);
			} else {
				summary = preserveTimelineSectionsInSummary(existing?.summary, summaryRaw);
			}
		}
		const metaIn = coerceUpsertMetadata(args.metadata);
		let effectiveStartDate = startDate;
		if (finalProfileType === 'historic_event' && summary) {
			const sourceTag =
				typeof metaIn.newsFeedId === 'string' && metaIn.newsFeedId.trim()
					? metaIn.newsFeedId.trim()
					: null;
			const sourceUrl =
				typeof metaIn.sourceUrl === 'string' && metaIn.sourceUrl.trim()
					? metaIn.sourceUrl.trim()
					: null;
			const formatted = formatHistoricEventSummaryToTimeline(summary, {
				title: name,
				startDate: effectiveStartDate ?? existing?.startDate ?? null,
				sourceTag,
				sourceUrl,
			});
			if (formatted.changed) {
				summary = formatted.summary;
				if (effectiveStartDate === undefined && !existing?.startDate && formatted.inferredStartDate) {
					effectiveStartDate = clampStartDateNotAfterToday(formatted.inferredStartDate);
				}
				metaIn.overviewStyle = metaIn.overviewStyle || 'lead_plus_timeline_rail';
				metaIn.formatMode = metaIn.formatMode || 'dated_expressive';
			}
		}

		if (dryRun) {
			return {
				ok: true,
				result: {
					ok: true,
					dryRun: true,
					action: existing ? 'update' : 'create',
					slug: existing?.slug || makeProfileSlug(finalProfileType, slugArg || name),
					name: existing?.name || name,
					profileType: finalProfileType,
					startDate: startDate === undefined ? existing?.startDate ?? null : startDate,
					endDate: endDate === undefined ? existing?.endDate ?? null : endDate,
					aliases: (args.aliases || []).length,
					locations: (args.locations || []).length,
					identifiers: (args.identifiers || []).length,
					links: (args.links || []).length,
				},
			};
		}

		const createdPeers: Array<{ slug: string; name: string }> = [];
		const linksWritten: Array<Record<string, unknown>> = [];
		let aliasesAdded = 0;
		let locationsAdded = 0;
		let identifiersAdded = 0;

		const writeSlug = existing?.slug || makeProfileSlug(finalProfileType, slugArg || name);
		const srId = upsertSourceRecord({
			corpus,
			sourceRef: `chat-upsert:${writeSlug}`,
			sourceUrl: null,
			title: `Chat upsert: ${name}`,
			excerpt: summary
				? summary.slice(0, 400)
				: `Profile upserted via research chat (${finalProfileType}).`,
			metadata: { profileType: finalProfileType, name, requestedSlug: writeSlug },
		});

		let profile = existing
			? updateProfileFields(existing.id, {
					name,
					// Only change type when the caller passed profileType explicitly.
					...(explicitType ? { profileType: explicitType } : {}),
					status,
					summary,
					startDate: effectiveStartDate,
					endDate,
					metadata: {
						...metaIn,
						sourceRecordId: srId,
						chatUpsertedAt: new Date().toISOString(),
					},
				})
			: upsertProfile({
					profileType: finalProfileType,
					name,
					slug: writeSlug,
					status,
					summary,
					startDate: effectiveStartDate,
					endDate,
					metadata: {
						...metaIn,
						sourceRecordId: srId,
						chatUpsertedAt: new Date().toISOString(),
					},
					sourceCorpus: corpus,
				});

		if (!profile) {
			throw new Error(`Failed to upsert profile for ${name}`);
		}

		if (summary && profile.summary.trim()) {
			const reorder = await ensureSummaryTimelineNewestFirst(profile.summary, { useOllama: false });
			if (reorder.changed && reorder.summary !== profile.summary) {
				profile = updateProfileFields(profile.id, { summary: reorder.summary }) || profile;
			}
			const synced = syncSummaryTimelineToEntries(profile.id, { summary: profile.summary });
			if (synced.parsed > 0) {
				profile =
					updateProfileFields(profile.id, {
						metadata: {
							overviewStyle: 'lead_plus_timeline_rail',
							timelineSyncedAt: new Date().toISOString(),
							timelineSyncedCount: synced.upsertedOwn,
						},
					}) || profile;
			}
		}

		// Ensure corpus tagging on updates (updateProfileFields does not auto-append corpora)
		if (existing) {
			const corpora = Array.isArray(profile.metadata?.corpora)
				? (profile.metadata.corpora as unknown[]).map(String)
				: [];
			if (!corpora.includes(corpus)) {
				profile =
					updateProfileFields(profile.id, { metadata: { corpora: [...corpora, corpus] } }) ||
					profile;
			}
		}

		for (const rawAlias of args.aliases || []) {
			const alias =
				typeof rawAlias === 'string' ? rawAlias.trim() : String(rawAlias?.alias || '').trim();
			if (!alias) continue;
			const kindRaw =
				typeof rawAlias === 'string'
					? 'name'
					: String(rawAlias?.kind || 'name').trim().toLowerCase();
			const aliasKind = (
				[
					'name',
					'acronym',
					'former_name',
					'crd',
					'cik',
					'ticker',
					'ein',
					'domain',
					'handle',
					'slug',
				].includes(kindRaw)
					? kindRaw
					: kindRaw === 'formerly' || kindRaw === 'former'
						? 'former_name'
						: 'name'
			) as AliasKind;
			addAlias({
				profileId: profile.id,
				alias,
				aliasKind,
				confidence: 0.95,
				sourceCorpus: corpus,
			});
			aliasesAdded += 1;
		}

		for (const loc of args.locations || []) {
			const raw = String(loc?.raw || '').trim();
			if (!raw) continue;
			const roleRaw = String(loc.role || 'associated').trim().toLowerCase();
			const role = (LOCATION_ROLES.includes(roleRaw as LocationRole)
				? roleRaw
				: 'associated') as LocationRole;
			const parts = normalizeLocationRecord({
				raw,
				city: loc.city,
				county: loc.county,
				state: loc.state,
				country: loc.country,
			});
			addLocation({
				profileId: profile.id,
				raw: parts.raw || raw,
				city: parts.city,
				county: parts.county,
				state: parts.state,
				country: parts.country || (parts.state && /^[A-Z]{2}$/.test(parts.state) && !/\b(ukraine|uk|united kingdom|israel|canada|spain|germany|france|poland|england|scotland|wales)\b/i.test(raw) ? 'US' : null),
				role,
				sourceCorpus: corpus,
			});
			locationsAdded += 1;
		}

		const firmCrdsToSync: string[] = [];
		for (const id of args.identifiers || []) {
			const scheme = normalizeIdentifierScheme(String(id?.scheme || ''));
			const value = String(id?.value || '').trim();
			if (!value || !scheme) continue;
			addIdentifier({
				profileId: profile.id,
				scheme,
				value,
				sourceCorpus: corpus,
			});
			identifiersAdded += 1;
			if (profile.profileType === 'firm' && scheme === 'finra_crd') {
				const crd = value.replace(/\D/g, '');
				if (crd) firmCrdsToSync.push(crd);
			}
		}

		for (const link of args.links || []) {
			const peerName = String(link.peerName || '').trim();
			const peerSlug = String(link.peerSlug || '').trim();
			if (!peerName && !peerSlug) continue;
			const peerType = resolveProfileType(link.peerType, finalProfileType);
			const relationRaw = String(link.relationType || 'business_tie').trim().toLowerCase();
			const relationType = (ALLOWED_RELATIONS.has(relationRaw as ProfileRelationType)
				? relationRaw
				: 'business_tie') as ProfileRelationType;
			const createPeer = link.createPeerIfMissing ?? createPeersDefault;

			let peer =
				(peerSlug ? getProfile(peerSlug) : null) ||
				(peerName ? resolveExistingProfile(peerName, peerType) : null) ||
				(peerSlug ? resolveExistingProfile(peerSlug, peerType) : null);

			if (!peer && createPeer) {
				const peerCreateName = peerName || peerSlug.replace(/^[^:]+:/, '').replace(/-/g, ' ');
				peer = upsertProfile({
					profileType: peerType,
					name: peerCreateName,
					slug: peerSlug || undefined,
					status: 'pinned',
					summary: `Related entity linked from ${name} via research chat upsert.`,
					sourceCorpus: corpus,
					metadata: { createdAsLinkPeerFrom: profile.slug },
				});
				createdPeers.push({ slug: peer.slug, name: peer.name });
			}
			if (!peer) continue;

			const linkId = upsertProfileLink({
				fromProfileId: profile.id,
				toProfileId: peer.id,
				relationType,
				roleLabel: link.roleLabel ? String(link.roleLabel).trim() : null,
				startDate:
					link.startDate === undefined
						? null
						: link.startDate === null || String(link.startDate).trim() === ''
							? null
							: String(link.startDate).trim(),
				endDate:
					link.endDate === undefined
						? null
						: link.endDate === null || String(link.endDate).trim() === ''
							? null
							: String(link.endDate).trim(),
				status: 'observed',
				confidence: 0.9,
				sourceCorpus: corpus,
				sourceRecordId: srId,
				evidenceNote: link.note ? String(link.note).trim() : undefined,
			});
			linksWritten.push({
				linkId,
				relationType,
				roleLabel: link.roleLabel || null,
				peerSlug: peer.slug,
				peerName: peer.name,
			});
		}

		// Re-run ownership linking after identifiers/links so parent_sec_cik and
		// createPeerIfMissing subsidiaries populate Ownership / Group on create.
		if (profile.profileType === 'firm') {
			try {
				linkFirmOwnershipForProfile(profile.id);
			} catch {
				/* best-effort */
			}
			for (const peer of createdPeers) {
				try {
					linkFirmOwnershipForProfile(peer.slug);
				} catch {
					/* best-effort */
				}
			}
		}

		// Firm CRDs: pull FINRA+SEC scopes/aliases/HQ from visualizer merged/firm API
		// (same source as dashboard/firm/{crd}). Person roster via /connections is available
		// through enrich / POST finra-sync { firmCrd, includeConnections:true }.
		let finraFirmSync: Array<Record<string, unknown>> = [];
		if (profile.profileType === 'firm' && firmCrdsToSync.length > 0) {
			const seen = new Set<string>();
			for (const crd of firmCrdsToSync) {
				if (seen.has(crd)) continue;
				seen.add(crd);
				try {
					const synced = await ingestFirmDetailsFromVisualizer(crd, {
						profileIdOverride: profile.id,
						forceRefresh: false,
					});
					finraFirmSync.push({
						firmCrd: synced.firmCrd,
						found: synced.found,
						fromCache: synced.fromCache,
						firmName: synced.firmName,
						locationsAdded: synced.locationsAdded,
						ownersLinked: synced.ownersLinked,
						aliasesAdded: synced.aliasesAdded,
						sourceUrl: synced.sourceUrl,
					});
				} catch (err) {
					finraFirmSync.push({
						firmCrd: crd,
						found: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
		}

		const detail = getProfileDetail(profile.id);
		return {
			ok: true,
			result: {
				ok: true,
				action: existing ? 'updated' : 'created',
				slug: profile.slug,
				id: profile.id,
				name: profile.name,
				profileType: profile.profileType,
				status: profile.status,
				startDate: profile.startDate,
				endDate: profile.endDate,
				summary: (profile.summary || '').slice(0, 280),
				aliasesAdded,
				locationsAdded,
				identifiersAdded,
				linksWritten,
				createdPeers,
				finraFirmSync,
				hasLiveSourceUrl: detail?.profile.hasLiveSourceUrl ?? null,
				uiPath: `/profiles/${profile.slug.replace(':', '/')}`,
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export async function listTimelineMilestoneCandidatesTool(args: {
	status?: string;
	profileId?: string;
	limit?: number;
	offset?: number;
}): Promise<{ ok: boolean; result: Record<string, unknown> }> {
	try {
		const statusRaw = String(args.status || 'proposed').trim();
		const status = (['proposed', 'accepted', 'dismissed', 'all'].includes(statusRaw)
			? statusRaw
			: 'proposed') as TimelineMilestoneCandidateStatus | 'all';
		let profileId: string | undefined;
		if (args.profileId) {
			const p = getProfile(String(args.profileId));
			profileId = p ? p.id : String(args.profileId);
		}
		const res = listTimelineMilestoneCandidates({
			status,
			profileId,
			limit: args.limit,
			offset: args.offset,
		});
		return {
			ok: true,
			result: {
				ok: true,
				total: res.total,
				returned: res.candidates.length,
				candidates: res.candidates,
				hint: 'Accept/dismiss via triage_timeline_milestone or POST /api/profiles/timeline-milestones',
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export async function triageTimelineMilestoneTool(args: {
	action: string;
	id?: string;
}): Promise<{ ok: boolean; result: Record<string, unknown> }> {
	try {
		const action = String(args.action || '').trim();
		const id = String(args.id || '').trim();
		if (!id) return { ok: false, result: { ok: false, error: 'id required' } };
		if (action === 'accept') {
			return { ok: true, result: { ok: true, ...acceptTimelineMilestoneCandidate(id) } };
		}
		if (action === 'dismiss') {
			return { ok: true, result: { ok: true, ...dismissTimelineMilestoneCandidate(id) } };
		}
		return { ok: false, result: { ok: false, error: 'action must be accept or dismiss' } };
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}
