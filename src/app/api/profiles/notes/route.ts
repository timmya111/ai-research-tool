import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	countResearchNotes,
	deleteResearchNote,
	getResearchNote,
	listResearchNotes,
	saveResearchNote,
} from '@/lib/research/profiles/notes';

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
	const id = url.searchParams.get('id');

	try {
		if (id) {
			const note = getResearchNote(id);
			if (!note) return NextResponse.json({ ok: false, error: 'Not found' }, { status: 404 });
			return NextResponse.json({ ok: true, note }, { headers: { 'Cache-Control': 'no-store' } });
		}
		if (countOnly) {
			return NextResponse.json(
				{ ok: true, total: countResearchNotes() },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		const { notes, total } = listResearchNotes({ q, limit, offset });
		return NextResponse.json({ ok: true, notes, total }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
		const result = saveResearchNote({
			id: body.id != null ? String(body.id) : undefined,
			title: String(body.title || ''),
			body: String(body.body || body.content || ''),
			source: body.source != null ? String(body.source) : 'api',
			linkedProfileId: body.linkedProfileId != null ? String(body.linkedProfileId) : null,
		});
		if (!result.ok) {
			return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
		}
		return NextResponse.json(
			{ ok: true, note: result.note, created: result.created, total: countResearchNotes() },
			{ status: result.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function DELETE(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const id = url.searchParams.get('id');
	if (!id) return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 });

	try {
		const result = deleteResearchNote(id);
		if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
		return NextResponse.json(
			{ ok: true, removed: result.removed, total: countResearchNotes() },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
