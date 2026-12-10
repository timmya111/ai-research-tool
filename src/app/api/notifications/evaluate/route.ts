import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import { evaluateNotificationEvent } from '@/lib/research/notifications/evaluate';
import type { NotificationEvent } from '@/lib/research/notifications/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	try {
		let body: Record<string, unknown> = {};
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			/* optional */
		}
		const event: NotificationEvent = {
			type: (String(body.type || 'manual') as NotificationEvent['type']) || 'manual',
			at: new Date().toISOString(),
			profileId: body.profileId ? String(body.profileId) : undefined,
			profileSlug: body.profileSlug ? String(body.profileSlug) : undefined,
			profileName: body.profileName ? String(body.profileName) : undefined,
			profileType: body.profileType ? String(body.profileType) : undefined,
			text: body.text ? String(body.text) : undefined,
			title: body.title ? String(body.title) : undefined,
			docId: body.docId ? String(body.docId) : undefined,
			tags: Array.isArray(body.tags)
				? body.tags.map((t) => String(t))
				: body.tag
					? [String(body.tag)]
					: ['manual'],
		};
		const result = evaluateNotificationEvent(event);
		return NextResponse.json(result);
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}
