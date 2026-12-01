import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	listAlignments,
	type AlignmentOrderMode,
	type AlignmentScoreSort,
} from '@/lib/research/profiles/align';
import {
	buildAlignmentScoringRulesBrief,
	buildGeminiAlignmentsUsageNotes,
	formatAlignmentForGeminiReview,
	GEMINI_ALIGNMENTS_PARAMETER_DOCS,
} from '@/lib/research/profiles/alignmentGeminiExport';
import {
	applyAlignmentTriageAction,
	summarizeAlignments,
	type TriageActionInput,
	type TriageActionName,
} from '@/lib/research/profiles/alignmentTriage';
import {
	buildGeminiChunkNextUrl,
	getGeminiAlignmentsToken,
	rejectUnlessGeminiAlignmentsAuthorized,
} from '@/lib/research/profiles/geminiAlignmentsAuth';
import { getProfile } from '@/lib/research/profiles/store';
import type { AlignmentKind, AlignmentStatus, CautionTier } from '@/lib/research/profiles/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

const MAX_CHUNK = 250;

function parseBool(raw: string | null, defaultValue: boolean): boolean {
	if (raw == null || raw === '') return defaultValue;
	const v = raw.trim().toLowerCase();
	if (['1', 'true', 'yes', 'on'].includes(v)) return true;
	if (['0', 'false', 'no', 'off'].includes(v)) return false;
	return defaultValue;
}

function parseOptionalScore(raw: string | null): number | undefined {
	if (raw == null || raw === '') return undefined;
	const n = Number(raw);
	return Number.isFinite(n) ? n : undefined;
}

function actionDocs(baseUrl: string) {
	const api = `${baseUrl.replace(/\/$/, '')}/api/gemini/alignments`;
	return {
		read: {
			method: 'GET',
			url: api,
			chunking:
				'Walk all rows with limit<=250 + offset. Response includes hasMore, nextOffset, nextUrl. Or start with ?summary=1 to plan bands/kinds.',
			examples: [
				`${api}?summary=1`,
				`${api}?status=proposed&sort=score_asc&orderMode=score_only&limit=100&offset=0`,
				`${api}?status=proposed&maxScore=0.20&limit=100`,
			],
		},
		write: {
			method: 'POST',
			url: api,
			auth:
				'Remote (tunnel) writes require GEMINI_ALIGNMENTS_TOKEN via Authorization: Bearer, X-Gemini-Token, body.token, or ?token=',
			actions: {
				accept:
					'Mark confirmed. For shared_identifier, auto-merges profiles unless autoMerge=false (same as UI Accept).',
				confirm: 'Alias of accept.',
				dismiss: 'Mark dismissed (noise / false positive).',
				merge:
					'Merge two profiles (keepId+mergeId, or infer from alignment id). Sets alignment confirmed when id is provided.',
				propose: 'Reset status to proposed.',
			},
			bodyExamples: [
				{ action: 'dismiss', id: '<alignment-id>', note: 'metro co-location noise' },
				{ action: 'accept', id: '<alignment-id>', autoMerge: true },
				{ action: 'accept', id: '<alignment-id>', autoMerge: false, dryRun: true },
				{
					action: 'merge',
					id: '<alignment-id>',
					note: 'same firm CRD twins',
				},
				{
					action: 'merge',
					keepId: 'firm:example',
					mergeId: 'firm:example-dup',
					preferKeep: true,
				},
				{
					actions: [
						{ action: 'dismiss', id: 'a1' },
						{ action: 'accept', id: 'a2', autoMerge: true },
					],
				},
			],
		},
	};
}

