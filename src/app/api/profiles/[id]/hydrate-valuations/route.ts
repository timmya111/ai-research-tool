import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { hydrateEntityValuationsForProfile } from '@/lib/research/profiles/entityValuations';
import { getProfile, getProfileDetail } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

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

		let body: Record<string, unknown> = {};
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			/* optional body */
		}
		const force =
			body.force === true || body.force === 1 || body.force === '1' || body.force === 'true';

		const result = await hydrateEntityValuationsForProfile(profile.id, { force });
		const detail = getProfileDetail(profile.id);
		return NextResponse.json(
			{
				ok: true,
				result,
				valuations: detail?.valuations || [],
				detail,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
