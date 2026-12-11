import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { buildAlignmentBoardExport } from '@/lib/research/profiles/alignmentBoardExport';
import type { AlignmentOrderMode, AlignmentScoreSort } from '@/lib/research/profiles/align';
import { getProfile } from '@/lib/research/profiles/store';
import type { AlignmentKind, AlignmentStatus, CautionTier } from '@/lib/research/profiles/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

/**
 * Full board JSON for the alignments JSON button:
 * every matching issue + profile peeks + merge insights + full knowledge OCR.
 */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const profileKey = url.searchParams.get('profileId') || undefined;
	let profileId: string | undefined;
	if (profileKey) {
		const p = getProfile(profileKey);
		profileId = p ? p.id : profileKey;
	}
	const alignmentKind = (url.searchParams.get('kind') || undefined) as AlignmentKind | undefined;
	const status = (url.searchParams.get('status') || undefined) as AlignmentStatus | undefined;
	const cautionTier = (url.searchParams.get('cautionTier') || undefined) as CautionTier | undefined;
	const minScoreRaw = url.searchParams.get('minScore');
	const minScore = minScoreRaw != null && minScoreRaw !== '' ? Number(minScoreRaw) : undefined;
	const maxScoreRaw = url.searchParams.get('maxScore');
	const maxScore = maxScoreRaw != null && maxScoreRaw !== '' ? Number(maxScoreRaw) : undefined;
	const sortRaw = String(url.searchParams.get('sort') || 'score_desc').trim();
	const sort: AlignmentScoreSort = sortRaw === 'score_asc' ? 'score_asc' : 'score_desc';
	const orderRaw = String(url.searchParams.get('orderMode') || 'status_then_score').trim();
	const orderMode: AlignmentOrderMode =
		orderRaw === 'score_only' ? 'score_only' : 'status_then_score';

	try {
		const payload = buildAlignmentBoardExport({
			profileId,
			alignmentKind,
			status,
			cautionTier,
			minScore,
			maxScore,
			sort,
			orderMode,
		});
		return NextResponse.json(payload, {
			headers: { 'Cache-Control': 'no-store' },
		});
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
