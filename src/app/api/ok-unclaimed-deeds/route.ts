import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	OK_UNCLAIMED_DEEDS_HUB_SLUG,
	OK_UNCLAIMED_STATUTE,
	listCrossYearRepeatOwners,
	listOkUnclaimedYearSummaries,
} from '@/lib/research/profiles/okUnclaimedDeedsDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	try {
		const url = new URL(request.url);
		const repeatLimit = Number(url.searchParams.get('repeatLimit') || 25);
		const years = listOkUnclaimedYearSummaries();
		const repeats = listCrossYearRepeatOwners(undefined, repeatLimit);
		return NextResponse.json(
			{
				ok: true,
				hubSlug: OK_UNCLAIMED_DEEDS_HUB_SLUG,
				statute: OK_UNCLAIMED_STATUTE,
				jurisdiction: 'US-OK',
				countyCount: 77,
				years,
				crossYearRepeats: repeats,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
