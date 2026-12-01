/**
 * Gemini / external-review export helpers for alignment candidates.
 * Shapes rows with pct, entity IDs/types, evidence, matching signals, and
 * penalty/conflict cues parsed from rationale — plus a static scoring rules brief.
 */
import { EDGE_WEIGHT_TIERS, SECONDARY_SIGNAL_BOOST } from '@/lib/research/profiles/edgeWeights';
import type { AlignmentCandidate, AlignmentEvidenceItem } from '@/lib/research/profiles/types';

export const GEMINI_ALIGNMENTS_API_PATH = '/api/gemini/alignments';

export const GEMINI_ALIGNMENTS_PARAMETER_DOCS = [
	{
		name: 'help',
		type: '0|1',
		default: '0',
		description: 'When 1, return parameter docs + scoring rules only (no rows).',
	},
	{
		name: 'sort',
		type: 'score_asc|score_desc',
		default: 'score_asc',
		description: 'Match-% order. Gemini lowest-% review defaults to score_asc (weakest first).',
	},
	{
		name: 'orderMode',
		type: 'score_only|status_then_score',
		default: 'score_only',
		description: 'score_only ignores triage status buckets so weakest rows surface first.',
	},
	{
		name: 'status',
		type: 'proposed|confirmed|dismissed|(empty=all)',
		default: 'proposed',
		description: 'Triage filter. Empty string = all statuses.',
	},
	{
		name: 'kind',
		type: 'AlignmentKind',
		default: '(any)',
		description:
			'same_entity_alias | shared_identifier | cross_source_mention | timeline_gap_bridge | co_occurrence_time_geo | building_colocation | block_colocation | city_colocation | shared_affiliation | county_filing_match | knowledge_store_match | angle_comparison | possible_match_name_only',
	},
	{
		name: 'cautionTier',
		type: 'observation|closer_look|stronger_indicator',
		default: '(any)',
		description: 'Caution tier filter.',
	},
	{
		name: 'minScore',
		type: 'number 0..1',
		default: '(none)',
		description: 'Inclusive lower bound on score.',
	},
	{
		name: 'maxScore',
		type: 'number 0..1',
		default: '(none)',
		description: 'Inclusive upper bound on score (e.g. 0.15 for weak/borderline band).',
	},
	{
		name: 'profileId',
		type: 'id|slug',
		default: '(none)',
		description: 'Scope to alignments touching one profile (id or slug).',
	},
	{
		name: 'limit',
		type: '1..250',
		default: '25',
		description:
			'Chunk size. Use 50–100 (max 250) with offset/nextUrl to walk the full set without tiny pages.',
	},
	{
		name: 'offset',
		type: 'integer >=0',
		default: '0',
		description: 'Chunk offset. Response includes hasMore, nextOffset, nextUrl.',
	},
	{
		name: 'summary',
		type: '0|1',
		default: '0',
		description: 'Inventory only (by status/kind/score band + chunk guide); no rows.',
	},
	{
		name: 'includeRules',
		type: '0|1',
		default: '1',
		description: 'Include alignment scoring & candidate-blocking rules brief in the response.',
	},
	{
		name: 'includeEvidence',
		type: '0|1',
		default: '1',
		description: 'Include full evidence[] items (corpus, label, date, geoKey, snippet, url).',
	},
] as const;

