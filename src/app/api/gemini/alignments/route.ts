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
import { getProfile } from '@/lib/research/profiles/store';
import type { AlignmentKind, AlignmentStatus, CautionTier } from '@/lib/research/profiles/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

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

/**
 * Gemini / external-review alignments export.
 *
 * Defaults favor lowest-% review:
 *   sort=score_asc, orderMode=score_only, status=proposed, limit=25, includeRules=1
 *
 * Cloud Gemini cannot hit 127.0.0.1 — use MCP, curl+paste, or a tunnel
 * (docs/gemini-alignments-api.md). Set RESEARCH_KNOWLEDGE_REMOTE=1 and
 * ALLOW_LOCAL_AI=1 before exposing via tunnel.
 */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const help = parseBool(url.searchParams.get('help'), false);
	const includeRules = parseBool(url.searchParams.get('includeRules'), true);
	const includeEvidence = parseBool(url.searchParams.get('includeEvidence'), true);

	const usage = buildGeminiAlignmentsUsageNotes(`${url.protocol}//${url.host}`);

	if (help) {
		return NextResponse.json(
			{
				ok: true,
				help: true,
				parameters: GEMINI_ALIGNMENTS_PARAMETER_DOCS,
				scoringRules: buildAlignmentScoringRulesBrief(),
				usage,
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
	// Default proposed; pass status= (empty) or status=all for every triage state.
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

	const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 25)));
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
				alignments,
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
