import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	DATASET_IDS,
	loadDataset,
	resolveProfileForChart,
	type DatasetId,
	type SeriesGrain,
} from '@/lib/research/profiles/chartDatasets';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ type: string; slug: string }> };

export async function GET(request: Request, ctx: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { type, slug } = await ctx.params;
	const profile = resolveProfileForChart(type, slug);
	if (!profile) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	const url = new URL(request.url);
	const datasetId = String(url.searchParams.get('dataset_id') || '').trim() as DatasetId;
	if (!datasetId || !(DATASET_IDS as readonly string[]).includes(datasetId)) {
		return NextResponse.json(
			{ ok: false, error: `dataset_id required; one of ${DATASET_IDS.join(', ')}` },
			{ status: 400 },
		);
	}
	const grain = (url.searchParams.get('grain') || 'year') as SeriesGrain;
	const from = url.searchParams.get('from');
	const to = url.searchParams.get('to');
	const limitRaw = Number(url.searchParams.get('limit') || 5000);

	const series = loadDataset(profile, datasetId, {
		grain,
		from,
		to,
		limit: Number.isFinite(limitRaw) ? limitRaw : 5000,
	});

	return NextResponse.json(
		{
			ok: true,
			profile: { id: profile.id, slug: profile.slug, name: profile.name, type: profile.profile_type },
			...series,
		},
		{ headers: { 'Cache-Control': 'no-store' } },
	);
}
