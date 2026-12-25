import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { resolveIdentityThumbnail } from '@/lib/research/profiles/identityThumbnail';
import { getProfile } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET — lazy-resolve Overview identity thumbnail (Wikidata P18 / Wikipedia pageimages).
 * Query: refresh=1 to bypass metadata cache.
 */
export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	if (!key) {
		return NextResponse.json({ ok: false, error: 'Missing id' }, { status: 400 });
	}

	const profile = getProfile(key);
	if (!profile) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	const url = new URL(request.url);
	const refresh = url.searchParams.get('refresh') === '1';

	try {
		const thumb = await resolveIdentityThumbnail(profile.id, { refresh, persist: true });
		return NextResponse.json(
			{
				ok: true,
				profileId: profile.id,
				slug: profile.slug,
				profileType: profile.profileType,
				...thumb,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json(
			{ ok: false, error: message },
			{ status: 500, headers: { 'Cache-Control': 'no-store' } },
		);
	}
}
