import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { hydrateBrokercheckDirectOwnersForFirm } from '@/lib/research/profiles/hydrateBrokercheckDirectOwners';
import { getProfile, getProfileDetail } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await ctx.params;
	const key = decodeURIComponent(String(id || '').trim());
	if (!key) {
		return NextResponse.json({ ok: false, error: 'Profile id or slug is required' }, { status: 400 });
	}

	try {
		const profile = getProfile(key);
		if (!profile) {
			return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
		}
		if (profile.profileType !== 'firm') {
			return NextResponse.json({ ok: false, error: 'Direct Owners hydrate is firm-only' }, { status: 400 });
		}

		let body: Record<string, unknown> = {};
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			/* optional */
		}

		const result = await hydrateBrokercheckDirectOwnersForFirm(profile.id, {
			hydrateIndividuals: body.hydrateIndividuals === true,
			thinOnly: body.thinOnly !== false,
			maxIndividuals: typeof body.maxIndividuals === 'number' ? body.maxIndividuals : 40,
		});

		const detail = getProfileDetail(profile.id);
		return NextResponse.json(
			{
				ok: true,
				result,
				brokercheckDirectOwners: detail?.brokercheckDirectOwners || [],
				detail,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
