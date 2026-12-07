import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	addProfileBookmark,
	isProfileBookmarked,
	removeProfileBookmark,
	toggleProfileBookmark,
} from '@/lib/research/profiles/bookmarks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;
	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	try {
		return NextResponse.json(
			{ ok: true, bookmarked: isProfileBookmarked(key) },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function PUT(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;
	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	try {
		let note: string | undefined;
		try {
			const body = (await request.json()) as { note?: unknown };
			if (body?.note != null) note = String(body.note);
		} catch {
			/* empty body ok */
		}
		const result = addProfileBookmark(key, { note });
		if (!result.ok) {
			return NextResponse.json(result, { status: 404 });
		}
		return NextResponse.json(
			{ ok: true, bookmarked: true, profileId: result.profileId, createdAt: result.createdAt },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function DELETE(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;
	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	try {
		const result = removeProfileBookmark(key);
		if (!result.ok) {
			return NextResponse.json(result, { status: 404 });
		}
		return NextResponse.json(
			{ ok: true, bookmarked: false, removed: result.removed },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function POST(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;
	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	try {
		const result = toggleProfileBookmark(key);
		if (!result.ok) {
			return NextResponse.json(result, { status: 404 });
		}
		return NextResponse.json(
			{ ok: true, bookmarked: result.bookmarked, profileId: result.profileId },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
