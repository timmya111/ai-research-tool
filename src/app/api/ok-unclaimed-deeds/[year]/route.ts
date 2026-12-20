import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	OK_UNCLAIMED_STATUTE,
	getOkUnclaimedYearMeta,
	linkOkUnclaimedListingToProfile,
	listOkUnclaimedCounties,
	listOkUnclaimedCountyProvenance,
	listOkUnclaimedListings,
} from '@/lib/research/profiles/okUnclaimedDeedsDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type RouteCtx = { params: Promise<{ year: string }> };

export async function GET(request: Request, ctx: RouteCtx) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	try {
		const { year: yearRaw } = await ctx.params;
		const year = Math.trunc(Number(yearRaw));
		if (!Number.isFinite(year) || year < 1990 || year > 2100) {
			return NextResponse.json({ ok: false, error: 'Invalid year' }, { status: 400 });
		}

		const url = new URL(request.url);
		const county = url.searchParams.get('county');
		const status = url.searchParams.get('status');
		const entityType = url.searchParams.get('entityType');
		const q = url.searchParams.get('q');
		const limit = Number(url.searchParams.get('limit') || 100);
		const offset = Number(url.searchParams.get('offset') || 0);

		const meta = getOkUnclaimedYearMeta(year);
		if (!meta) {
			return NextResponse.json({ ok: false, error: `No shell for year ${year}` }, { status: 404 });
		}

		const { rows, total } = listOkUnclaimedListings({
			year,
			county,
			status,
			entityType,
			q,
			limit,
			offset,
		});
		const counties = listOkUnclaimedCounties(year);
		const provenance = listOkUnclaimedCountyProvenance(year);

		return NextResponse.json(
			{
				ok: true,
				statute: OK_UNCLAIMED_STATUTE,
				year: meta,
				listings: rows,
				total,
				limit,
				offset,
				counties,
				provenance,
				filters: { county, status, entityType, q },
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

/** Promote a listing row onto an existing person:/firm: profile slug. */
export async function PATCH(request: Request, ctx: RouteCtx) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	try {
		const { year: yearRaw } = await ctx.params;
		const year = Math.trunc(Number(yearRaw));
		if (!Number.isFinite(year)) {
			return NextResponse.json({ ok: false, error: 'Invalid year' }, { status: 400 });
		}

		const body = (await request.json()) as {
			listingId?: string;
			linkedProfileSlug?: string;
			linkedProfileId?: string | null;
		};
		const listingId = String(body.listingId || '').trim();
		const linkedProfileSlug = String(body.linkedProfileSlug || '').trim();
		if (!listingId || !linkedProfileSlug) {
			return NextResponse.json(
				{ ok: false, error: 'listingId and linkedProfileSlug required' },
				{ status: 400 },
			);
		}

		const ok = linkOkUnclaimedListingToProfile(listingId, {
			linkedProfileSlug,
			linkedProfileId: body.linkedProfileId ?? null,
		});
		if (!ok) {
			return NextResponse.json({ ok: false, error: 'Listing not found' }, { status: 404 });
		}
		return NextResponse.json(
			{ ok: true, listingId, linkedProfileSlug, year },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