/** Static brief Gemini can use without reading align.ts. */
export function buildAlignmentScoringRulesBrief(): Record<string, unknown> {
	return {
		scoreScale: '0..1 stored as alignment_candidates.score; UI pct = round(score * 100)',
		cautionTiers: {
			observation: 'Weak / geo-only / no same-kind CRD — review noise first',
			closer_look: 'Secondary corroboration or same-kind CRD on building/block/city',
			stronger_indicator: 'Strong identifier / high score / building+CRD class ties',
		},
		statusValues: {
			proposed: 'Needs human triage (default board + Gemini export filter)',
			confirmed: 'Accepted (optionally merge for same_entity_alias / shared_identifier)',
			dismissed: 'False positive / noise',
		},
		kindFamilies: {
			identityStrong: ['shared_identifier', 'same_entity_alias'],
			lexicalWeak: ['possible_match_name_only', 'cross_source_mention'],
			geo: ['building_colocation', 'block_colocation', 'city_colocation', 'co_occurrence_time_geo'],
			corpus: ['county_filing_match', 'knowledge_store_match', 'angle_comparison', 'shared_affiliation'],
			timeline: ['timeline_gap_bridge'],
		},
		edgeWeightTiers: EDGE_WEIGHT_TIERS,
		secondarySignalBoost: SECONDARY_SIGNAL_BOOST,
		penaltiesAndBlocks: [
			'City co-location is density-penalized (large N_city → very low w_geo, often 2–8%).',
			'Dense/hub/cross-type city_colocation without secondary peer/role/name/CRD signal is NOT emitted as proposed (N_city >= 25, MEGA_CITY_GEO_KEYS like tokyo/london/houston, or leftType≠rightType).',
			'Different sectors at city grain stay in sameCityDifferentSector band (~2–8%).',
			'No matching same-kind FINRA CRD (firm↔firm or person↔person) keeps cautionTier=observation even on shared address.',
			'Name-only matches are NEVER auto-merged — kind possible_match_name_only.',
			'Hazard corpora (tornadoes/seismic) are blocked from pairing with authority-timelines on OK/TX dates.',
			'Country-only / raw: geo keys are skipped for city co-location.',
			'Malformed state-as-city keys (us:ca:city:ca, us:tx:city:tx, …) are rejected by isCityLevelGeoKey / normalizeGeoKey and auto-dismissed (needs_geo_fix).',
			'FINRA API ingest tags alone are not identity evidence.',
		],
		whatRaisesScore: [
			'shared_identifier (CRD/CIK/ticker/EIN)',
			'same_entity_alias with cross-corpus corroboration',
			'same building/block + secondary firm/role/name-token overlap',
			'same-kind CRD match on exact building → can auto-confirm',
			'multi-corpus angle overlap windows',
		],
		reviewHintsForLowPct: [
			'2–8% city_colocation rows are usually density noise (shared metro, unrelated orgs).',
			'Check evidence.geoKey + rationale N= / w_geo= and sector pair.',
			'Look for conflicting attributes: different profileType families, no shared IDs, no shared peers.',
			'Borderline false-lows: building/block with shared brand tokens but still observation because CRD missing.',
		],
		sourceFiles: [
			'src/lib/research/profiles/align.ts',
			'src/lib/research/profiles/edgeWeights.ts',
			'docs/entity-alignment-design.md',
		],
	};
}

function clampScore(score: number): number {
	if (!Number.isFinite(score)) return 0;
	return Math.max(0, Math.min(1, score));
}

function extractMatchingSignals(
	rationale: string,
	evidence: AlignmentEvidenceItem[],
): string[] {
	const signals = new Set<string>();
	for (const e of evidence) {
		const label = String(e.label || '').trim();
		if (label) signals.add(label);
		if (e.geoKey) signals.add(`geoKey:${e.geoKey}`);
		if (e.corpus) signals.add(`corpus:${e.corpus}`);
		if (e.date) signals.add(`date:${e.date}`);
	}
	const r = String(rationale || '');
	const patterns: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
		[/w_geo=([0-9.]+)/i, (m) => `w_geo=${m[1]}`],
		[/N(?:_city)?=(\d+)/i, (m) => `density_N=${m[1]}`],
		[/(\d+)d apart/i, (m) => `temporal_gap_days=${m[1]}`],
		[/Secondary signals boost \+([0-9.]+)/i, (m) => `secondary_boost=+${m[1]}`],
		[/Shared brand tokens:\s*([^.]+)/i, (m) => `brand_tokens:${m[1].trim()}`],
		[/Shared org peers:\s*([^.;]+)/i, (m) => `shared_org_peers:${m[1].trim()}`],
		[/Shared roles:\s*([^.;]+)/i, (m) => `shared_roles:${m[1].trim()}`],
		[/Name\/alias token overlap:\s*([^.]+)/i, (m) => `name_token_overlap:${m[1].trim()}`],
		[/Matching same-kind FINRA CRD/i, () => 'same_kind_crd_match'],
		[/sectors?\s+([a-z_]+)\/([a-z_]+)/i, (m) => `sectors:${m[1]}/${m[2]}`],
	];
	for (const [re, fmt] of patterns) {
		const m = r.match(re);
		if (m) signals.add(fmt(m));
	}
	return [...signals];
}

