import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { countProfileBookmarks, listBookmarkedProfileIds, listProfileBookmarks } from '@/lib/research/profiles/bookmarks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const q = url.searchParams.get('q') || undefined;
	const limit = Number(url.searchParams.get('limit') || 60);
	const offset = Number(url.searchParams.get('offset') || 0);
	const countOnly = url.searchParams.get('countOnly') === '1' || url.searchParams.get('countOnly') === 'true';

	try {
		if (url.searchParams.get('idsOnly') === '1') {
			return NextResponse.json({ ok: true, ids: listBookmarkedProfileIds() }, { headers: { 'Cache-Control': 'no-store' } });
		}
		if (countOnly) {
			return NextResponse.json(
				{ ok: true, total: countProfileBookmarks() },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		const { profiles, total } = listProfileBookmarks({ q, limit, offset });
		return NextResponse.json(
			{ ok: true, profiles, total },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