/**
 * Gemini / external-review alignments export + triage.
 *
 * GET defaults: sort=score_asc, orderMode=score_only, status=proposed, limit=25, includeRules=1
 * Chunking: limit up to 250 + offset; response carries nextUrl / hasMore.
 * POST: accept | dismiss | merge | confirm | propose (token required off-loopback).
 *
 * Tunnel: RESEARCH_KNOWLEDGE_REMOTE=1 ALLOW_LOCAL_AI=1 + GEMINI_ALIGNMENTS_TOKEN
 * (docs/gemini-alignments-api.md).
 */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const authBlocked = rejectUnlessGeminiAlignmentsAuthorized(request, { mutating: false });
	if (authBlocked) return authBlocked;

	const url = new URL(request.url);
	const help = parseBool(url.searchParams.get('help'), false);
	const summary = parseBool(url.searchParams.get('summary'), false);
	const includeRules = parseBool(url.searchParams.get('includeRules'), true);
	const includeEvidence = parseBool(url.searchParams.get('includeEvidence'), true);

	const usage = buildGeminiAlignmentsUsageNotes(`${url.protocol}//${url.host}`);
	const actions = actionDocs(`${url.protocol}//${url.host}`);

	if (help) {
		return NextResponse.json(
			{
				ok: true,
				help: true,
				parameters: [
					...GEMINI_ALIGNMENTS_PARAMETER_DOCS,
					{
						name: 'summary',
						type: '0|1',
						default: '0',
						description:
							'When 1, return inventory (totals by status/kind/score band) + chunk guide — no alignment rows.',
					},
					{
						name: 'token',
						type: 'string',
						default: '(none)',
						description:
							'Share token when GEMINI_ALIGNMENTS_TOKEN is set (also Authorization Bearer / X-Gemini-Token).',
					},
				],
				scoringRules: buildAlignmentScoringRulesBrief(),
				actions,
				usage,
				tokenConfigured: Boolean(getGeminiAlignmentsToken()),
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	}

	if (summary) {
		const statusParam = url.searchParams.get('status');
		let statusFilter: AlignmentStatus | 'all' | undefined = 'proposed';
		if (statusParam === null) statusFilter = 'proposed';
		else if (statusParam === '' || statusParam.toLowerCase() === 'all') statusFilter = 'all';
		else statusFilter = statusParam as AlignmentStatus;

		const inv = summarizeAlignments({ status: statusFilter });
		return NextResponse.json(
			{
				ok: true,
				summary: true,
				filter: { status: statusFilter },
				...inv,
				actions,
				usage,
				...(includeRules ? { scoringRules: buildAlignmentScoringRulesBrief() } : {}),
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	}

	const profileKey = url.searchParams.get('profileId') || url.searchParams.get('profile') || undefined;
	let profileId: string | undefined;
	if (profileKey) {
		const p = getProfile(profileKey);
		profileId = p ? p.id : profileKey;
	}

	const kindRaw = url.searchParams.get('kind');
	const alignmentKind = (kindRaw || undefined) as AlignmentKind | undefined;

	const statusParam = url.searchParams.get('status');
	let status: AlignmentStatus | undefined = 'proposed';
	if (statusParam === null) {
		status = 'proposed';
	} else if (statusParam === '' || statusParam.toLowerCase() === 'all') {
		status = undefined;
	} else {
		status = statusParam as AlignmentStatus;
	}

	const cautionTier = (url.searchParams.get('cautionTier') || undefined) as CautionTier | undefined;
	const minScore = parseOptionalScore(url.searchParams.get('minScore'));
	const maxScore = parseOptionalScore(url.searchParams.get('maxScore'));

	const sortRaw = String(url.searchParams.get('sort') || 'score_asc').trim();
	const sort: AlignmentScoreSort = sortRaw === 'score_desc' ? 'score_desc' : 'score_asc';

	const orderRaw = String(url.searchParams.get('orderMode') || 'score_only').trim();
	const orderMode: AlignmentOrderMode =
		orderRaw === 'status_then_score' ? 'status_then_score' : 'score_only';

	const limit = Math.max(1, Math.min(MAX_CHUNK, Number(url.searchParams.get('limit') || 25)));
	const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));

	try {
		const res = listAlignments({
			profileId,
			alignmentKind,
			status,
			cautionTier,
			minScore,
			maxScore,
			sort,
			orderMode,
			limit,
			offset,
		});

		const alignments = res.alignments.map((a) =>
			formatAlignmentForGeminiReview(a, { includeEvidence }),
		);
		const nextOffset = offset + alignments.length;
		const hasMore = nextOffset < res.total;
		const preserveToken = Boolean(url.searchParams.get('token'));
		const nextUrl = hasMore
			? buildGeminiChunkNextUrl(request.url, nextOffset, limit, preserveToken)
			: null;

		return NextResponse.json(
			{
				ok: true,
				query: {
					sort,
					orderMode,
					status: status ?? 'all',
					kind: alignmentKind ?? null,
					cautionTier: cautionTier ?? null,
					minScore: minScore ?? null,
					maxScore: maxScore ?? null,
					profileId: profileId ?? null,
					limit,
					offset,
					includeRules,
					includeEvidence,
				},
				total: res.total,
				returned: alignments.length,
				offset,
				limit,
				hasMore,
				nextOffset: hasMore ? nextOffset : null,
				nextUrl,
				chunk: {
					index: Math.floor(offset / limit),
					size: limit,
					from: offset,
					to: offset + alignments.length,
				},
				alignments,
				actions,
				...(includeRules ? { scoringRules: buildAlignmentScoringRulesBrief() } : {}),
				usage,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return NextResponse.json(
			{ ok: false, error: 'JSON body required' },
			{ status: 400, headers: { 'Cache-Control': 'no-store' } },
		);
	}

	const authBlocked = rejectUnlessGeminiAlignmentsAuthorized(request, {
		mutating: true,
		bodyToken: body.token,
	});
	if (authBlocked) return authBlocked;

	const batch = Array.isArray(body.actions) ? body.actions : null;
	if (batch) {
		if (batch.length === 0) {
			return NextResponse.json(
				{ ok: false, error: 'actions[] is empty' },
				{ status: 400, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		if (batch.length > 50) {
			return NextResponse.json(
				{ ok: false, error: 'actions[] max 50 per request' },
				{ status: 400, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		const results = batch.map((raw) => {
			const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
			return applyAlignmentTriageAction({
				action: String(item.action || '') as TriageActionName,
				id: item.id != null ? String(item.id) : undefined,
				keepId: item.keepId != null ? String(item.keepId) : undefined,
				mergeId: item.mergeId != null ? String(item.mergeId) : undefined,
				preferKeep: item.preferKeep === undefined ? undefined : Boolean(item.preferKeep),
				force: item.force === undefined ? undefined : Boolean(item.force),
				autoMerge: item.autoMerge === undefined ? undefined : Boolean(item.autoMerge),
				dryRun: item.dryRun === undefined ? Boolean(body.dryRun) : Boolean(item.dryRun),
				note: item.note != null ? String(item.note) : undefined,
			} satisfies TriageActionInput);
		});
		const okCount = results.filter((r) => r.ok).length;
		return NextResponse.json(
			{
				ok: okCount === results.length,
				batch: true,
				returned: results.length,
				okCount,
				results,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	}

	const result = applyAlignmentTriageAction({
		action: String(body.action || '') as TriageActionName,
		id: body.id != null ? String(body.id) : undefined,
		keepId: body.keepId != null ? String(body.keepId) : undefined,
		mergeId: body.mergeId != null ? String(body.mergeId) : undefined,
		preferKeep: body.preferKeep === undefined ? undefined : Boolean(body.preferKeep),
		force: body.force === undefined ? undefined : Boolean(body.force),
		autoMerge: body.autoMerge === undefined ? undefined : Boolean(body.autoMerge),
		dryRun: body.dryRun === undefined ? undefined : Boolean(body.dryRun),
		note: body.note != null ? String(body.note) : undefined,
	});

	return NextResponse.json(result, {
		status: result.ok ? 200 : result.error?.includes('not found') ? 404 : 400,
		headers: { 'Cache-Control': 'no-store' },
	});
}
