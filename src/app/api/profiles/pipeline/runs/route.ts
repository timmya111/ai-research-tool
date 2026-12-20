import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { listPipelineActiveItems } from '@/lib/research/ollamaActivity';
import {
	listPipelineProfileTabs,
	listPipelineRuns,
} from '@/lib/research/profiles/pipelineSpans';
import {
	dismissCompletedPipelineJobs,
	getProfilesStagingDb,
	pruneStaleRunningPipelineJobs,
} from '@/lib/research/profiles/stagingDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Recent pipeline runs + one-tab-per-slug profile groups. */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		getProfilesStagingDb();
		// Drop zombie running rows so staging tabs track live work.
		pruneStaleRunningPipelineJobs();
		const url = new URL(request.url);
		const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 80) || 80));
		const runs = listPipelineRuns(limit);
		const tabs = listPipelineProfileTabs(limit);
		const activeItems = listPipelineActiveItems();
		return NextResponse.json(
			{
				ok: true,
				runs,
				tabs,
				activeItems,
				activeCount: activeItems.length,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

/** Clear completed / recent, or force-prune stale running jobs. */
export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	let body: { action?: string } = {};
	try {
		body = (await request.json()) as { action?: string };
	} catch {
		/* optional */
	}
	const action = String(body.action || '')
		.trim()
		.toLowerCase();

	if (
		action !== 'clear_completed' &&
		action !== 'clear_recent' &&
		action !== 'prune_stale'
	) {
		return NextResponse.json(
			{ ok: false, error: 'action must be clear_completed or prune_stale' },
			{ status: 400 },
		);
	}

	try {
		getProfilesStagingDb();
		if (action === 'prune_stale') {
			const hit = pruneStaleRunningPipelineJobs({ force: true });
			const tabs = listPipelineProfileTabs(80);
			const activeItems = listPipelineActiveItems();
			return NextResponse.json(
				{
					ok: true,
					action: 'prune_stale',
					pruned: hit.pruned.length,
					prunedIds: hit.pruned,
					keptLive: hit.keptLive,
					tabs,
					activeItems,
					activeCount: activeItems.length,
				},
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		const hit = dismissCompletedPipelineJobs();
		const tabs = listPipelineProfileTabs(80);
		const activeItems = listPipelineActiveItems();
		return NextResponse.json(
			{
				ok: true,
				action: 'clear_completed',
				dismissed: hit.dismissed.length,
				dismissedIds: hit.dismissed,
				tabs,
				activeItems,
				activeCount: activeItems.length,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
