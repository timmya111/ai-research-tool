import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getDeedsStats } from '@/lib/research/profiles/deedsDb';
import { getEventsStats } from '@/lib/research/profiles/eventsDb';
import { getStagingStats } from '@/lib/research/profiles/stagingDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Local ops snapshot for Phase 1–3 write lanes. */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		const staging = getStagingStats();
		let events: ReturnType<typeof getEventsStats> | { error: string } | null = null;
		try {
			events = getEventsStats();
		} catch (e: unknown) {
			events = { error: e instanceof Error ? e.message : String(e) };
		}
		let deeds: ReturnType<typeof getDeedsStats> | { error: string } | null = null;
		try {
			deeds = getDeedsStats();
		} catch (e: unknown) {
			deeds = { error: e instanceof Error ? e.message : String(e) };
		}
		return NextResponse.json(
			{ ok: true, staging, events, deeds },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
