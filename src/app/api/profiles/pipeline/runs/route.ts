import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	listPipelineProfileTabs,
	listPipelineRuns,
} from '@/lib/research/profiles/pipelineSpans';
import { getProfilesStagingDb } from '@/lib/research/profiles/stagingDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Recent pipeline runs + one-tab-per-slug profile groups. */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		getProfilesStagingDb();
		const url = new URL(request.url);
		const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 80) || 80));
		const runs = listPipelineRuns(limit);
		const tabs = listPipelineProfileTabs(limit);
		return NextResponse.json(
			{ ok: true, runs, tabs },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
