import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	clearInbox,
	listInbox,
	markAlertRead,
	markAllAlertsRead,
} from '@/lib/research/notifications/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	const url = new URL(request.url);
	const unreadOnly = url.searchParams.get('unread') === '1';
	const limit = Number(url.searchParams.get('limit') || 50);
	return NextResponse.json({
		ok: true,
		inbox: listInbox({ unreadOnly, limit }),
	});
}

export async function PATCH(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	try {
		const body = (await request.json()) as Record<string, unknown>;
		if (body.markAllRead) {
			const n = markAllAlertsRead();
			return NextResponse.json({ ok: true, marked: n });
		}
		if (body.clear) {
			const n = clearInbox();
			return NextResponse.json({ ok: true, cleared: n });
		}
		const id = String(body.id || '').trim();
		if (!id) {
			return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 });
		}
		const read = body.read !== false;
		const item = markAlertRead(id, read);
		if (!item) {
			return NextResponse.json({ ok: false, error: 'alert not found' }, { status: 404 });
		}
		return NextResponse.json({ ok: true, alert: item });
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}