function extractConflictOrPenaltyCues(rationale: string, leftType?: string | null, rightType?: string | null): string[] {
	const cues: string[] = [];
	const r = String(rationale || '');
	if (/No matching firmCRD\/personCRD/i.test(r)) {
		cues.push('no_same_kind_crd — observation only; FINRA API tag is not identity');
	}
	if (/Secondary name\/role\/firm query ran with no shared peers/i.test(r)) {
		cues.push('no_secondary_peer_overlap');
	}
	if (/observation only/i.test(r)) cues.push('explicit_observation_only');
	const nMatch = r.match(/N(?:_city)?=(\d+)/i);
	if (nMatch && Number(nMatch[1]) >= 200) {
		cues.push(`high_geo_density N=${nMatch[1]} (city co-location heavily penalized)`);
	}
	if (leftType && rightType && leftType !== rightType) {
		cues.push(`cross_type_pair ${leftType}↔${rightType}`);
	}
	if (/Name-only|possible_match_name_only|NOT merged/i.test(r)) {
		cues.push('name_only_never_merged');
	}
	return cues;
}

export type AlignmentReviewRow = {
	id: string;
	dedupeKey: string;
	kind: AlignmentCandidate['alignmentKind'];
	score: number;
	pct: number;
	cautionTier: AlignmentCandidate['cautionTier'];
	status: AlignmentCandidate['status'];
	rationale: string;
	left: {
		id: string;
		name: string | null;
		slug: string | null;
		type: string | null;
	};
	right: {
		id: string | null;
		name: string | null;
		slug: string | null;
		type: string | null;
	} | null;
	matchingSignals: string[];
	conflictOrPenaltyCues: string[];
	evidence?: AlignmentEvidenceItem[];
	createdAt: string;
	updatedAt: string;
};

export function formatAlignmentForGeminiReview(
	a: AlignmentCandidate,
	opts?: { includeEvidence?: boolean },
): AlignmentReviewRow {
	const score = clampScore(Number(a.score));
	const evidence = Array.isArray(a.evidence) ? a.evidence : [];
	const includeEvidence = opts?.includeEvidence !== false;
	return {
		id: a.id,
		dedupeKey: a.dedupeKey,
		kind: a.alignmentKind,
		score,
		pct: Math.round(score * 100),
		cautionTier: a.cautionTier,
		status: a.status,
		rationale: a.rationale,
		left: {
			id: a.leftProfileId,
			name: a.leftName ?? null,
			slug: a.leftSlug ?? null,
			type: a.leftType ?? null,
		},
		right: a.rightProfileId
			? {
					id: a.rightProfileId,
					name: a.rightName ?? null,
					slug: a.rightSlug ?? null,
					type: a.rightType ?? null,
				}
			: null,
		matchingSignals: extractMatchingSignals(a.rationale, evidence),
		conflictOrPenaltyCues: extractConflictOrPenaltyCues(a.rationale, a.leftType, a.rightType),
		...(includeEvidence ? { evidence } : {}),
		createdAt: a.createdAt,
		updatedAt: a.updatedAt,
	};
}

export function buildGeminiAlignmentsUsageNotes(baseUrl = 'http://127.0.0.1:3333'): Record<string, unknown> {
	const api = `${baseUrl.replace(/\/$/, '')}${GEMINI_ALIGNMENTS_API_PATH}`;
	return {
		localEndpoints: {
			geminiReview: api,
			boardApi: `${baseUrl.replace(/\/$/, '')}/api/profiles/alignments`,
			uiBoard: `${baseUrl.replace(/\/$/, '')}/profiles/alignments`,
			mcpToolsBridge: `${baseUrl.replace(/\/$/, '')}/api/tools`,
		},
		note:
			'Cloud Gemini cannot reach 127.0.0.1. Share a temporary tunnel URL + GEMINI_ALIGNMENTS_TOKEN (see docs/gemini-alignments-api.md). Chunk with limit/offset/nextUrl; triage via POST accept|dismiss|merge.',
		summaryExample: `${api}?summary=1&status=proposed`,
		lowestPctExample: `${api}?sort=score_asc&orderMode=score_only&status=proposed&limit=100&includeRules=1`,
		borderlineBandExample: `${api}?sort=score_asc&maxScore=0.15&status=proposed&limit=100`,
		chunkWalk:
			'GET first chunk → follow response.nextUrl until hasMore=false. Prefer limit=100. Start with summary=1 to see score bands / kinds.',
		write: {
			method: 'POST',
			url: api,
			actions: ['accept', 'confirm', 'dismiss', 'merge', 'propose'],
			autoMergeOnAcceptSharedIdentifier: true,
			auth: 'Bearer / X-Gemini-Token / ?token= / body.token (required off-loopback)',
		},
		mcpTools: ['find_profile_alignments', 'triage_profile_alignment'],
		mcpExampleArgs: {
			sort: 'score_asc',
			orderMode: 'score_only',
			status: 'proposed',
			maxScore: 0.15,
			limit: 100,
			includeRules: true,
		},
	};
}
